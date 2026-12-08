import { CalendarPlus, ChevronRight, FileSignature, MapPin, Phone, Siren, Video } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { type Appointment, type LabOrder, type Me, type PatientRequest, api } from "./api";
import { Ambulance } from "./ambulance";
import { CallEntry } from "./call";
import { STEP_SECONDS, identityCode } from "./totp";
import { Badge, Button, Card, Empty, Field, Input, Notice, Sheet, cn, fmt } from "./ui";

type Patient = NonNullable<Me["patient"]>;
type Act = (type: PatientRequest["type"], payload: Record<string, unknown>) => Promise<void>;

const STATUS: Record<string, string> = { programada: "Programada", confirmada: "Confirmada", en_espera: "En sala de espera", atendida: "Atendida", no_asistio: "No asististe", cancelada: "Cancelada" };
const FLAGS: Record<string, string> = { alto: "Alto", bajo: "Bajo", anormal: "Fuera de lo normal", normal: "Normal" };
const OPEN = ["programada", "confirmada", "en_espera"];
const upcoming = (list: Appointment[]) => list.filter((a) => OPEN.includes(a.status) && new Date(a.startsAt).getTime() > Date.now() - 2 * 3_600_000).sort((a, b) => a.startsAt.localeCompare(b.startsAt));
const message = (problem: unknown) => (problem instanceof Error ? problem.message : "Algo falló. Intenta de nuevo.");

function Title({ children, sub }: { children: string; sub?: string }) {
  return (
    <header className="mb-4 px-1">
      <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.035em]">{children}</h1>
      {sub ? <p className="mt-1 text-[15px] text-ink-2">{sub}</p> : null}
    </header>
  );
}

function AppointmentLine({ a }: { a: Appointment }) {
  return (
    <div className="min-w-0">
      <p className="text-[17px] font-semibold leading-snug">{fmt.day(a.startsAt)}</p>
      <p className="tabular mt-0.5 text-[15px] text-ink-2">
        {fmt.time(a.startsAt)} · {a.doctorName}
      </p>
      <p className="mt-1 flex items-center gap-1.5 text-[13px] text-ink-3">
        {a.modality === "virtual" ? <Video className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}
        {a.modality === "virtual" ? "Cita virtual" : "En la clínica"}
        {a.reason ? ` · ${a.reason}` : ""}
      </p>
    </div>
  );
}

/* ───────────── Inicio ───────────── */

