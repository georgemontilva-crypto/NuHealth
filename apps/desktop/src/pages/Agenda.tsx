import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, Phone, Plus, Stethoscope, UserRound, Video } from "lucide-react";
import { type FormEvent, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import {
  APPOINTMENT_DURATIONS,
  APPOINTMENT_STATUS_LABELS,
  appointmentInput,
  type AppointmentStatus,
} from "@nuhealth/shared";
import DatePicker, { todayIso } from "../components/DatePicker";
import PatientPicker, { type PickedPatient } from "../components/PatientPicker";
import Select from "../components/Select";
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, Notice, PageHeader, Segmented, Spinner, Textarea, cn } from "../components/ui";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatLongDate, formatTime, recordNo } from "../lib/format";
import { useCan, useSession } from "../lib/session";

type Appointment = Outputs["agenda"]["list"][number];

const WEEKDAYS = ["lun", "mar", "mié", "jue", "vie", "sáb", "dom"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (day: string, time = "00:00") => {
  const [y, m, d] = day.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1, hh ?? 0, mm ?? 0);
};
const addDays = (day: string, n: number) => {
  const d = fromIso(day);
  d.setDate(d.getDate() + n);
  return iso(d);
};
/** Lunes de la semana a la que pertenece el día. */
const weekStart = (day: string) => addDays(day, -((fromIso(day).getDay() + 6) % 7));

/** Horas del día cada 15 minutos, de 6:00 a 21:45. */
const TIMES = Array.from({ length: 64 }, (_, i) => {
  const value = `${pad(6 + Math.floor(i / 4))}:${pad((i % 4) * 15)}`;
  return { value, label: value };
});
const DURATIONS = APPOINTMENT_DURATIONS.map((m) => ({ value: String(m), label: m < 60 ? `${m} min` : m === 60 ? "1 hora" : `${m / 60} horas` }));

const INACTIVE: AppointmentStatus[] = ["cancelada", "no_asistio"];

function StatusBadge({ status }: { status: AppointmentStatus }) {
  const solid = status === "en_espera" || status === "atendida";
  return (
    <Badge solid={solid} className={cn(status === "confirmada" && "ring-1 ring-ink", INACTIVE.includes(status) && "line-through")}>
      {APPOINTMENT_STATUS_LABELS[status]}
    </Badge>
  );
}

/* ───────────── Formulario de cita ───────────── */

function nextHalfHour(): string {
  const now = new Date();
  const minutes = Math.ceil((now.getHours() * 60 + now.getMinutes() + 1) / 30) * 30;
  const clamped = Math.min(Math.max(minutes, 6 * 60), 21 * 60 + 30);
  return `${pad(Math.floor(clamped / 60))}:${pad(clamped % 60)}`;
}

