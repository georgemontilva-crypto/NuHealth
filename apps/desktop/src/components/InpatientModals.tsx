import { useMutation, useQuery } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  DISCHARGE_KINDS,
  DISCHARGE_KIND_LABELS,
  EMPTY_VITALS,
  INPATIENT_NOTE_KIND_LABELS,
  admissionChargeInput,
  admissionInput,
  bedInput,
  dischargeInput,
  formatMoney,
  inpatientNoteInput,
  stayDays,
  type DischargeKind,
  type Vitals,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { useCan } from "../lib/session";
import PatientPicker, { type PickedPatient } from "./PatientPicker";
import Select from "./Select";
import { Badge, Button, Field, IconButton, Input, Modal, Notice, Segmented, Spinner, Switch, Textarea, cn } from "./ui";

export type Bed = Outputs["inpatient"]["beds"][number];
export type Admission = Outputs["inpatient"]["get"];

export const admissionNo = (n: number) => String(n).padStart(6, "0");
export const bedLabel = (bed: { name: string; area: string }) => (bed.area ? `${bed.name} · ${bed.area}` : bed.name);
export const daysLabel = (days: number) => (days === 1 ? "1 día" : `${days} días`);

const firstIssue = (error: { issues: { message?: string }[] }) => error.issues[0]?.message ?? "Revisa los datos";

function Actions({ onCancel, saving, label }: { onCancel: () => void; saving: boolean; label: string }) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
      <Button variant="secondary" onClick={onCancel}>
        Cancelar
      </Button>
      <Button type="submit" loading={saving}>
        {label}
      </Button>
    </div>
  );
}

/** Opciones de cama libre para ingresar o cambiar de cama. */
function useFreeBeds() {
  const trpc = useTRPC();
  const beds = useQuery(trpc.inpatient.beds.queryOptions());
  const options = (beds.data ?? []).filter((b) => b.active && !b.occupant).map((b) => ({ value: b.id, label: bedLabel(b) }));
  return { beds, options };
}

/* ───────────── Camas: crear, renombrar y desactivar ───────────── */