export function Home({ me, patient, go, ambulance, refresh }: { me: Me; patient: Patient; go: (tab: "resultados" | "citas" | "codigo" | "firmas" | "plan") => void; ambulance: (payload: Record<string, unknown>) => Promise<string>; refresh: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const next = upcoming(patient.appointments)[0];
  const latest = patient.labOrders[0];
  const pending = me.requests.filter((r) => r.status === "pendiente").length;
  const approvals = patient.approvals ?? [];
  const sent = (id: string) => me.requests.some((r) => r.status === "pendiente" && r.payload.approvalId === id);
  const toAnswer = approvals.filter((a) => a.status === "pendiente" && !sent(a.id));
  const phone = me.clinic.emergencyPhone || me.clinic.phone;
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <Title sub={me.clinic.name}>{`Hola, ${patient.firstName.split(" ")[0]}`}</Title>
        {phone ? (
          <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="mt-1 inline-flex h-11 shrink-0 items-center gap-2 rounded-full bg-invert px-4 text-sm font-semibold text-on-invert">
            <Phone className="size-4" aria-hidden />
            Emergencia
          </a>
        ) : null}
      </div>

      <button type="button" onClick={() => go("citas")} className="block w-full text-left">
        <Card invert>
          <p className="text-[13px] font-medium opacity-70">Tu próxima cita</p>
          {next ? (
            <>
              <p className="mt-2 text-[24px] font-semibold leading-tight tracking-[-0.02em]">{fmt.day(next.startsAt)}</p>
              <p className="tabular mt-1 text-[17px]">
                {fmt.time(next.startsAt)} · {next.doctorName}
              </p>
              <p className="mt-3 text-[13px] opacity-70">
                {next.modality === "virtual" ? "Cita virtual" : "En la clínica"} · {STATUS[next.status] ?? next.status}
              </p>
            </>
          ) : (
            <>
              <p className="mt-2 text-[22px] font-semibold leading-tight tracking-[-0.02em]">No tienes citas pendientes</p>
              <p className="mt-2 text-[14px] opacity-70">{me.booking.enabled ? "Toca aquí para pedir una." : "Llama a la clínica para agendar."}</p>
            </>
          )}
        </Card>
      </button>

      {toAnswer.length ? (
        <button type="button" onClick={() => go("firmas")} className="block w-full text-left">
          <Card className="flex items-center gap-3 border-2 border-ink">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-invert text-on-invert">
              <FileSignature className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-semibold">{toAnswer.length === 1 ? "La clínica espera tu respuesta" : `La clínica espera ${toAnswer.length} respuestas`}</p>
              <p className="mt-0.5 truncate text-sm text-ink-2">{toAnswer.map((a) => a.title).join(" · ")}</p>
            </div>
            <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
          </Card>
        </button>
      ) : approvals.length ? (
        <button type="button" onClick={() => go("firmas")} className="block w-full text-left">
          <Card className="flex items-center justify-between gap-3 !py-4">
            <p className="text-[15px] font-medium">Documentos y cobros</p>
            <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
          </Card>
        </button>
      ) : null}

      {pending ? (
        <Card>
          <p className="text-[15px] font-medium">{pending === 1 ? "Una solicitud espera respuesta" : `${pending} solicitudes esperan respuesta`}</p>
          <p className="mt-1 text-sm leading-relaxed text-ink-2">La clínica las procesa en uno o dos minutos. Si su internet está caído, puede tardar más.</p>
        </Card>
      ) : null}

      <div className="grid grid-cols-2 gap-3">
        <button type="button" onClick={() => go("resultados")} className="text-left">
          <Card className="h-full">
            <p className="text-[13px] font-medium text-ink-3">Resultados</p>
            <p className="tabular mt-2 text-[34px] font-semibold leading-none tracking-[-0.03em]">{patient.labOrders.length}</p>
            <p className="mt-2 text-[13px] leading-snug text-ink-2">{latest ? `Último: ${fmt.shortDay(latest.resultedAt)}` : "Aún no hay resultados"}</p>
          </Card>
        </button>
        <button type="button" onClick={() => go("codigo")} className="text-left">
          <Card className="h-full">
            <p className="text-[13px] font-medium text-ink-3">Mi código</p>
            <p className="mt-2 text-[17px] font-semibold leading-snug">Identifícate en recepción</p>
            <p className="mt-2 text-[13px] leading-snug text-ink-2">Funciona sin internet</p>
          </Card>
        </button>
      </div>

      {me.clinic.plans && (patient.membership || (me.plans ?? []).length) ? (
        <button type="button" onClick={() => go("plan")} className="block w-full text-left">
          <Card className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-ink-3">{patient.membership ? "Mi plan de salud" : "Planes de salud"}</p>
              <p className="mt-1 truncate text-[17px] font-semibold">{patient.membership ? patient.membership.planName : "Consultas y descuentos por una mensualidad"}</p>
              {patient.membership ? <p className="mt-0.5 text-[13px] text-ink-2">{patient.membership.status === "activa" ? `Al día · ${patient.membership.benefits.filter((b) => b.unlocked).length} de ${patient.membership.benefits.length} beneficios habilitados` : patient.membership.status === "vencida" ? "Vencido: paga tu mensualidad en la clínica" : "Solicitado: falta la primera mensualidad"}</p> : null}
            </div>
            <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
          </Card>
        </button>
      ) : null}

      <Card>
        <p className="text-[13px] font-medium text-ink-3">Emergencias</p>
        {me.clinic.ambulance ? (
          <>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">Pide una ambulancia de la clínica enviando tu ubicación. Llamar por teléfono sigue siendo lo más rápido: si puedes hablar, llama.</p>
            <Button className="mt-3" onClick={() => setAsking(true)} icon={<Siren className="size-5" aria-hidden />}>
              Pedir ambulancia
            </Button>
          </>
        ) : null}
        {phone ? (
          <>
            {me.clinic.ambulance ? null : (
              <p className="mt-2 text-sm leading-relaxed text-ink-2">El botón llama directo a {me.clinic.emergencyPhone ? "emergencias de la clínica" : "la clínica"}. Si la vida de alguien corre peligro, llama también al número de emergencias de tu zona.</p>
            )}
            <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="mt-3 inline-flex h-[52px] w-full items-center justify-center gap-2 rounded-full bg-field text-[16px] font-semibold">
              <Phone className="size-5" aria-hidden />
              Llamar al {phone}
            </a>
          </>
        ) : (
          <p className="mt-2 text-sm leading-relaxed text-ink-2">La clínica no ha publicado un teléfono de emergencias. Ante una emergencia, llama al número de emergencias de tu zona.</p>
        )}
      </Card>
      {asking ? <Ambulance me={me} patient={patient} send={ambulance} refresh={refresh} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}

/* ───────────── Resultados ───────────── */

export function Results({ orders, clinic }: { orders: LabOrder[]; clinic: string }) {
  const [open, setOpen] = useState<LabOrder | null>(null);
  return (
    <div className="space-y-3">
      <Title sub="Validados por el laboratorio">Resultados</Title>
      {orders.length === 0 ? (
        <Empty title="Todavía no hay resultados" text="Aparecen aquí cuando el laboratorio de la clínica los valida." />
      ) : (
        orders.map((order) => {
          const off = order.items.filter((i) => i.flag && i.flag !== "normal").length;
          return (
            <button key={order.id} type="button" onClick={() => setOpen(order)} className="block w-full text-left">
              <Card className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[17px] font-semibold">{fmt.date(order.resultedAt)}</p>
                  <p className="mt-0.5 truncate text-sm text-ink-2">{order.items.map((i) => i.name).join(", ")}</p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    <Badge>Orden N.º {order.number}</Badge>
                    {off ? <Badge solid>{off === 1 ? "1 valor fuera de rango" : `${off} valores fuera de rango`}</Badge> : null}
                  </div>
                </div>
                <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
              </Card>
            </button>
          );
        })
      )}
      {open ? (
        <Sheet title={fmt.date(open.resultedAt)} onClose={() => setOpen(null)}>
          <ul className="divide-y divide-line">
            {open.items.map((item, index) => {
              const off = Boolean(item.flag && item.flag !== "normal");
              return (
                <li key={index} className="py-3.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="text-[15px] font-medium">{item.name}</p>
                    <p className={cn("tabular shrink-0 text-[17px]", off ? "font-bold" : "font-semibold")}>
                      {item.result || "—"} <span className="text-[13px] font-normal text-ink-3">{item.unit}</span>
                    </p>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <p className="text-[13px] text-ink-3">{item.reference ? `Referencia: ${item.reference}` : ""}</p>
                    {item.flag ? <Badge solid={off}>{FLAGS[item.flag] ?? item.flag}</Badge> : null}
                  </div>
                </li>
              );
            })}
          </ul>
          {open.notes ? <p className="mt-2 rounded-2xl bg-field px-4 py-3 text-sm leading-relaxed">{open.notes}</p> : null}
          <p className="mt-4 text-[13px] leading-relaxed text-ink-3">Estos resultados los interpreta tu médico. Un valor fuera de rango no siempre indica un problema: consulta en {clinic || "la clínica"}.</p>
        </Sheet>
      ) : null}
    </div>
  );
}

/* ───────────── Citas ───────────── */

function Booking({ me, act, onClose }: { me: Me; act: Act; onClose: () => void }) {
  const { doctors, slots, allowVirtual } = me.booking;
  const [doctorId, setDoctorId] = useState(doctors.length === 1 ? doctors[0]!.id : "");
  const [modality, setModality] = useState<"presencial" | "virtual">("presencial");
  const [day, setDay] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [reason, setReason] = useState("");
  const [coverage, setCoverage] = useState<"particular" | "plan">("particular");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const plan = me.patient?.membership?.status === "activa" ? me.patient.membership : null;

  const mine = useMemo(() => slots.filter((s) => s.doctorId === doctorId), [slots, doctorId]);
  const days = useMemo(() => [...new Set(mine.map((s) => fmt.dayKey(s.startsAt)))].sort(), [mine]);
  const chosenDay = days.includes(day) ? day : (days[0] ?? "");
  const times = mine.filter((s) => fmt.dayKey(s.startsAt) === chosenDay);
  const slot = times.find((s) => s.startsAt === startsAt);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!slot) return setError("Elige un horario.");
    setBusy(true);
    setError(null);
    try {
      await act("appointment.request", { doctorId, startsAt: slot.startsAt, minutes: slot.minutes, modality, reason, coverage: plan ? coverage : "particular" });
      setSent(true);
    } catch (problem) {
      setError(message(problem));
      setStartsAt("");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <Sheet title="Solicitud enviada" onClose={onClose}>
        <p className="text-[15px] leading-relaxed text-ink-2">La clínica la confirma en uno o dos minutos. Cuando quede agendada la verás en tus citas; si ese horario se ocupó antes, te avisamos aquí para que elijas otro.</p>
        <Button className="mt-5" onClick={onClose}>
          Listo
        </Button>
      </Sheet>
    );
  }
  return (
    <Sheet title="Pedir una cita" onClose={onClose}>
      <form onSubmit={submit} className="space-y-5">
        <div>
          <p className="mb-2 text-sm font-medium text-ink-2">Profesional</p>
          <div className="space-y-2">
            {doctors.map((d) => (
              <button key={d.id} type="button" aria-pressed={doctorId === d.id} onClick={() => (setDoctorId(d.id), setStartsAt(""))} className={cn("block w-full rounded-2xl px-4 py-3 text-left", doctorId === d.id ? "bg-invert text-on-invert" : "bg-field")}>
                <span className="block text-[15px] font-semibold">{d.name}</span>
                {d.specialty ? <span className="block text-[13px] opacity-70">{d.specialty}</span> : null}
              </button>
            ))}
          </div>
        </div>

        {doctorId ? (
          days.length === 0 ? (
            <Notice>Este profesional no tiene horarios libres por la app en los próximos días. Llama a la clínica.</Notice>
          ) : (
            <>
              {allowVirtual ? (
                <div>
                  <p className="mb-2 text-sm font-medium text-ink-2">¿Cómo quieres la cita?</p>
                  <div className="grid grid-cols-2 gap-2">
                    {(["presencial", "virtual"] as const).map((m) => (
                      <button key={m} type="button" aria-pressed={modality === m} onClick={() => setModality(m)} className={cn("flex h-[52px] items-center justify-center gap-2 rounded-2xl text-[15px] font-semibold", modality === m ? "bg-invert text-on-invert" : "bg-field")}>
                        {m === "virtual" ? <Video className="size-[18px]" aria-hidden /> : <MapPin className="size-[18px]" aria-hidden />}
                        {m === "virtual" ? "Virtual" : "En la clínica"}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              <div>
                <p className="mb-2 text-sm font-medium text-ink-2">Día</p>
                <div className="-mx-5 flex gap-2 overflow-x-auto px-5 pb-1">
                  {days.map((key) => {
                    const sample = mine.find((s) => fmt.dayKey(s.startsAt) === key)!;
                    const [weekday, ...rest] = fmt.shortDay(sample.startsAt).split(" ");
                    return (
                      <button key={key} type="button" aria-pressed={chosenDay === key} onClick={() => (setDay(key), setStartsAt(""))} className={cn("shrink-0 rounded-2xl px-4 py-2.5 text-center", chosenDay === key ? "bg-invert text-on-invert" : "bg-field")}>
                        <span className="block text-[12px] opacity-70">{weekday?.replace(",", "")}</span>
                        <span className="block text-[15px] font-semibold whitespace-nowrap">{rest.join(" ")}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium text-ink-2">Hora</p>
                <div className="grid grid-cols-3 gap-2">
                  {times.map((s) => (
                    <button key={s.startsAt} type="button" aria-pressed={startsAt === s.startsAt} onClick={() => setStartsAt(s.startsAt)} className={cn("tabular h-12 rounded-2xl text-[15px] font-semibold", startsAt === s.startsAt ? "bg-invert text-on-invert" : "bg-field")}>
                      {fmt.time(s.startsAt)}
                    </button>
                  ))}
                </div>
              </div>
              {plan ? (
                <div>
                  <p className="mb-2 text-sm font-medium text-ink-2">¿Cómo la pagas?</p>
                  <div className="grid grid-cols-2 gap-2">
                    {(["particular", "plan"] as const).map((c) => (
                      <button key={c} type="button" aria-pressed={coverage === c} onClick={() => setCoverage(c)} className={cn("h-[52px] rounded-2xl px-2 text-[15px] font-semibold", coverage === c ? "bg-invert text-on-invert" : "bg-field")}>
                        {c === "plan" ? "Por mi plan" : "Particular"}
                      </button>
                    ))}
                  </div>
                  {coverage === "plan" ? <p className="mt-2 text-[13px] leading-relaxed text-ink-3">La clínica confirma en recepción qué cubre {plan.planName} para esta cita.</p> : null}
                </div>
              ) : null}
              <Field label="Motivo (opcional)">
                <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} placeholder="Control, primera consulta…" autoComplete="off" />
              </Field>
            </>
          )
        ) : null}
        {error ? <Notice>{error}</Notice> : null}
        <Button type="submit" loading={busy} disabled={!slot}>
          {slot ? `Pedir cita · ${fmt.shortDay(slot.startsAt)}, ${fmt.time(slot.startsAt)}` : "Elige un horario"}
        </Button>
      </form>
    </Sheet>
  );
}

export function Appointments({ me, patient, act, token }: { me: Me; patient: Patient; act: Act; token: string }) {
  const [booking, setBooking] = useState(false);
  const [open, setOpen] = useState<Appointment | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const next = upcoming(patient.appointments);
  const past = patient.appointments.filter((a) => !next.includes(a)).sort((a, b) => b.startsAt.localeCompare(a.startsAt));
  const requests = me.requests.filter((r) => r.type === "appointment.request" && (r.status === "pendiente" || (r.status === "rechazada" && Date.now() - new Date(r.createdAt).getTime() < 3 * 86_400_000)));
  const inFlight = (id: string) => me.requests.some((r) => r.status === "pendiente" && r.payload.appointmentId === id);

  const send = async (type: "appointment.confirm" | "appointment.cancel", id: string) => {
    setBusy(type);
    setError(null);
    try {
      await act(type, { appointmentId: id });
      setOpen(null);
    } catch (problem) {
      setError(message(problem));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <Title>Citas</Title>
      {me.booking.enabled ? (
        <Button onClick={() => setBooking(true)} icon={<CalendarPlus className="size-5" aria-hidden />}>
          Pedir una cita
        </Button>
      ) : (
        <Card>
          <p className="text-sm leading-relaxed text-ink-2">La clínica no está recibiendo citas por la app. {me.clinic.phone ? `Llama al ${me.clinic.phone}.` : "Llama a la clínica para agendar."}</p>
        </Card>
      )}

      {requests.map((r) => (
        <Card key={r.id} className="border border-line">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[15px] font-semibold">
                {fmt.shortDay(String(r.payload.startsAt))}, {fmt.time(String(r.payload.startsAt))}
              </p>
              <p className="mt-1 text-sm leading-relaxed text-ink-2">{r.status === "pendiente" ? "Esperando que la clínica la confirme." : r.message}</p>
            </div>
            <Badge solid={r.status === "rechazada"}>{r.status === "pendiente" ? "En proceso" : "No se agendó"}</Badge>
          </div>
        </Card>
      ))}

      {next.length === 0 && requests.length === 0 ? <Empty title="Sin citas próximas" text="Cuando tengas una cita agendada aparecerá aquí." /> : null}
      {next.map((a) => (
        <button key={a.id} type="button" onClick={() => (setError(null), setOpen(a))} className="block w-full text-left">
          <Card className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <AppointmentLine a={a} />
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                <Badge solid={a.status === "confirmada"}>{STATUS[a.status] ?? a.status}</Badge>
                {inFlight(a.id) ? <Badge>Cambio en proceso</Badge> : null}
              </div>
            </div>
            <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
          </Card>
        </button>
      ))}

      {past.length ? (
        <>
          <p className="px-1 pt-3 text-[13px] font-medium text-ink-3">Anteriores</p>
          <Card className="divide-y divide-line !py-1">
            {past.slice(0, 20).map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-medium">{fmt.shortDay(a.startsAt)} · {a.doctorName}</p>
                  <p className="tabular text-[13px] text-ink-3">{fmt.time(a.startsAt)}</p>
                </div>
                <Badge>{STATUS[a.status] ?? a.status}</Badge>
              </div>
            ))}
          </Card>
        </>
      ) : null}

      {booking ? <Booking me={me} act={act} onClose={() => setBooking(false)} /> : null}
      {open ? (
        <Sheet title="Tu cita" onClose={() => setOpen(null)}>
          <AppointmentLine a={open} />
          {open.modality === "virtual" ? (
            <div className="mt-4 rounded-2xl bg-field px-4 py-4">
              <CallEntry id={open.id} auth={{ token }} compact />
            </div>
          ) : null}
          {inFlight(open.id) ? (
            <p className="mt-4 text-sm leading-relaxed text-ink-2">Ya enviaste un cambio para esta cita. La clínica lo procesa en uno o dos minutos.</p>
          ) : (
            <div className="mt-5 space-y-2">
              {error ? <Notice>{error}</Notice> : null}
              {open.status === "programada" ? (
                <Button loading={busy === "appointment.confirm"} disabled={busy !== null} onClick={() => void send("appointment.confirm", open.id)}>
                  Confirmar que voy
                </Button>
              ) : null}
              {open.status !== "en_espera" ? (
                <Button variant="secondary" loading={busy === "appointment.cancel"} disabled={busy !== null} onClick={() => void send("appointment.cancel", open.id)}>
                  Cancelar la cita
                </Button>
              ) : null}
            </div>
          )}
        </Sheet>
      ) : null}
    </div>
  );
}

/* ───────────── Mi código ───────────── */

export function IdentityCode({ secret }: { secret: string }) {
  const [now, setNow] = useState(() => Date.now());
  const [code, setCode] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const step = Math.floor(now / 1000 / STEP_SECONDS);
  const left = STEP_SECONDS - (Math.floor(now / 1000) % STEP_SECONDS);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    let alive = true;
    identityCode(secret, step * STEP_SECONDS * 1000)
      .then((value) => alive && setCode(value))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [secret, step]);

  return (
    <div className="space-y-3">
      <Title sub="Para identificarte en la clínica">Mi código</Title>
      <Card className="py-10 text-center">
        {failed ? (
          <Notice>Este navegador no puede generar el código. Abre la app desde su dirección segura (https).</Notice>
        ) : (
          <>
            <p aria-live="off" className="tabular text-[52px] font-semibold leading-none tracking-[0.08em]">
              {code ? `${code.slice(0, 3)} ${code.slice(3)}` : "··· ···"}
            </p>
            <div className="mx-auto mt-7 h-1.5 w-40 overflow-hidden rounded-full bg-field">
              <div className="h-full rounded-full bg-ink transition-[width] duration-500 ease-linear" style={{ width: `${(left / STEP_SECONDS) * 100}%` }} />
            </div>
            <p className="tabular mt-3 text-[13px] text-ink-3">Cambia en {left} s</p>
          </>
        )}
      </Card>
      <Card>
        <p className="text-sm leading-relaxed text-ink-2">Díctale estos números a la persona de recepción cuando te los pida. Confirman que eres tú sin mostrar tu documento, y funcionan aunque no tengas internet.</p>
        <p className="mt-3 text-sm leading-relaxed text-ink-2">No se los des a nadie por teléfono ni por mensaje: la clínica solo los pide en persona.</p>
      </Card>
    </div>
  );
}

/* ───────────── Cuenta ───────────── */

export function Account({ me, patient, token, onLogout }: { me: Me; patient: Patient; token: string; onLogout: () => void }) {
  const [changing, setChanging] = useState(false);
  const [form, setForm] = useState({ current: "", next: "", repeat: "" });
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (form.next.length < 10 || !/[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(form.next) || !/[0-9]/.test(form.next)) return setState({ error: "La contraseña nueva necesita al menos 10 caracteres, con letras y números." });
    if (form.next !== form.repeat) return setState({ error: "Las dos contraseñas nuevas no coinciden." });
    setState({ busy: true });
    try {
      await api.password(token, form.current, form.next);
      setState({ done: true });
      setForm({ current: "", next: "", repeat: "" });
    } catch (problem) {
      setState({ error: message(problem) });
    }
  };

  return (
    <div className="space-y-3">
      <Title>Cuenta</Title>
      <Card>
        <p className="text-[20px] font-semibold leading-tight tracking-[-0.02em]">
          {patient.firstName} {patient.lastName}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge solid>Historia N.º {String(patient.recordNumber).padStart(6, "0")}</Badge>
          <Badge>{patient.document}</Badge>
        </div>
      </Card>
      <Card>
        <p className="text-[13px] font-medium text-ink-3">Tu clínica</p>
        <p className="mt-2 text-[17px] font-semibold">{me.clinic.name}</p>
        {me.clinic.address ? <p className="mt-1 text-sm leading-relaxed text-ink-2">{me.clinic.address}</p> : null}
        {me.clinic.phone ? (
          <a href={`tel:${me.clinic.phone.replace(/[^+\d]/g, "")}`} className="mt-3 inline-flex h-11 items-center gap-2 rounded-full bg-field px-4 text-sm font-semibold">
            <Phone className="size-4" aria-hidden />
            {me.clinic.phone}
          </a>
        ) : null}
        {me.syncedAt ? <p className="mt-4 text-[13px] text-ink-3">Datos al día: {fmt.shortDay(me.syncedAt)}, {fmt.time(me.syncedAt)}</p> : null}
      </Card>
      <Card>
        <p className="text-sm leading-relaxed text-ink-2">Aquí ves solo lo que la clínica publica para ti. Si quieres dejar de usar la app, pide en recepción que retiren tu acceso: tu cuenta y tus datos se borran de este servicio.</p>
      </Card>
      <Button variant="surface" onClick={() => (setState({}), setChanging(true))}>
        Cambiar contraseña
      </Button>
      <Button variant="surface" onClick={onLogout}>
        Salir
      </Button>

      {changing ? (
        <Sheet title="Cambiar contraseña" onClose={() => setChanging(false)}>
          {state.done ? (
            <>
              <p className="text-[15px] leading-relaxed text-ink-2">Tu contraseña quedó cambiada.</p>
              <Button className="mt-5" onClick={() => setChanging(false)}>
                Listo
              </Button>
            </>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <Field label="Contraseña actual">
                <Input type="password" value={form.current} onChange={(e) => setForm((f) => ({ ...f, current: e.target.value }))} autoComplete="current-password" />
              </Field>
              <Field label="Contraseña nueva" hint="Al menos 10 caracteres, con letras y números.">
                <Input type="password" value={form.next} onChange={(e) => setForm((f) => ({ ...f, next: e.target.value }))} autoComplete="new-password" />
              </Field>
              <Field label="Repite la contraseña nueva">
                <Input type="password" value={form.repeat} onChange={(e) => setForm((f) => ({ ...f, repeat: e.target.value }))} autoComplete="new-password" />
              </Field>
              {state.error ? <Notice>{state.error}</Notice> : null}
              <Button type="submit" loading={state.busy}>
                Guardar
              </Button>
            </form>
          )}
        </Sheet>
      ) : null}
    </div>
  );
}