function AppointmentForm({
  appointment,
  day,
  doctorId,
  onClose,
}: {
  appointment: Appointment | null;
  day: string;
  doctorId: string;
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const me = useSession();
  const doctors = useQuery(trpc.agenda.doctors.queryOptions());
  const [patient, setPatient] = useState<PickedPatient | null>(
    appointment
      ? {
          id: appointment.patientId,
          firstName: appointment.patientFirstName,
          lastName: appointment.patientLastName,
          recordNumber: appointment.patientRecordNumber,
          docType: appointment.patientDocType,
          docNumber: appointment.patientDocNumber,
        }
      : null,
  );
  const [form, setForm] = useState(() => ({
    doctorId: appointment?.doctorId ?? doctorId,
    date: appointment ? iso(appointment.startsAt) : day,
    time: appointment ? formatTime(appointment.startsAt) : day === todayIso() ? nextHalfHour() : "08:00",
    duration: String(appointment?.durationMinutes ?? 30),
    modality: (appointment?.modality === "virtual" ? "virtual" : "presencial") as "presencial" | "virtual",
    reason: appointment?.reason ?? "",
    notes: appointment?.notes ?? "",
  }));
  const [error, setError] = useState<string | null>(null);

  // Si solo hay un profesional, o quien agenda atiende pacientes, queda elegido de entrada.
  const options = (doctors.data ?? []).map((d) => ({ value: d.id, label: d.specialty ? `${d.fullName} · ${d.specialty}` : d.fullName }));
  const chosenDoctor = form.doctorId || (options.length === 1 ? options[0]!.value : options.find((o) => o.value === me.id)?.value) || "";

  const done = async () => {
    await queryClient.invalidateQueries();
    onClose();
  };
  const create = useMutation(trpc.agenda.create.mutationOptions({ onSuccess: done }));
  const update = useMutation(trpc.agenda.update.mutationOptions({ onSuccess: done }));
  const saving = create.isPending || update.isPending;
  const serverError = create.error ?? update.error;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = appointmentInput.safeParse({
      patientId: patient?.id ?? "",
      doctorId: chosenDoctor,
      startsAt: form.date ? fromIso(form.date, form.time) : undefined,
      durationMinutes: Number(form.duration),
      modality: form.modality,
      reason: form.reason,
      notes: form.notes,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
      return;
    }
    setError(null);
    if (appointment) update.mutate({ id: appointment.id, data: parsed.data });
    else create.mutate(parsed.data);
  };

  // La lista de horas incluye la hora actual de la cita aunque no caiga en un cuarto de hora.
  const times = TIMES.some((t) => t.value === form.time) ? TIMES : [...TIMES, { value: form.time, label: form.time }].sort((a, b) => a.value.localeCompare(b.value));

  return (
    <Modal title={appointment ? "Editar cita" : "Nueva cita"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Paciente">
          <PatientPicker value={patient} onChange={setPatient} />
        </Field>
        <Field label="Profesional">
          <Select
            label="Profesional"
            value={chosenDoctor}
            onChange={(id) => setForm((f) => ({ ...f, doctorId: id }))}
            options={options}
            placeholder={doctors.isPending ? "Cargando…" : "Elegir profesional"}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Fecha">
            <DatePicker label="Fecha de la cita" required value={form.date} onChange={(date) => setForm((f) => ({ ...f, date }))} />
          </Field>
          <Field label="Hora">
            <Select label="Hora" value={form.time} onChange={(time) => setForm((f) => ({ ...f, time }))} options={times} />
          </Field>
          <Field label="Duración">
            <Select label="Duración" value={form.duration} onChange={(duration) => setForm((f) => ({ ...f, duration }))} options={DURATIONS} />
          </Field>
        </div>
        <Field label="Modalidad">
          <Segmented
            value={form.modality}
            onChange={(modality) => setForm((f) => ({ ...f, modality }))}
            options={[
              { value: "presencial", label: "Presencial" },
              { value: "virtual", label: "Virtual" },
            ]}
          />
        </Field>
        <Field label="Motivo">
          <Input value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} placeholder="Control, primera consulta…" autoComplete="off" />
        </Field>
        <Field label="Notas">
          <Textarea value={form.notes} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} rows={2} />
        </Field>
        {error || serverError ? <Notice>{error ?? errorMessage(serverError)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={saving}>
            {appointment ? "Guardar cambios" : "Agendar cita"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Detalle de cita ───────────── */

/** Cita virtual: abre la videollamada en el navegador del equipo, donde la cámara funciona mejor. */
function VideoCall({ appointmentId }: { appointmentId: string }) {
  const trpc = useTRPC();
  const [copied, setCopied] = useState(false);
  const link = useMutation(trpc.portal.videoLink.mutationOptions());
  const enter = () =>
    link.mutate(
      { appointmentId },
      {
        onSuccess: ({ url }) => {
          if (!window.open(url, "_blank", "noopener")) void navigator.clipboard?.writeText(url).then(() => setCopied(true));
        },
      },
    );
  const copy = () => link.mutate({ appointmentId }, { onSuccess: ({ url }) => void navigator.clipboard?.writeText(url).then(() => setCopied(true)) });
  return (
    <div className="space-y-3 rounded-2xl bg-field px-4 py-4">
      <p className="text-sm leading-relaxed text-ink-2">La sala abre 15 minutos antes de la cita. El paciente entra desde su app; tú, desde este botón. No se graba.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={enter} loading={link.isPending} icon={<Video className="size-4" />}>
          Entrar a la videollamada
        </Button>
        <Button size="sm" variant="secondary" onClick={copy} disabled={link.isPending}>
          {copied ? "Enlace copiado" : "Copiar mi enlace"}
        </Button>
      </div>
      {copied ? <p className="text-[13px] leading-relaxed text-ink-3">Ábrelo en un navegador con cámara. Es solo para ti: no se lo envíes al paciente.</p> : null}
      {link.isError ? <Notice>{errorMessage(link.error)}</Notice> : null}
    </div>
  );
}

function AppointmentDetail({ appointment, onClose, onEdit }: { appointment: Appointment; onClose: () => void; onEdit: () => void }) {
  const trpc = useTRPC();
  const can = useCan();
  const setStatus = useMutation(
    trpc.agenda.setStatus.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const go = (status: AppointmentStatus) => setStatus.mutate({ id: appointment.id, status });
  const me = useSession();
  const navigate = useNavigate();
  const startConsultation = useMutation(
    trpc.consultations.create.mutationOptions({
      onSuccess: async ({ id }) => {
        await queryClient.invalidateQueries();
        navigate(`/consultas/${id}`);
      },
    }),
  );
  // Solo el profesional de la cita la atiende desde aquí.
  const canAttend = can("records.edit") && appointment.doctorId === me.id;
  const s = appointment.status;
  const open = s === "programada" || s === "confirmada" || s === "en_espera";

  return (
    <Modal
      title={`${appointment.patientFirstName} ${appointment.patientLastName}`}
      subtitle={`${formatLongDate(appointment.startsAt)} · ${formatTime(appointment.startsAt)} · ${appointment.durationMinutes} min`}
      onClose={onClose}
      size="sm"
    >
      <div className="space-y-5">
        <div className="flex flex-wrap gap-2">
          <StatusBadge status={s} />
          <Badge>Historia N.º {recordNo(appointment.patientRecordNumber)}</Badge>
        </div>
        <dl className="space-y-3 text-[15px]">
          <div className="flex items-center gap-3">
            <Stethoscope className="size-[18px] shrink-0 text-ink-3" aria-hidden />
            <dd>{appointment.doctorName}</dd>
          </div>
          {appointment.patientPhone ? (
            <div className="flex items-center gap-3">
              <Phone className="size-[18px] shrink-0 text-ink-3" aria-hidden />
              <dd>
                <a href={`tel:${appointment.patientPhone}`} className="underline underline-offset-4">
                  {appointment.patientPhone}
                </a>
              </dd>
            </div>
          ) : null}
          {appointment.modality === "virtual" || appointment.origin === "app" || appointment.coverage === "plan" ? (
            <div className="flex flex-wrap gap-2">
              {appointment.coverage === "plan" ? <Badge solid>Por su plan de salud</Badge> : null}
              {appointment.modality === "virtual" ? <Badge solid>Cita virtual</Badge> : null}
              {appointment.origin === "app" ? <Badge>Pedida por la app</Badge> : null}
            </div>
          ) : null}
          {appointment.modality === "virtual" && open ? <VideoCall appointmentId={appointment.id} /> : null}
          {appointment.reason ? <p className="rounded-2xl bg-field px-4 py-3">{appointment.reason}</p> : null}
          {appointment.notes ? <p className="whitespace-pre-wrap text-sm text-ink-2">{appointment.notes}</p> : null}
        </dl>

        {setStatus.isError ? <Notice>{errorMessage(setStatus.error)}</Notice> : null}
        {startConsultation.isError ? <Notice>{errorMessage(startConsultation.error)}</Notice> : null}

        {canAttend && open ? (
          <Button
            className="w-full"
            loading={startConsultation.isPending}
            onClick={() => startConsultation.mutate({ patientId: appointment.patientId, appointmentId: appointment.id })}
            icon={<Stethoscope className="size-[18px]" />}
          >
            Atender: abrir consulta
          </Button>
        ) : null}

        {can("agenda.edit") ? (
          <div className="grid gap-2">
            {s === "programada" ? <Button variant={canAttend ? "secondary" : "primary"} onClick={() => go("confirmada")} loading={setStatus.isPending}>Confirmar cita</Button> : null}
            {s === "confirmada" ? <Button variant={canAttend ? "secondary" : "primary"} onClick={() => go("en_espera")} loading={setStatus.isPending}>Llegó: pasar a sala de espera</Button> : null}
            {s === "en_espera" ? <Button variant={canAttend ? "secondary" : "primary"} onClick={() => go("atendida")} loading={setStatus.isPending}>Marcar como atendida</Button> : null}
            {s === "programada" ? <Button variant="secondary" onClick={() => go("en_espera")}>Llegó: pasar a sala de espera</Button> : null}
            {s === "programada" || s === "confirmada" ? <Button variant="secondary" onClick={() => go("no_asistio")}>No asistió</Button> : null}
            {!open && s !== "atendida" ? <Button onClick={() => go("programada")} loading={setStatus.isPending}>Reactivar cita</Button> : null}
            {s !== "atendida" && s !== "cancelada" ? <Button variant="secondary" onClick={onEdit}>Editar o reprogramar</Button> : null}
            {open ? <Button variant="ghost" onClick={() => go("cancelada")}>Cancelar cita</Button> : null}
          </div>
        ) : null}

        {can("patients.view") ? (
          <Link to={`/pacientes/${appointment.patientId}`} className="flex items-center justify-center gap-2 text-sm font-medium text-ink-2 hover:text-ink">
            <UserRound className="size-4" /> Ver ficha del paciente
          </Link>
        ) : null}
      </div>
    </Modal>
  );
}

/* ───────────── Página ───────────── */

export default function Agenda() {
  const trpc = useTRPC();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const today = todayIso();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(params.get("dia") ?? "") ? (params.get("dia") as string) : today;
  const [doctorId, setDoctorId] = useState("all");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Appointment | null>(null);

  const setDay = (next: string) => setParams({ dia: next }, { replace: true });
  const monday = weekStart(day);
  const week = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(monday, i)), [monday]);

  const doctors = useQuery(trpc.agenda.doctors.queryOptions());
  const list = useQuery(
    trpc.agenda.list.queryOptions(
      { from: fromIso(monday), to: fromIso(addDays(monday, 7)), doctorId: doctorId === "all" ? undefined : doctorId },
      { placeholderData: keepPreviousData },
    ),
  );

  const byDay = useMemo(() => {
    const map = new Map<string, Appointment[]>();
    for (const a of list.data ?? []) {
      const key = iso(a.startsAt);
      map.set(key, [...(map.get(key) ?? []), a]);
    }
    return map;
  }, [list.data]);
  const items = byDay.get(day) ?? [];
  const active = items.filter((a) => !INACTIVE.includes(a.status));
  const opened = (list.data ?? []).find((a) => a.id === openId) ?? null;

  const noDoctors = doctors.data?.length === 0;
  const canEdit = can("agenda.edit");
  const doctorOptions = [{ value: "all", label: "Todos los profesionales" }, ...(doctors.data ?? []).map((d) => ({ value: d.id, label: d.fullName }))];
  const monthLabel = fromIso(day).toLocaleDateString("es-VE", { month: "long", year: "numeric" });

  return (
    <>
      <PageHeader
        title="Agenda"
        subtitle={`${formatLongDate(fromIso(day))}${day === today ? " · hoy" : ""}`}
        actions={
          <>
            {day !== today ? (
              <Button variant="surface" onClick={() => setDay(today)}>
                Ir a hoy
              </Button>
            ) : null}
            {canEdit ? (
              <Button onClick={() => setCreating(true)} disabled={noDoctors} icon={<Plus className="size-[18px]" />}>
                Nueva cita
              </Button>
            ) : null}
          </>
        }
      />

      {noDoctors ? (
        <div className="mb-4">
          <Notice>
            Todavía no hay profesionales que atiendan pacientes. En Usuarios, crea un usuario con rol Médico o activa el estetoscopio en un usuario
            existente.
          </Notice>
        </div>
      ) : null}

      <Card className="mb-4 !p-3 sm:!p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <IconButton label="Semana anterior" onClick={() => setDay(addDays(day, -7))} className="size-10">
            <ChevronLeft className="size-[18px]" />
          </IconButton>
          <p className="min-w-0 flex-1 truncate text-center text-[15px] font-semibold first-letter:uppercase sm:flex-none sm:px-2">{monthLabel}</p>
          <IconButton label="Semana siguiente" onClick={() => setDay(addDays(day, 7))} className="size-10">
            <ChevronRight className="size-[18px]" />
          </IconButton>
          <div className="w-full sm:ml-auto sm:w-64">
            <Select label="Profesional" value={doctorId} onChange={setDoctorId} options={doctorOptions} className="!h-11" />
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {week.map((d, i) => {
            const count = (byDay.get(d) ?? []).filter((a) => !INACTIVE.includes(a.status)).length;
            const selected = d === day;
            return (
              <button
                key={d}
                type="button"
                onClick={() => setDay(d)}
                aria-pressed={selected}
                aria-label={`${formatLongDate(fromIso(d))}, ${count} citas`}
                className={cn(
                  "flex flex-col items-center gap-0.5 rounded-2xl py-2.5 transition active:scale-95",
                  selected ? "bg-invert text-on-invert" : "hover:bg-field",
                  d === today && !selected && "ring-1 ring-ink",
                )}
              >
                <span className={cn("text-[11px] font-medium uppercase", selected ? "opacity-70" : "text-ink-3")}>{WEEKDAYS[i]}</span>
                <span className="tabular text-[19px] font-semibold leading-tight">{Number(d.slice(8))}</span>
                <span className={cn("tabular text-[11px] font-medium", count === 0 && "opacity-0", !selected && "text-ink-2")}>{count}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card className="!p-3 sm:!p-4">
        {list.isPending ? (
          <div className="grid place-items-center py-20">
            <Spinner className="size-7" />
          </div>
        ) : list.isError ? (
          <EmptyState icon={<CalendarDays className="size-6" />} title="No se pudo cargar la agenda" text={errorMessage(list.error)} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={<CalendarDays className="size-6" />}
            title="Sin citas este día"
            text={canEdit && !noDoctors ? "Agenda la primera para empezar." : undefined}
            action={
              canEdit && !noDoctors ? (
                <Button onClick={() => setCreating(true)} icon={<Plus className="size-[18px]" />}>
                  Nueva cita
                </Button>
              ) : undefined
            }
          />
        ) : (
          <>
            <p className="px-2 pb-2 pt-1 text-[13px] text-ink-3 sm:px-3">
              {active.length} {active.length === 1 ? "cita" : "citas"}
              {items.length !== active.length ? ` · ${items.length - active.length} sin efecto` : ""}
            </p>
            <ul style={{ opacity: list.isPlaceholderData ? 0.6 : 1 }}>
              {items.map((a) => {
                const off = INACTIVE.includes(a.status);
                return (
                  <li key={a.id} className="border-b border-line last:border-0">
                    <button
                      type="button"
                      onClick={() => setOpenId(a.id)}
                      className="flex w-full items-center gap-3 rounded-2xl px-2 py-3 text-left transition hover:bg-field sm:gap-4 sm:px-3"
                    >
                      <span className={cn("w-14 shrink-0", off && "opacity-40")}>
                        <span className="tabular block text-[17px] font-semibold leading-tight">{formatTime(a.startsAt)}</span>
                        <span className="tabular block text-xs text-ink-3">{a.durationMinutes} min</span>
                      </span>
                      <span className={cn("min-w-0 flex-1", off && "opacity-50")}>
                        <span className={cn("block truncate text-[15px] font-medium sm:text-base", off && "line-through")}>
                          {a.patientLastName}, {a.patientFirstName}
                        </span>
                        <span className="block truncate text-[13px] text-ink-3">
                          {[a.modality === "virtual" ? "Virtual" : null, a.coverage === "plan" ? "Por plan" : null, a.origin === "app" ? "Pedida por la app" : null, a.reason, doctorId === "all" ? a.doctorName : null].filter(Boolean).join(" · ") ||
                            "Sin motivo indicado"}
                        </span>
                      </span>
                      <StatusBadge status={a.status} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </Card>

      {creating ? <AppointmentForm appointment={null} day={day} doctorId={doctorId === "all" ? "" : doctorId} onClose={() => setCreating(false)} /> : null}
      {editing ? <AppointmentForm appointment={editing} day={day} doctorId="" onClose={() => setEditing(null)} /> : null}
      {opened && !editing ? (
        <AppointmentDetail
          appointment={opened}
          onClose={() => setOpenId(null)}
          onEdit={() => {
            setEditing(opened);
            setOpenId(null);
          }}
        />
      ) : null}
    </>
  );
}
