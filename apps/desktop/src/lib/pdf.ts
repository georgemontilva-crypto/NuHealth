import { jsPDF } from "jspdf";
import { LAB_FLAG_LABELS, PAYMENT_METHOD_LABELS, SEX_LABELS, country as countryInfo, currency as currencyInfo, describeQuote, formatAmount } from "@nuhealth/shared";
import type { Outputs } from "./api";
import { age, formatDoc, fullName, recordNo } from "./format";

/**
 * Recibos y récipes en PDF, hechos en el propio dispositivo (sin conexión).
 * Hace falta porque en teléfonos, y sobre todo en iPhone con la app abierta desde la pantalla de inicio,
 * la orden de imprimir de una página web no hace nada: allí se comparte el PDF (imprimir, guardar, WhatsApp).
 */

type Charge = Outputs["billing"]["get"];
type Clinic = Outputs["clinic"]["get"];
type Consultation = Outputs["consultations"]["get"];
type LabOrder = Outputs["lab"]["get"];
type Certificate = Outputs["certificates"]["get"];

const PAGE_W = 215.9; // carta, en mm
const PAGE_H = 279.4;
const MARGIN = 14;
const RIGHT = PAGE_W - MARGIN;
const WIDTH = PAGE_W - MARGIN * 2;

/** Las fuentes estándar del PDF no traen todos los símbolos: los que faltan se escriben con letras. */
function safe(text: string): string {
  return text
    .replace(/[−–—]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/€/g, "EUR")
    .replace(/₲/g, "Gs.")
    .replace(/₡/g, "CRC")
    .replace(/[^ -ÿ\n]/g, "?");
}

/** Importe con símbolo que el PDF sí puede dibujar. */
const money = (minor: number, code: string) => safe(`${currencyInfo(code).symbol} ${formatAmount(minor, code)}`);
const longDate = (d: Date) => d.toLocaleDateString("es-VE", { day: "numeric", month: "long", year: "numeric" });

class Sheet {
  readonly doc = new jsPDF({ unit: "mm", format: "letter" });
  y = MARGIN;

  font(size: number, bold = false) {
    this.doc.setFont("helvetica", bold ? "bold" : "normal");
    this.doc.setFontSize(size);
    return this;
  }
  /** Alto de una línea de texto del tamaño actual. */
  get line() {
    return this.doc.getFontSize() * 0.3528 * 1.35;
  }
  left(text: string, x = MARGIN) {
    this.doc.text(safe(text), x, this.y);
    return this;
  }
  right(text: string, x = RIGHT) {
    this.doc.text(safe(text), x, this.y, { align: "right" });
    return this;
  }
  center(text: string, x: number) {
    this.doc.text(safe(text), x, this.y, { align: "center" });
    return this;
  }
  /** Texto largo partido en renglones; devuelve cuántos ocupó. */
  wrap(text: string, x: number, width: number): number {
    const lines = this.doc.splitTextToSize(safe(text), width) as string[];
    lines.forEach((l, i) => this.doc.text(l, x, this.y + i * this.line));
    return Math.max(1, lines.length);
  }
  down(mm: number) {
    this.y += mm;
    return this;
  }
  rule(weight = 0.2, dashed = false) {
    this.doc.setLineWidth(weight);
    this.doc.setLineDashPattern(dashed ? [1.2, 1.2] : [], 0);
    this.doc.line(MARGIN, this.y, RIGHT, this.y);
    this.doc.setLineDashPattern([], 0);
    return this;
  }
  /** Salta de página si no cabe lo que viene. */
  room(mm: number) {
    if (this.y + mm > PAGE_H - MARGIN) {
      this.doc.addPage();
      this.y = MARGIN + 4;
    }
    return this;
  }
  blob(): Blob {
    return this.doc.output("blob");
  }
}

function clinicLines(clinic: Clinic | undefined): string[] {
  if (!clinic) return [];
  return [
    clinic.taxId ? `${countryInfo(clinic.country).taxIdLabel} ${clinic.taxId}` : "",
    clinic.address ?? "",
    clinic.phone ? `Tel. ${clinic.phone}` : "",
  ].filter(Boolean);
}

/* ───────────── Recibo ───────────── */

