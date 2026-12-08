import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Pill, Plus } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  ADMINISTRATION_STATUS_LABELS,
  MEDICATION_ROUTES,
  MEDICATION_ROUTE_LABELS,
  administrationInput,
  allergyWarnings,
  medicationOrderInput,
  type AdministrationStatus,
  type MedicationRoute,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDateTime, formatTime } from "../lib/format";
import { useCan } from "../lib/session";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, EmptyState, Field, Input, Modal, Notice, Segmented, Spinner, Switch, Textarea, cn } from "./ui";

type Order = Outputs["inpatient"]["medications"]["orders"][number];

const FREQUENCIES = [
  { value: "", label: "Dosis única o según necesidad" },
  ...[4, 6, 8, 12, 24, 48, 72].map((h) => ({ value: String(h), label: h === 24 ? "Cada 24 horas (una vez al día)" : `Cada ${h} horas` })),
];

export const frequencyLabel = (everyHours: number | null) => (everyHours ? (everyHours === 24 ? "cada 24 h" : `cada ${everyHours} h`) : "dosis única o según necesidad");

/** "Toca ahora", "atrasada 2 h" o "próxima 14:30". */
function dueLabel(next: Date | null): { text: string; due: boolean } | null {
  if (!next) return null;
  const minutes = Math.round((next.getTime() - Date.now()) / 60_000);
  if (minutes > 30) {
    const sameDay = next.toDateString() === new Date().toDateString();
    return { text: `Próxima ${sameDay ? formatTime(next) : formatDateTime(next)}`, due: false };
  }
  if (minutes >= -30) return { text: "Toca ahora", due: true };
  const late = -minutes;
  return { text: late < 120 ? `Atrasada ${late} min` : `Atrasada ${Math.round(late / 60)} h`, due: true };
}

function Actions({ onCancel, saving, label, disabled }: { onCancel: () => void; saving: boolean; label: string; disabled?: boolean }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="secondary" onClick={onCancel}>
        Cancelar
      </Button>
      <Button type="submit" loading={saving} disabled={disabled}>
        {label}
      </Button>
    </div>
  );
}

