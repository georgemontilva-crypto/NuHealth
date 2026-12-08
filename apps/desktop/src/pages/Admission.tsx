import { useQuery } from "@tanstack/react-query";
import { ArrowRightLeft, BedDouble, ChevronLeft, ChevronRight, DoorOpen, Lock, NotebookPen, TriangleAlert, Wallet } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { CHARGE_STATUS_LABELS, DISCHARGE_KIND_LABELS, INPATIENT_NOTE_KIND_LABELS, formatMoney, stayDays } from "@nuhealth/shared";
import InpatientMedications from "../components/InpatientMedications";
import { AdmissionChargeModal, DischargeModal, MoveBedModal, NoteModal, admissionNo, bedLabel, daysLabel, vitalsLine } from "../components/InpatientModals";
import { Avatar, Badge, Button, Card, CardTitle, EmptyState, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { age, formatDateTime, formatDoc, fullName, personInitials, recordNo } from "../lib/format";
import { useCan } from "../lib/session";

function Block({ title, children }: { title: string; children: string }) {
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-ink-3">{title}</p>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{children}</p>
    </div>
  );
}

export default function AdmissionPage() {
  const { id = "" } = useParams();
  const trpc = useTRPC();
  const can = useCan();
  const [modal, setModal] = useState<"nota" | "cama" | "egreso" | "cobro" | null>(null);
  const query = useQuery(trpc.inpatient.get.queryOptions({ id }));

  if (query.isPending) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (query.isError) {
    return (
      <Card>
        <EmptyState icon={<BedDouble className="size-6" />} title="No se pudo abrir la hospitalización" text={errorMessage(query.error)} />
      </Card>
    );
  }

  const a = query.data;
  const p = a.patient;
  const active = a.status === "activa";
  const days = stayDays(a.admittedAt, a.dischargedAt ?? new Date());
  const years = age(p.birthDate);
  const canAdmit = can("inpatient.admit");

  return (
    <>
      <Link to="/hospitalizacion" className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-ink-2 transition hover:text-ink">
        <ChevronLeft className="size-[18px]" />
        Hospitalización
      </Link>

      <div className="grid items-start gap-4 lg:grid-cols-12">
        <Card className="lg:col-span-12">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <Avatar text={personInitials(p)} size="xl" solid />
            <div className="min-w-0 flex-1">
              <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em] sm:text-[34px]">
                {can("patients.view") ? (
                  <Link to={`/pacientes/${p.id}`} className="hover:underline">
                    {fullName(p)}
                  </Link>
                ) : (
                  fullName(p)
                )}
              </h1>
              <div className="mt-3 flex flex-wrap gap-2">
                <Badge solid>
                  {active ? null : <Lock className="size-3" aria-hidden />}
                  {active ? bedLabel(a.bed) : "Egresado"}
                </Badge>
                <Badge>{daysLabel(days)} de estancia</Badge>
                <Badge>Historia N.º {recordNo(p.recordNumber)}</Badge>
                <Badge>{formatDoc(p.docType, p.docNumber)}</Badge>
                {years ? <Badge>{years}</Badge> : null}
              </div>
            </div>
            {active && (can("inpatient.note") || canAdmit) ? (
              <div className="flex flex-wrap gap-2">
                {can("inpatient.note") ? (
                  <Button onClick={() => setModal("nota")} icon={<NotebookPen className="size-4" />}>
                    Nueva nota
                  </Button>
                ) : null}
                {canAdmit ? (
                  <>
                    <Button variant="secondary" onClick={() => setModal("cama")} icon={<ArrowRightLeft className="size-4" />}>
                      Cambiar cama
                    </Button>
                    <Button variant="secondary" onClick={() => setModal("egreso")} icon={<DoorOpen className="size-4" />}>
                      Egreso
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </Card>

        <div className="grid gap-4 lg:col-span-5">
          {p.allergies ? (
            <Card className="border-2 border-ink">
              <CardTitle action={<TriangleAlert className="size-5" aria-hidden />}>Alergias</CardTitle>
              <p className="whitespace-pre-wrap text-[15px] font-medium leading-relaxed">{p.allergies}</p>
            </Card>
          ) : null}

          <Card>
            <CardTitle action={<Badge className="tabular">N.º {admissionNo(a.number)}</Badge>}>Ingreso</CardTitle>
            <div className="space-y-4">
              <Block title="Motivo">{a.reason}</Block>
              {a.diagnosis ? <Block title="Diagnóstico de ingreso">{a.diagnosis}</Block> : null}
              <Block title="Médico tratante">{a.doctorName}</Block>
              <Block title="Fecha de ingreso">{formatDateTime(a.admittedAt)}</Block>
              {!active ? <Block title="Última cama">{bedLabel(a.bed)}</Block> : null}
            </div>
          </Card>

          {!active && a.dischargeKind && a.dischargedAt ? (
            <Card>
              <CardTitle action={<Badge solid>{DISCHARGE_KIND_LABELS[a.dischargeKind]}</Badge>}>Egreso</CardTitle>
              <div className="space-y-4">
                <Block title="Fecha de egreso">{`${formatDateTime(a.dischargedAt)}${a.dischargedByName ? ` · ${a.dischargedByName}` : ""}`}</Block>
                {a.dischargeSummary ? <Block title="Resumen de egreso">{a.dischargeSummary}</Block> : null}
              </div>
            </Card>
          ) : null}

          <Card>
            <CardTitle
              action={
                canAdmit ? (
                  <Button variant="secondary" size="sm" onClick={() => setModal("cobro")} icon={<Wallet className="size-4" />}>
                    Cargar a Caja
                  </Button>
                ) : undefined
              }
            >
              Cobros
            </CardTitle>
            {a.charges.length === 0 ? (
              <p className="text-[15px] text-ink-3">Sin cobros de esta hospitalización.</p>
            ) : (
              <ul className="-mx-2">
                {a.charges.map((c) => {
                  const row = (
                    <>
                      <span className="min-w-0 flex-1">
                        <span className={c.status === "anulado" ? "tabular block text-[15px] font-medium text-ink-3 line-through" : "tabular block text-[15px] font-medium"}>
                          {formatMoney(c.totalMinor, c.currency)}
                        </span>
                        <span className="tabular block truncate text-[13px] text-ink-3">
                          Recibo N.º {String(c.number).padStart(6, "0")} · {formatDateTime(c.createdAt)}
                        </span>
                      </span>
                      <Badge solid={c.status === "pagado"}>{CHARGE_STATUS_LABELS[c.status]}</Badge>
                    </>
                  );
                  return (
                    <li key={c.id} className="border-b border-line last:border-0">
                      {can("billing.view") ? (
                        <Link to={`/caja?cobro=${c.id}`} className="flex items-center gap-3 rounded-2xl p-2.5 transition hover:bg-field">
                          {row}
                          <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
                        </Link>
                      ) : (
                        <div className="flex items-center gap-3 p-2.5">{row}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="grid gap-4 lg:col-span-7">
        <InpatientMedications admissionId={a.id} active={active} allergies={p.allergies} />
        <Card>
          <CardTitle>Evolución y notas</CardTitle>
          {a.notes === null ? (
            <p className="text-[15px] text-ink-3">Tu rol no tiene acceso a las notas clínicas.</p>
          ) : a.notes.length === 0 ? (
            <EmptyState
              icon={<NotebookPen className="size-6" />}
              title="Sin notas todavía"
              text={active ? "Las evoluciones, indicaciones y notas de enfermería aparecerán aquí." : undefined}
            />
          ) : (
            <ol className="space-y-3">
              {a.notes.map((note) => (
                <li key={note.id} className="rounded-2xl bg-field/60 p-4">
                  <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge solid={note.kind === "indicacion"} className={note.kind === "indicacion" ? undefined : "!bg-surface"}>
                      {INPATIENT_NOTE_KIND_LABELS[note.kind]}
                    </Badge>
                    <span className="text-[13px] text-ink-3">
                      {formatDateTime(note.createdAt)} · {note.authorName}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{note.text}</p>
                  {note.vitals && vitalsLine(note.vitals) ? <p className="tabular mt-2 text-[13px] font-medium text-ink-2">{vitalsLine(note.vitals)}</p> : null}
                </li>
              ))}
            </ol>
          )}
        </Card>
        </div>
      </div>

      {modal === "nota" ? <NoteModal admissionId={a.id} onClose={() => setModal(null)} /> : null}
      {modal === "cama" ? <MoveBedModal admission={a} onClose={() => setModal(null)} /> : null}
      {modal === "egreso" ? <DischargeModal admission={a} onClose={() => setModal(null)} /> : null}
      {modal === "cobro" ? <AdmissionChargeModal admission={a} onClose={() => setModal(null)} /> : null}
    </>
  );
}