export function receiptPdf(charge: Charge, clinic: Clinic | undefined): Blob {
  const s = new Sheet();
  const base = charge.currency;
  const balance = charge.totalMinor - charge.paidMinor;

  s.down(4).font(15, true).left(clinic?.name ?? "");
  s.font(13, true).right(`Recibo N.º ${String(charge.number).padStart(6, "0")}`);
  s.down(5.5).font(9.5);
  const info = clinicLines(clinic);
  s.right(longDate(charge.createdAt));
  if (charge.status === "anulado") s.down(4.5).font(11, true).right("ANULADO").down(-4.5).font(9.5);
  for (const text of info) {
    s.left(text).down(4.3);
  }
  if (info.length === 0) s.down(4.3);
  s.down(1).rule(0.5).down(6);

  s.font(10.5);
  const lines = s.wrap(
    `Paciente: ${fullName(charge.patient)} · ${formatDoc(charge.patient.docType, charge.patient.docNumber)} · Historia N.º ${recordNo(charge.patient.recordNumber)}`,
    MARGIN,
    WIDTH,
  );
  s.down(lines * s.line + 4);

  // Conceptos
  const colQty = RIGHT - 62;
  const colPrice = RIGHT - 32;
  s.font(10, true).left("Concepto").right("Cant.", colQty).right("Precio", colPrice).right("Importe");
  s.down(2).rule(0.35).down(5.2).font(10.5);
  for (const item of charge.items) {
    s.room(12);
    const used = s.wrap(item.description, MARGIN, colQty - MARGIN - 18);
    s.right(String(item.quantity), colQty).right(formatAmount(item.unitPriceMinor, base), colPrice).right(formatAmount(item.totalMinor, base));
    s.down((used - 1) * s.line + 2.2).rule(0.1).down(5.2);
  }
  s.down(2).font(13, true).right(`Total: ${money(charge.totalMinor, base)}`).down(9);

  // Pagos
  if (charge.payments.length) {
    s.room(20).font(10, true).left("Pagos").down(2).rule(0.35).down(5.2).font(10.5);
    for (const p of charge.payments) {
      s.room(12);
      const method = PAYMENT_METHOD_LABELS[p.method];
      const what = [
        p.kind === "vuelto" ? `Vuelto entregado (${method.toLowerCase()})` : method,
        p.reference ? `ref. ${p.reference}` : "",
        p.rate && p.perBase !== null ? `tasa ${describeQuote(p.currency, base, { rate: p.rate, perBase: p.perBase })}` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const used = s.wrap(what, MARGIN, WIDTH - 48);
      s.right(`${p.kind === "vuelto" ? "-" : ""}${money(p.amountMinor, p.currency)}`);
      s.down((used - 1) * s.line + 2.2).rule(0.1).down(5.2);
    }
    s.down(2);
  }
  s.room(16).font(11, true);
  s.right(balance > 0 ? `Saldo pendiente: ${money(balance, base)}` : balance < 0 ? `Vuelto pendiente: ${money(-balance, base)}` : "Pagado en su totalidad");

  s.down(12).room(8).font(8.5);
  s.left(`Recibo interno de pago${charge.createdByName ? ` emitido por ${charge.createdByName}` : ""}. No sustituye la factura fiscal.`);
  return s.blob();
}

/* ───────────── Récipe e indicaciones ───────────── */

function recipeHalf(s: Sheet, top: number, title: string, c: Consultation, clinic: Clinic | undefined, body: () => void) {
  const bottom = top + (PAGE_H - MARGIN * 2 - 8) / 2;
  s.y = top + 5;
  s.font(14, true).left(c.doctor.fullName);
  s.font(11, true).right(clinic?.name ?? "");
  const leftLines = [c.doctor.specialty ?? "", c.doctor.professionalId ?? ""].filter(Boolean);
  const rightLines = clinicLines(clinic);
  s.font(9.5);
  const rows = Math.max(leftLines.length, rightLines.length, 1);
  for (let i = 0; i < rows; i++) {
    s.down(4.4);
    if (leftLines[i]) s.left(leftLines[i]!);
    if (rightLines[i]) s.right(rightLines[i]!);
  }
  s.down(3).rule(0.5).down(5.5);

  const years = age(c.patient.birthDate);
  s.font(10).right(longDate(c.signedAt ?? c.startedAt));
  const used = s.wrap(
    `Paciente: ${fullName(c.patient)} · ${formatDoc(c.patient.docType, c.patient.docNumber)}${years ? ` · ${years}` : ""}`,
    MARGIN,
    WIDTH - 52,
  );
  s.down((used - 1) * s.line + 2.5).rule(0.15).down(7);
  s.font(12.5, true).left(title.toUpperCase()).down(7).font(10.5);
  body();

  s.y = Math.max(s.y + 12, bottom - 6);
  s.doc.setLineWidth(0.25);
  s.doc.line(RIGHT - 62, s.y, RIGHT, s.y);
  s.down(4).font(9).center("Firma y sello", RIGHT - 31);
}

export function recipePdf(c: Consultation, clinic: Clinic | undefined): Blob {
  const s = new Sheet();
  const half = (PAGE_H - MARGIN * 2 - 8) / 2;

  recipeHalf(s, MARGIN, "Récipe", c, clinic, () => {
    c.prescription.forEach((item, i) => {
      const used = s.wrap(`${i + 1}. ${item.drug}${item.presentation ? ` - ${item.presentation}` : ""}`, MARGIN, WIDTH);
      s.down(used * s.line + 1.8);
    });
  });

  s.y = MARGIN + half + 4;
  s.rule(0.25, true);

  recipeHalf(s, MARGIN + half + 8, "Indicaciones", c, clinic, () => {
    c.prescription
      .filter((item) => item.instructions)
      .forEach((item, i) => {
        const used = s.wrap(`${i + 1}. ${item.drug}: ${item.instructions}`, MARGIN, WIDTH);
        s.down(used * s.line + 1.8);
      });
    if (c.indications) {
      s.down(1.5);
      const used = s.wrap(c.indications, MARGIN, WIDTH);
      s.down(used * s.line);
    }
  });
  return s.blob();
}

/* ───────────── Informe de laboratorio ───────────── */

export function labReportPdf(order: LabOrder, clinic: Clinic | undefined): Blob {
  const s = new Sheet();
  s.down(4).font(15, true).left(clinic?.name ?? "");
  s.font(13, true).right(`Informe de laboratorio N.º ${String(order.number).padStart(6, "0")}`);
  s.down(5.5).font(9.5);
  s.right(longDate(order.resultedAt ?? order.createdAt));
  const info = clinicLines(clinic);
  for (const text of info) s.left(text).down(4.3);
  if (info.length === 0) s.down(4.3);
  s.down(1).rule(0.5).down(6);

  const years = age(order.patient.birthDate);
  s.font(10.5);
  const who = [
    `Paciente: ${fullName(order.patient)}`,
    formatDoc(order.patient.docType, order.patient.docNumber),
    years,
    order.patient.sex ? SEX_LABELS[order.patient.sex] : "",
    `Historia N.º ${recordNo(order.patient.recordNumber)}`,
  ]
    .filter(Boolean)
    .join(" · ");
  s.down(s.wrap(who, MARGIN, WIDTH) * s.line);
  if (order.requestedByName) s.left(`Solicitado por: ${order.requestedByName}`).down(s.line);
  s.down(4);

  const colResult = MARGIN + 78;
  const colUnit = MARGIN + 118;
  const colRef = MARGIN + 140;
  s.font(10, true).left("Examen").left("Resultado", colResult).left("Unidad", colUnit).left("Referencia", colRef);
  s.down(2).rule(0.35).down(5.2);
  for (const item of order.items) {
    s.room(14).font(10.5);
    const a = s.wrap(item.name, MARGIN, colResult - MARGIN - 4);
    const flagged = item.flag && item.flag !== "normal";
    s.font(10.5, Boolean(flagged));
    const b = s.wrap(`${item.result}${flagged ? `  (${LAB_FLAG_LABELS[item.flag!]})` : ""}`, colResult, colUnit - colResult - 3);
    s.font(10.5);
    const c = s.wrap(item.unit, colUnit, colRef - colUnit - 3);
    const d = s.wrap(item.reference, colRef, RIGHT - colRef);
    s.down((Math.max(a, b, c, d) - 1) * s.line + 2.2).rule(0.1).down(5.2);
  }
  if (order.labNotes) {
    s.room(16).down(2).font(10, true).left("Observaciones").down(5).font(10.5);
    s.down(s.wrap(order.labNotes, MARGIN, WIDTH) * s.line);
  }

  s.down(16).room(20);
  s.doc.setLineWidth(0.25);
  s.doc.line(RIGHT - 70, s.y, RIGHT, s.y);
  s.down(4.5).font(10, true).center(order.resulter?.fullName ?? "", RIGHT - 35);
  s.font(9);
  for (const text of [order.resulter?.specialty ?? "", order.resulter?.professionalId ?? ""].filter(Boolean)) s.down(4).center(text, RIGHT - 35);
  return s.blob();
}

/* ───────────── Entrega ───────────── */

/** Nombre de archivo sin caracteres raros. */
/* ───────────── Constancias, reposos, referencias, informes y consentimientos ───────────── */

export function certificatePdf(c: Certificate, clinic: Clinic | undefined): Blob {
  const s = new Sheet();
  s.y = MARGIN + 5;
  s.font(14, true).left(clinic?.name ?? "");
  s.font(9.5);
  for (const line of clinicLines(clinic)) s.down(4.4).left(line);
  s.down(4).rule(0.5).down(9);

  s.font(10).right(`N.º ${String(c.number).padStart(6, "0")} · ${longDate(c.createdAt)}`);
  s.down(12);
  s.font(15, true).center(c.title.toUpperCase(), PAGE_W / 2).down(11);

  if (c.voidedAt) {
    s.font(11, true).center(`DOCUMENTO ANULADO${c.voidReason ? `: ${c.voidReason}` : ""}`, PAGE_W / 2).down(9);
  }

  s.font(11);
  for (const paragraph of c.body.split(/\n/)) {
    if (!paragraph.trim()) {
      s.down(3);
      continue;
    }
    const lines = s.doc.splitTextToSize(safe(paragraph), WIDTH) as string[];
    for (const line of lines) {
      s.room(s.line + 2);
      s.doc.text(line, MARGIN, s.y);
      s.down(s.line + 0.6);
    }
    s.down(1.5);
  }

  // Firmas: el consentimiento lo firman el paciente (o su representante) y el médico; lo demás, solo el médico.
  s.room(48).down(26);
  const doctorLines = [c.doctor.fullName, c.doctor.specialty ?? "", c.doctor.professionalId ?? ""].filter(Boolean);
  const signature = (x: number, lines: string[]) => {
    s.doc.setLineWidth(0.25);
    s.doc.line(x - 34, s.y, x + 34, s.y);
    lines.forEach((line, i) => s.doc.text(safe(line), x, s.y + 4.5 + i * 4.4, { align: "center" }));
  };
  s.font(9.5);
  if (c.kind === "consentimiento") {
    const patientName = fullName(c.patient);
    const app = c.appSignature;
    if (app) {
      // Firmado desde la app del paciente: la firma dibujada va sobre la línea, con cuándo y la huella del texto.
      if (app.image) {
        try {
          s.doc.addImage(app.image, "PNG", MARGIN + 12, s.y - 21, 56, 20);
        } catch {
          // Una imagen ilegible no impide emitir el documento: queda la constancia escrita.
        }
      }
      signature(MARGIN + 40, [app.signerName || patientName, formatDoc(c.patient.docType, c.patient.docNumber), `Firmado en la app el ${longDate(app.signedAt)}`, `Huella ${app.hash.slice(0, 16)}`]);
    } else {
      signature(MARGIN + 40, [patientName, formatDoc(c.patient.docType, c.patient.docNumber), c.patient.guardianName ? `o su representante: ${c.patient.guardianName}` : "Paciente o representante"]);
    }
    signature(RIGHT - 40, [...doctorLines, "Firma y sello"]);
  } else {
    signature(PAGE_W / 2, [...doctorLines, "Firma y sello"]);
  }
  return s.blob();
}

export const pdfName = (text: string) => `${text.replace(/[^\p{L}\p{N} ._-]/gu, "").trim()}.pdf`;

/**
 * Entrega el PDF: en teléfonos abre el menú de compartir del sistema (imprimir, guardar en archivos, WhatsApp…);
 * donde no existe, lo abre en otra pestaña o lo descarga.
 */
export function deliverPdf(blob: Blob, filename: string, title: string, share = true): void {
  const open = () => {
    const url = URL.createObjectURL(blob);
    if (!window.open(url, "_blank")) {
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 120_000);
  };
  const file = new File([blob], filename, { type: "application/pdf" });
  if (share && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title }).catch((error: unknown) => {
      // Cerrar el menú sin elegir nada no es un error.
      if (!(error instanceof DOMException && error.name === "AbortError")) open();
    });
    return;
  }
  open();
}