function OrderModal({ admissionId, allergies, onClose }: { admissionId: string; allergies: string | null; onClose: () => void }) {
  const trpc = useTRPC();
  const [drug, setDrug] = useState("");
  const [dose, setDose] = useState("");
  const [route, setRoute] = useState<MedicationRoute>("oral");
  const [every, setEvery] = useState("8");
  const [instructions, setInstructions] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warnings = allergyWarnings(allergies, [drug]);
  const order = useMutation(
    trpc.inpatient.orderMedication.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = medicationOrderInput.safeParse({ admissionId, drug, dose, route, everyHours: every ? Number(every) : null, instructions, acknowledgeAllergies: warnings.length > 0 && acknowledged });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    order.mutate(parsed.data);
  };
  return (
    <Modal title="Indicar medicamento" subtitle="Lo indicado no se modifica: para cambiarlo, se suspende y se indica de nuevo." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Medicamento">
          <Input
            value={drug}
            onChange={(e) => {
              setDrug(e.target.value);
              setAcknowledged(false);
            }}
            maxLength={120}
            autoComplete="off"
            placeholder="Ceftriaxona"
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Dosis">
            <Input value={dose} onChange={(e) => setDose(e.target.value)} maxLength={80} autoComplete="off" placeholder="1 g" />
          </Field>
          <Field label="Vía">
            <Select label="Vía de administración" value={route} onChange={setRoute} options={MEDICATION_ROUTES.map((r) => ({ value: r, label: MEDICATION_ROUTE_LABELS[r] }))} />
          </Field>
        </div>
        <Field label="Frecuencia">
          <Select label="Frecuencia" value={every} onChange={setEvery} options={FREQUENCIES} placeholder="Dosis única o según necesidad" />
        </Field>
        <Field label="Indicaciones">
          <Textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={2} maxLength={300} placeholder="Opcional: diluir en…, si hay dolor, suspender si…" />
        </Field>
        {warnings.length > 0 ? (
          <div className="space-y-3 rounded-2xl border-2 border-ink p-4">
            <p className="text-[15px] font-semibold">Alerta de alergia</p>
            <p className="text-sm font-medium">Alergias registradas: {allergies}</p>
            <p className="text-sm">{warnings[0]?.message}</p>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <p className="text-sm font-medium">Revisé la alergia y mantengo la indicación</p>
              <Switch checked={acknowledged} onChange={setAcknowledged} label="Revisé la alergia y mantengo la indicación" />
            </div>
          </div>
        ) : null}
        {error ? <Notice>{error}</Notice> : null}
        {order.isError ? <Notice>{errorMessage(order.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={order.isPending} label="Indicar" disabled={warnings.length > 0 && !acknowledged} />
      </form>
    </Modal>
  );
}

function AdministerModal({ order, onClose }: { order: Order; onClose: () => void }) {
  const trpc = useTRPC();
  const [status, setStatus] = useState<AdministrationStatus>("administrada");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const administer = useMutation(
    trpc.inpatient.administer.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = administrationInput.safeParse({ orderId: order.id, status, note });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    administer.mutate(parsed.data);
  };
  return (
    <Modal title={order.drug} subtitle={`${order.dose} · ${MEDICATION_ROUTE_LABELS[order.route]} · ${frequencyLabel(order.everyHours)}`} onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        {order.instructions ? <p className="rounded-2xl bg-field px-4 py-3 text-sm">{order.instructions}</p> : null}
        <p className="text-sm text-ink-2">
          {order.lastGivenAt ? `Última dosis: ${formatDateTime(order.lastGivenAt)}${order.lastGivenByName ? `, ${order.lastGivenByName}` : ""}.` : "Todavía no se ha administrado ninguna dosis."}
        </p>
        <Segmented value={status} onChange={setStatus} options={(["administrada", "omitida"] as const).map((s) => ({ value: s, label: ADMINISTRATION_STATUS_LABELS[s] }))} />
        <Field label={status === "omitida" ? "Por qué no se administró" : "Observación"}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={300} placeholder={status === "omitida" ? "Paciente en ayuno, rechazó la dosis, sin existencia…" : "Opcional"} />
        </Field>
        <p className="text-[13px] text-ink-3">Queda registrado con tu nombre y la hora de este momento. No se puede modificar después.</p>
        {error ? <Notice>{error}</Notice> : null}
        {administer.isError ? <Notice>{errorMessage(administer.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={administer.isPending} label="Registrar" />
      </form>
    </Modal>
  );
}

function StopModal({ order, onClose }: { order: Order; onClose: () => void }) {
  const trpc = useTRPC();
  const [reason, setReason] = useState("");
  const stop = useMutation(
    trpc.inpatient.stopMedication.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  return (
    <Modal title="Suspender medicamento" subtitle={`${order.drug} ${order.dose}`} onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          stop.mutate({ orderId: order.id, reason });
        }}
        className="space-y-4"
      >
        <Field label="Motivo">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoComplete="off" placeholder="Cambio a vía oral, completó tratamiento…" />
        </Field>
        {stop.isError ? <Notice>{errorMessage(stop.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={stop.isPending} label="Suspender" disabled={reason.trim().length < 3} />
      </form>
    </Modal>
  );
}

/** Medicamentos indicados en la hospitalización y el registro de cada dosis. */
export default function InpatientMedications({ admissionId, active, allergies }: { admissionId: string; active: boolean; allergies: string | null }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("records.view");
  // Se refresca solo: "toca ahora" depende de la hora.
  const meds = useQuery(trpc.inpatient.medications.queryOptions({ admissionId }, { enabled: allowed, refetchInterval: 60_000 }));
  const [ordering, setOrdering] = useState(false);
  const [giving, setGiving] = useState<Order | null>(null);
  const [stopping, setStopping] = useState<Order | null>(null);
  const [showLog, setShowLog] = useState(false);
  if (!allowed) return null;

  const canOrder = active && can("inpatient.admit");
  const canGive = active && can("inpatient.note");
  const orders = meds.data?.orders ?? [];
  const current = orders.filter((o) => o.status === "activa");
  const stopped = orders.filter((o) => o.status === "suspendida");
  const due = current.filter((o) => dueLabel(o.nextDoseAt)?.due).length;

  return (
    <Card>
      <CardTitle
        action={
          canOrder ? (
            <Button variant="secondary" size="sm" onClick={() => setOrdering(true)} icon={<Plus className="size-4" />}>
              Indicar
            </Button>
          ) : due > 0 ? (
            <Badge solid>{due === 1 ? "1 dosis por dar" : `${due} dosis por dar`}</Badge>
          ) : undefined
        }
      >
        Medicamentos
      </CardTitle>
      {meds.isPending ? (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      ) : meds.isError ? (
        <Notice>{errorMessage(meds.error)}</Notice>
      ) : orders.length === 0 ? (
        <EmptyState icon={<Pill className="size-6" />} title="Sin medicamentos indicados" text={active ? "Los que indique el médico aparecerán aquí para registrar cada dosis." : undefined} />
      ) : (
        <div className="space-y-3">
          {current.map((order) => {
            const label = dueLabel(order.nextDoseAt);
            return (
              <div key={order.id} className={cn("rounded-2xl p-4", label?.due ? "border-2 border-ink" : "bg-field/60")}>
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold">
                      {order.drug} <span className="font-medium">{order.dose}</span>
                    </p>
                    <p className="text-sm text-ink-2">
                      {MEDICATION_ROUTE_LABELS[order.route]} · {frequencyLabel(order.everyHours)}
                    </p>
                    {order.instructions ? <p className="mt-1 text-sm">{order.instructions}</p> : null}
                    <p className="tabular mt-1.5 text-[13px] text-ink-3">
                      {order.lastGivenAt ? `Última: ${formatDateTime(order.lastGivenAt)} · ${order.doses} dosis` : "Sin dosis registradas"} · indicó {order.orderedByName}
                    </p>
                  </div>
                  {label ? <Badge solid={label.due}>{label.text}</Badge> : null}
                </div>
                {canGive || canOrder ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {canGive ? (
                      <Button size="sm" onClick={() => setGiving(order)} icon={<Check className="size-4" />}>
                        Registrar dosis
                      </Button>
                    ) : null}
                    {canOrder ? (
                      <Button variant="ghost" size="sm" onClick={() => setStopping(order)}>
                        Suspender
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {stopped.length > 0 ? (
            <ul className="space-y-1 pt-1">
              {stopped.map((order) => (
                <li key={order.id} className="text-sm text-ink-3">
                  <span className="line-through">
                    {order.drug} {order.dose}
                  </span>{" "}
                  · suspendido{order.stopReason ? `: ${order.stopReason}` : ""}
                </li>
              ))}
            </ul>
          ) : null}
          {meds.data && meds.data.log.length > 0 ? (
            <div className="border-t border-line pt-3">
              <Button variant="ghost" size="sm" onClick={() => setShowLog((v) => !v)}>
                {showLog ? "Ocultar registro" : `Ver registro de dosis (${meds.data.log.length})`}
              </Button>
              {showLog ? (
                <ol className="mt-2 space-y-2">
                  {meds.data.log.map((entry) => (
                    <li key={entry.id} className="flex items-start gap-3 text-sm">
                      <span className="tabular w-28 shrink-0 text-ink-3">{formatDateTime(entry.givenAt)}</span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("font-medium", entry.status === "omitida" && "line-through")}>
                          {entry.drug} {entry.dose}
                        </span>
                        <span className="text-ink-2">
                          {" "}
                          · {entry.status === "omitida" ? "no administrada" : "administrada"} · {entry.givenByName}
                        </span>
                        {entry.note ? <span className="block text-ink-2">{entry.note}</span> : null}
                      </span>
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      {ordering ? <OrderModal admissionId={admissionId} allergies={allergies} onClose={() => setOrdering(false)} /> : null}
      {giving ? <AdministerModal order={giving} onClose={() => setGiving(null)} /> : null}
      {stopping ? <StopModal order={stopping} onClose={() => setStopping(null)} /> : null}
    </Card>
  );
}
