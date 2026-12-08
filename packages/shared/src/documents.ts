import { z } from "zod";

/* ───────────── Documentos adjuntos a la ficha ───────────── */

export const DOCUMENT_KINDS = ["consentimiento", "estudio", "informe", "identificacion", "otro"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export const DOCUMENT_KIND_LABELS: Record<DocumentKind, string> = {
  consentimiento: "Consentimiento firmado",
  estudio: "Estudio o examen",
  informe: "Informe médico",
  identificacion: "Identificación o seguro",
  otro: "Otro documento",
};
/** Lo clínico solo lo ve quien tiene acceso a la historia; lo demás, también quien atiende la recepción. */
export const CLINICAL_DOCUMENT_KINDS: readonly DocumentKind[] = ["estudio", "informe"];

/** Tamaño máximo de un adjunto. Los archivos viajan dentro del respaldo, así que conviene que sean livianos. */
export const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024;

export const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "PDF",
  "image/jpeg": "Foto (JPG)",
  "image/png": "Imagen (PNG)",
  "image/webp": "Imagen (WebP)",
};

/** Reconoce el tipo por el contenido, no por el nombre: un archivo renombrado no pasa. */
export function sniffDocumentType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return "application/pdf";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

export const documentMetaInput = z.object({
  patientId: z.uuid(),
  kind: z.enum(DOCUMENT_KINDS),
  title: z.string().trim().min(2, "Escribe un título para el documento").max(120, "Máximo 120 caracteres"),
  notes: z.string().trim().max(500, "Máximo 500 caracteres").default(""),
  fileName: z.string().trim().max(200).default(""),
});

export const voidDocumentInput = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(3, "Escribe el motivo").max(200, "Máximo 200 caracteres"),
});

/* ───────────── Documentos que emite la clínica ───────────── */

export const CERTIFICATE_KINDS = ["constancia", "reposo", "referencia", "informe", "consentimiento"] as const;
export type CertificateKind = (typeof CERTIFICATE_KINDS)[number];
export const CERTIFICATE_KIND_LABELS: Record<CertificateKind, string> = {
  constancia: "Constancia de asistencia",
  reposo: "Reposo médico",
  referencia: "Referencia",
  informe: "Informe médico",
  consentimiento: "Consentimiento informado",
};

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida");

export const certificateInput = z
  .object({
    patientId: z.uuid(),
    kind: z.enum(CERTIFICATE_KINDS),
    title: z.string().trim().min(3, "Escribe el título").max(120, "Máximo 120 caracteres"),
    body: z.string().trim().min(10, "Escribe el contenido del documento").max(8000, "Máximo 8000 caracteres"),
    /** Solo para reposos: desde cuándo y cuántos días. */
    restFrom: isoDay.nullable().default(null),
    restDays: z.number().int().min(1, "Mínimo 1 día").max(365, "Máximo 365 días").nullable().default(null),
  })
  .refine((c) => c.kind !== "reposo" || (c.restFrom !== null && c.restDays !== null), { path: ["restDays"], message: "Indica desde cuándo y cuántos días de reposo" });
export type CertificateInput = z.infer<typeof certificateInput>;

/** Último día de un reposo: el día de inicio cuenta como el primero. */
export function restUntil(from: string, days: number): string {
  const [y, m, d] = from.split("-").map(Number);
  const end = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days - 1));
  return end.toISOString().slice(0, 10);
}

const longDay = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1).toLocaleDateString("es-VE", { day: "numeric", month: "long", year: "numeric" });
};

/**
 * Texto de partida de cada documento. Quien lo emite lo revisa y lo completa: lo que va entre
 * corchetes es lo que falta escribir.
 */
export function certificateTemplate(
  kind: CertificateKind,
  ctx: { patient: string; document: string; doctor: string; today: string; restFrom?: string | null; restDays?: number | null },
): { title: string; body: string } {
  const who = `${ctx.patient}, titular del documento ${ctx.document}`;
  switch (kind) {
    case "constancia":
      return {
        title: "Constancia de asistencia",
        body: `Por medio de la presente se hace constar que ${who}, asistió a consulta médica en esta institución el día ${longDay(ctx.today)}.\n\nConstancia que se expide a petición de la parte interesada.`,
      };
    case "reposo": {
      const from = ctx.restFrom ?? ctx.today;
      const days = ctx.restDays ?? 1;
      return {
        title: "Reposo médico",
        body: `Quien suscribe hace constar que ${who}, fue evaluado(a) en esta institución y amerita reposo médico por ${days} ${days === 1 ? "día" : "días"}, desde el ${longDay(from)} hasta el ${longDay(restUntil(from, days))}, ambos inclusive.\n\nDiagnóstico: [diagnóstico]`,
      };
    }
    case "referencia":
      return {
        title: "Referencia médica",
        body: `Se refiere a ${who}, al servicio de [especialidad o institución].\n\nMotivo de la referencia: [motivo]\n\nResumen clínico: [hallazgos, estudios y tratamiento recibido]`,
      };
    case "informe":
      return { title: "Informe médico", body: `Paciente: ${who}.\n\nMotivo de consulta: [motivo]\n\nHallazgos: [hallazgos]\n\nDiagnóstico: [diagnóstico]\n\nTratamiento y recomendaciones: [tratamiento]` };
    case "consentimiento":
      return {
        title: "Consentimiento informado",
        body: `Yo, ${who}, declaro que ${ctx.doctor} me explicó de forma clara y en palabras que entiendo:\n\n1. El procedimiento o tratamiento propuesto: [procedimiento]\n2. Para qué se hace y qué beneficio se espera: [beneficios]\n3. Sus riesgos y molestias más frecuentes y los más graves: [riesgos]\n4. Las alternativas, incluida la de no hacerlo: [alternativas]\n\nPude hacer preguntas y me fueron respondidas. Entiendo que puedo retirar este consentimiento en cualquier momento antes del procedimiento, sin que eso afecte mi atención.\n\nPor lo anterior, autorizo que se realice el procedimiento indicado.`,
      };
  }
}