function BedForm({ bed, onDone }: { bed: Bed | null; onDone: () => void }) {
  const trpc = useTRPC();
  const [name, setName] = useState(bed?.name ?? "");
  const [area, setArea] = useState(bed?.area ?? "");
  const [active, setActive] = useState(bed?.active ?? true);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(
    trpc.inpatient.saveBed.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onDone();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = bedInput.safeParse({ id: bed?.id, name, area, active });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    save.mutate(parsed.data);
  };
  return (
    <form onSubmit={submit} noValidate className="space-y-3 rounded-2xl bg-field/60 p-3 sm:p-4">
      <p className="text-[15px] font-semibold">{bed ? "Editar cama" : "Nueva cama"}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="off" placeholder="Cama 1" className="bg-surface" />
        </Field>
        <Field label="Área, piso o habitación">
          <Input value={area} onChange={(e) => setArea(e.target.value)} maxLength={60} autoComplete="off" placeholder="Opcional" className="bg-surface" />
        </Field>
      </div>
      {bed ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm text-ink-2">{bed.occupant ? "Está ocupada: no se puede desactivar." : "Disponible para ingresos"}</p>
          <Switch checked={active} onChange={setActive} label="Cama disponible para ingresos" disabled={Boolean(bed.occupant)} />
        </div>
      ) : null}
      {error ? <Notice>{error}</Notice> : null}
      {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={save.isPending}>
          Guardar
        </Button>
        <Button variant="ghost" size="sm" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function BedsManager({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const beds = useQuery(trpc.inpatient.beds.queryOptions());
  const [editing, setEditing] = useState<Bed | "new" | null>(null);
  return (
    <Modal title="Camas" subtitle="Las camas disponibles para hospitalizar." onClose={onClose}>
      <div className="space-y-3">
        {editing ? (
          <BedForm key={editing === "new" ? "new" : editing.id} bed={editing === "new" ? null : editing} onDone={() => setEditing(null)} />
        ) : (
          <Button variant="secondary" size="sm" onClick={() => setEditing("new")} icon={<Plus className="size-4" />}>
            Agregar cama
          </Button>
        )}
        {beds.isPending ? (
          <div className="grid place-items-center py-8">
            <Spinner />
          </div>
        ) : beds.isError ? (
          <Notice>{errorMessage(beds.error)}</Notice>
        ) : beds.data.length === 0 ? (
          <p className="py-4 text-[15px] text-ink-2">Todavía no hay camas. Agrega la primera para poder hospitalizar.</p>
        ) : (
          <ul>
            {beds.data.map((bed) => (
              <li key={bed.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", !bed.active && "text-ink-3")}>{bed.name}</span>
                  {bed.area ? <span className="block truncate text-[13px] text-ink-3">{bed.area}</span> : null}
                </span>
                <Badge solid={Boolean(bed.occupant)}>{bed.occupant ? "Ocupada" : bed.active ? "Libre" : "Desactivada"}</Badge>
                <IconButton label={`Editar ${bed.name}`} onClick={() => setEditing(bed)} className="size-9">
                  <Pencil className="size-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/* ───────────── Ingreso ───────────── */

export function AdmitModal({ bedId, patient, onClose, onCreated }: { bedId?: string; patient?: PickedPatient; onClose: () => void; onCreated: (id: string) => void }) {
  const trpc = useTRPC();
  const { beds, options } = useFreeBeds();
  const doctors = useQuery(trpc.agenda.doctors.queryOptions());
  const [picked, setPicked] = useState<PickedPatient | null>(patient ?? null);
  const [bed, setBed] = useState(bedId ?? "");
  const [doctor, setDoctor] = useState("");
  const [reason, setReason] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [error, setError] = useState<string | null>(null);
  const admit = useMutation(
    trpc.inpatient.admit.mutationOptions({
      onSuccess: async (created) => {
        await queryClient.invalidateQueries();
        onCreated(created.id);
      },
    }),
  );
  const doctorOptions = (doctors.data ?? []).map((d) => ({ value: d.id, label: d.specialty ? `${d.fullName} · ${d.specialty}` : d.fullName }));
  // Con un solo profesional no hace falta elegirlo.
  const doctorId = doctor || (doctorOptions.length === 1 ? (doctorOptions[0]?.value ?? "") : "");

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!picked) return setError("Elige al paciente.");
    const parsed = admissionInput.safeParse({ patientId: picked.id, bedId: bed, doctorId, reason, diagnosis });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    admit.mutate(parsed.data);
  };

  return (
    <Modal title="Ingresar paciente" subtitle="El paciente ocupa la cama hasta su egreso." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Paciente">
          <PatientPicker value={picked} onChange={setPicked} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Cama" hint={beds.data && options.length === 0 ? "No hay camas libres." : undefined}>
            <Select label="Cama" value={bed} onChange={setBed} options={options} placeholder="Elegir cama" disabled={options.length === 0} />
          </Field>
          <Field label="Médico tratante">
            <Select label="Médico tratante" value={doctorId} onChange={setDoctor} options={doctorOptions} placeholder="Elegir médico" />
          </Field>
        </div>
        <Field label="Motivo del ingreso">
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} />
        </Field>
        <Field label="Diagnóstico de ingreso" hint="Opcional. Se puede precisar en las evoluciones.">
          <Input value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} maxLength={300} autoComplete="off" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {admit.isError ? <Notice>{errorMessage(admit.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={admit.isPending} label="Ingresar" />
      </form>
    </Modal>
  );
}

/* ───────────── Nota: evolución, indicaciones o enfermería ───────────── */

type NoteKind = "evolucion" | "indicacion" | "enfermeria";

const VITAL_FIELDS: { key: keyof Vitals; label: string; unit: string }[] = [
  { key: "systolic", label: "TA sistólica", unit: "mmHg" },
  { key: "diastolic", label: "TA diastólica", unit: "mmHg" },
  { key: "heartRate", label: "Frec. cardíaca", unit: "lpm" },
  { key: "respRate", label: "Frec. respiratoria", unit: "rpm" },
  { key: "temperature", label: "Temperatura", unit: "°C" },
  { key: "spo2", label: "Saturación", unit: "%" },
];

/** Resumen de signos vitales en una línea: "TA 120/80 mmHg · FC 78 lpm". */
export function vitalsLine(v: Vitals): string {
  const n = (value: number) => String(value).replace(".", ",");
  return [
    v.systolic !== null && v.diastolic !== null ? `TA ${v.systolic}/${v.diastolic} mmHg` : null,
    v.heartRate !== null ? `FC ${n(v.heartRate)} lpm` : null,
    v.respRate !== null ? `FR ${n(v.respRate)} rpm` : null,
    v.temperature !== null ? `Temp. ${n(v.temperature)} °C` : null,
    v.spo2 !== null ? `SpO₂ ${n(v.spo2)} %` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function NoteModal({ admissionId, onClose }: { admissionId: string; onClose: () => void }) {
  const trpc = useTRPC();
  const can = useCan();
  const medical = can("inpatient.admit");
  const kinds: NoteKind[] = medical ? ["evolucion", "indicacion", "enfermeria"] : ["enfermeria"];
  const [kind, setKind] = useState<NoteKind>(kinds[0] ?? "enfermeria");
  const [text, setText] = useState("");
  const [vitals, setVitals] = useState<Partial<Record<keyof Vitals, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const add = useMutation(
    trpc.inpatient.addNote.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const numbers: Vitals = { ...EMPTY_VITALS };
    for (const { key, label } of VITAL_FIELDS) {
      const raw = (vitals[key] ?? "").trim().replace(",", ".");
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isFinite(value)) return setError(`${label}: escribe un número.`);
      numbers[key] = value;
    }
    const parsed = inpatientNoteInput.safeParse({ admissionId, kind, text, vitals: numbers });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    add.mutate(parsed.data);
  };

  return (
    <Modal title="Nueva nota" subtitle="Una vez guardada no se modifica: lo que falte va en otra nota." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {kinds.length > 1 ? <Segmented value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: INPATIENT_NOTE_KIND_LABELS[k] }))} /> : null}
        <Field label={INPATIENT_NOTE_KIND_LABELS[kind]}>
          <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} maxLength={6000} />
        </Field>
        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-2">Signos vitales (opcional)</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {VITAL_FIELDS.map(({ key, label, unit }) => (
              <Field key={key} label={`${label} (${unit})`}>
                <Input value={vitals[key] ?? ""} onChange={(e) => setVitals((v) => ({ ...v, [key]: e.target.value }))} inputMode="decimal" autoComplete="off" className="tabular" />
              </Field>
            ))}
          </div>
        </div>
        {error ? <Notice>{error}</Notice> : null}
        {add.isError ? <Notice>{errorMessage(add.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={add.isPending} label="Guardar nota" />
      </form>
    </Modal>
  );
}

/* ───────────── Cambio de cama ───────────── */

export function MoveBedModal({ admission, onClose }: { admission: Admission; onClose: () => void }) {
  const trpc = useTRPC();
  const { beds, options } = useFreeBeds();
  const [bed, setBed] = useState("");
  const move = useMutation(
    trpc.inpatient.move.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  return (
    <Modal title="Cambiar de cama" subtitle={`Ahora está en ${bedLabel(admission.bed)}.`} onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (bed) move.mutate({ admissionId: admission.id, bedId: bed });
        }}
        className="space-y-4"
      >
        <Field label="Cama nueva" hint={beds.data && options.length === 0 ? "No hay camas libres." : undefined}>
          <Select label="Cama nueva" value={bed} onChange={setBed} options={options} placeholder="Elegir cama" disabled={options.length === 0} />
        </Field>
        {move.isError ? <Notice>{errorMessage(move.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={move.isPending} disabled={!bed}>
            Cambiar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Egreso ───────────── */

export function DischargeModal({ admission, onClose }: { admission: Admission; onClose: () => void }) {
  const trpc = useTRPC();
  const [kind, setKind] = useState<DischargeKind>("alta");
  const [summary, setSummary] = useState("");
  const [error, setError] = useState<string | null>(null);
  const discharge = useMutation(
    trpc.inpatient.discharge.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = dischargeInput.safeParse({ admissionId: admission.id, kind, summary });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    discharge.mutate(parsed.data);
  };
  return (
    <Modal title="Egreso" subtitle={`Libera ${bedLabel(admission.bed)}. Después del egreso la hospitalización ya no se puede cambiar.`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Tipo de egreso">
          <Select label="Tipo de egreso" value={kind} onChange={setKind} options={DISCHARGE_KINDS.map((k) => ({ value: k, label: DISCHARGE_KIND_LABELS[k] }))} />
        </Field>
        <Field label="Resumen de egreso" hint="Evolución, estado al egresar, tratamiento e indicaciones de control.">
          <Textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={7} maxLength={6000} />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {discharge.isError ? <Notice>{errorMessage(discharge.error)}</Notice> : null}
        <Actions onCancel={onClose} saving={discharge.isPending} label="Registrar egreso" />
      </form>
    </Modal>
  );
}

/* ───────────── Cobro en Caja ───────────── */

export function AdmissionChargeModal({ admission, onClose }: { admission: Admission; onClose: () => void }) {
  const trpc = useTRPC();
  const options = useQuery(trpc.inpatient.chargeOptions.queryOptions());
  const days = stayDays(admission.admittedAt, admission.dischargedAt ?? new Date());
  const [rows, setRows] = useState<{ serviceId: string; quantity: string }[]>([{ serviceId: "", quantity: String(days) }]);
  const [error, setError] = useState<string | null>(null);
  const charge = useMutation(
    trpc.inpatient.charge.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const services = options.data?.services ?? [];
  const currency = options.data?.currency ?? "";
  const total = rows.reduce((sum, row) => sum + (services.find((s) => s.id === row.serviceId)?.priceMinor ?? 0) * (Number(row.quantity) || 0), 0);
  const setRow = (index: number, patch: Partial<(typeof rows)[number]>) => setRows((list) => list.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const items = rows.filter((row) => row.serviceId).map((row) => ({ serviceId: row.serviceId, quantity: Number(row.quantity) || 0 }));
    const parsed = admissionChargeInput.safeParse({ admissionId: admission.id, items });
    if (!parsed.success) return setError(firstIssue(parsed.error));
    setError(null);
    charge.mutate(parsed.data);
  };

  return (
    <Modal title="Cargar a Caja" subtitle={`Queda un cobro pendiente para que lo cobre la caja. Estancia: ${daysLabel(days)}.`} onClose={onClose}>
      {options.isPending ? (
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      ) : options.isError ? (
        <Notice>{errorMessage(options.error)}</Notice>
      ) : !options.data ? (
        <Notice>La caja no está configurada. Primero hay que elegir las monedas en Caja.</Notice>
      ) : services.length === 0 ? (
        <Notice>No hay servicios con precio. Agrégalos en Caja (por ejemplo, “Día de hospitalización”).</Notice>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4">
          <ul className="space-y-2">
            {rows.map((row, index) => (
              <li key={index} className="grid grid-cols-[1fr_5rem_auto] items-center gap-2">
                <Select
                  label={`Servicio ${index + 1}`}
                  value={row.serviceId}
                  onChange={(serviceId) => setRow(index, { serviceId })}
                  options={services.map((s) => ({ value: s.id, label: `${s.name} · ${formatMoney(s.priceMinor, currency)}` }))}
                  placeholder="Elegir servicio"
                />
                <Input
                  aria-label={`Cantidad del servicio ${index + 1}`}
                  value={row.quantity}
                  onChange={(e) => setRow(index, { quantity: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                  inputMode="numeric"
                  autoComplete="off"
                  className="tabular text-center"
                />
                <IconButton label={`Quitar servicio ${index + 1}`} onClick={() => setRows((list) => list.filter((_, i) => i !== index))} disabled={rows.length === 1} className="disabled:opacity-40">
                  <Trash2 className="size-[18px]" />
                </IconButton>
              </li>
            ))}
          </ul>
          <Button variant="secondary" size="sm" onClick={() => setRows((list) => [...list, { serviceId: "", quantity: "1" }])} icon={<Plus className="size-4" />}>
            Agregar servicio
          </Button>
          <div className="flex items-center justify-between rounded-2xl bg-field px-4 py-3">
            <span className="text-[15px] text-ink-2">Total</span>
            <span className="tabular text-[19px] font-semibold tracking-[-0.02em]">{formatMoney(total, currency)}</span>
          </div>
          {error ? <Notice>{error}</Notice> : null}
          {charge.isError ? <Notice>{errorMessage(charge.error)}</Notice> : null}
          <Actions onCancel={onClose} saving={charge.isPending} label="Dejar cobro en Caja" />
        </form>
      )}
    </Modal>
  );
}
