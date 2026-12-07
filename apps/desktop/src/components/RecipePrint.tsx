import { createPortal } from "react-dom";
import { country as countryInfo } from "@nuhealth/shared";
import type { Outputs } from "../lib/api";
import { age, formatDoc, fullName } from "../lib/format";

type Consultation = Outputs["consultations"]["get"];
type Clinic = Outputs["clinic"]["get"];

const date = (d: Date) => d.toLocaleDateString("es-VE", { day: "numeric", month: "long", year: "numeric" });

function Sheet({ title, c, clinic, children }: { title: string; c: Consultation; clinic: Clinic | undefined; children: React.ReactNode }) {
  const years = age(c.patient.birthDate);
  return (
    <section style={{ minHeight: "118mm", display: "flex", flexDirection: "column", breakInside: "avoid" }}>
      <header style={{ display: "flex", justifyContent: "space-between", gap: "8mm", borderBottom: "1.5pt solid #000", paddingBottom: "3mm" }}>
        <div>
          <p style={{ fontSize: "14pt", fontWeight: 700 }}>{c.doctor.fullName}</p>
          {c.doctor.specialty ? <p>{c.doctor.specialty}</p> : null}
          {c.doctor.professionalId ? <p>{c.doctor.professionalId}</p> : null}
        </div>
        <div style={{ textAlign: "right", fontSize: "9.5pt" }}>
          <p style={{ fontWeight: 700, fontSize: "11pt" }}>{clinic?.name}</p>
          {clinic?.taxId ? (
            <p>
              {countryInfo(clinic.country).taxIdLabel} {clinic.taxId}
            </p>
          ) : null}
          {clinic?.address ? <p>{clinic.address}</p> : null}
          {clinic?.phone ? <p>Tel. {clinic.phone}</p> : null}
        </div>
      </header>

      <div style={{ display: "flex", justifyContent: "space-between", gap: "6mm", padding: "3mm 0", fontSize: "10pt", borderBottom: "0.5pt solid #000" }}>
        <p>
          <strong>Paciente:</strong> {fullName(c.patient)} · {formatDoc(c.patient.docType, c.patient.docNumber)}
          {years ? ` · ${years}` : ""}
        </p>
        <p style={{ whiteSpace: "nowrap" }}>{date(c.signedAt ?? c.startedAt)}</p>
      </div>

      <h2 style={{ margin: "4mm 0 2mm", fontSize: "13pt", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" }}>{title}</h2>
      <div style={{ flex: 1 }}>{children}</div>

      <footer style={{ display: "flex", justifyContent: "flex-end", paddingTop: "10mm" }}>
        <p style={{ width: "62mm", borderTop: "0.75pt solid #000", paddingTop: "1.5mm", textAlign: "center", fontSize: "9.5pt" }}>Firma y sello</p>
      </footer>
    </section>
  );
}

/**
 * Hoja que sale al imprimir: récipe arriba e indicaciones abajo, para cortar por la línea.
 * En pantalla no se ve; al imprimir es lo único que se ve (ver `.nh-print` en index.css).
 */
export default function RecipePrint({ consultation: c, clinic }: { consultation: Consultation; clinic: Clinic | undefined }) {
  const withInstructions = c.prescription.filter((item) => item.instructions);
  return createPortal(
    <div className="nh-print">
      <Sheet title="Récipe" c={c} clinic={clinic}>
        <ol style={{ paddingLeft: "6mm", listStyle: "decimal" }}>
          {c.prescription.map((item, i) => (
            <li key={i} style={{ marginBottom: "2.5mm" }}>
              <strong>{item.drug}</strong>
              {item.presentation ? <span> — {item.presentation}</span> : null}
            </li>
          ))}
        </ol>
      </Sheet>

      <div style={{ margin: "5mm 0", borderTop: "0.75pt dashed #000" }} />

      <Sheet title="Indicaciones" c={c} clinic={clinic}>
        <ol style={{ paddingLeft: "6mm", listStyle: "decimal" }}>
          {withInstructions.map((item, i) => (
            <li key={i} style={{ marginBottom: "2.5mm" }}>
              <strong>{item.drug}:</strong> {item.instructions}
            </li>
          ))}
        </ol>
        {c.indications ? <p style={{ marginTop: "3mm", whiteSpace: "pre-wrap" }}>{c.indications}</p> : null}
      </Sheet>
    </div>,
    document.body,
  );
}
