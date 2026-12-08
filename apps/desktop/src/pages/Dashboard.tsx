import { useQuery } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  BedDouble,
  CalendarDays,
  FlaskConical,
  Pill,
  Plus,
  ShieldCheck,
  Stethoscope,
  UsersRound,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { APPOINTMENT_STATUS_LABELS, AUDIT_ACTION_LABELS, LICENSE_STATE_LABELS, tidyName, type AppointmentStatus } from "@nuhealth/shared";
import { LogoMark } from "../components/Logo";
import { Avatar, Badge, Button, Card, CardTitle, EmptyState, IconButton, PageHeader, Spinner, cn } from "../components/ui";
import { useTRPC } from "../lib/api";
import { formatLongDate, formatTime, fullName, greeting, personInitials, recordNo, timeAgo } from "../lib/format";
import { useCan, useSession } from "../lib/session";

const MODULES: { name: string; icon: LucideIcon; stage: string; ready?: boolean }[] = [
  { name: "Pacientes", icon: UsersRound, stage: "Disponible", ready: true },
  { name: "Usuarios y auditoría", icon: ShieldCheck, stage: "Disponible", ready: true },
  { name: "Agenda", icon: CalendarDays, stage: "Disponible", ready: true },
  { name: "Historia clínica", icon: Stethoscope, stage: "Disponible", ready: true },
  { name: "Caja multimoneda", icon: Wallet, stage: "Disponible", ready: true },
  { name: "Laboratorio", icon: FlaskConical, stage: "Disponible", ready: true },
  { name: "Farmacia", icon: Pill, stage: "Disponible", ready: true },
  { name: "Hospitalización", icon: BedDouble, stage: "Disponible", ready: true },
];

const WEEKDAYS = ["D", "L", "M", "M", "J", "V", "S"];

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const time = now.toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  return (
    <Card className="flex flex-col justify-between">
      <CardTitle>Hora local</CardTitle>
      <div>
        <p className="tabular text-[44px] font-medium leading-none tracking-[-0.04em] sm:text-[52px] lg:text-[44px] xl:text-[52px]">{time}</p>
        <p className="mt-3 text-sm text-ink-2">{formatLongDate(now)}</p>
      </div>
    </Card>
  );
}

function Registrations({ data }: { data: { date: string; count: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.count));
  const total = data.reduce((sum, d) => sum + d.count, 0);
  return (
    <div>
      <div className="flex h-36 items-end gap-1.5 sm:gap-2" role="img" aria-label={`${total} pacientes registrados en los últimos 14 días`}>
        {data.map((d, i) => {
          const [y, m, day] = d.date.split("-").map(Number);
          const weekday = new Date(y ?? 0, (m ?? 1) - 1, day ?? 1).getDay();
          const isToday = i === data.length - 1;
          return (
            <div key={d.date} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-2" title={`${day}/${m}: ${d.count}`}>
              <div
                className={cn("w-full rounded-full transition-all", d.count === 0 ? "bg-field" : isToday ? "bg-invert" : "bg-ink/25")}
                style={{ height: d.count === 0 ? 8 : `${Math.max(12, (d.count / max) * 100)}%` }}
              />
              <span className={cn("text-[11px]", isToday ? "font-semibold text-ink" : "text-ink-3")}>{WEEKDAYS[weekday]}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function Dashboard() {
  const trpc = useTRPC();
  const me = useSession();
  const can = useCan();
  const navigate = useNavigate();
  const summary = useQuery(trpc.dashboard.summary.queryOptions());
  const clinic = useQuery(trpc.clinic.get.queryOptions());
  const status = useQuery(trpc.system.status.queryOptions());

  const firstName = tidyName(me.fullName).split(" ")[0];
  const seePatients = can("patients.view");
  const seeAudit = can("audit.view");
  const data = summary.data;

  return (
    <>
      <PageHeader
        title={`${greeting()}, ${firstName}`}
        subtitle={clinic.data ? `Esto es lo que pasa hoy en ${clinic.data.name}.` : " "}
        actions={
          <>
            {seePatients ? (
              <Button variant="surface" onClick={() => navigate("/pacientes")} icon={<UsersRound className="size-[18px]" />}>
                Ver pacientes
              </Button>
            ) : null}
            {can("patients.edit") ? (
              <Button onClick={() => navigate("/pacientes?nuevo=1")} icon={<Plus className="size-[18px]" />}>
                Nuevo paciente
              </Button>
            ) : null}
          </>
        }
      />

      {summary.isPending ? (
        <div className="grid place-items-center py-24">
          <Spinner className="size-7" />
        </div>
      ) : !data ? (
        <Card>
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No se pudo cargar el resumen" text="Revisa la conexión con el servidor local." />
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Tarjeta principal */}
          <section className="relative flex min-h-[420px] flex-col overflow-hidden rounded-card bg-invert p-6 text-on-invert sm:p-7 lg:col-span-4 lg:row-span-2">
            <LogoMark className="pointer-events-none absolute -bottom-10 -right-12 h-64 opacity-[0.07]" />
            <p className="text-[13px] font-medium opacity-60">Sistema local · sin conexión requerida</p>
            <p className="tabular mt-6 text-[72px] font-semibold leading-none tracking-[-0.05em]">{data.patientsTotal}</p>
            <p className="mt-2 text-[17px] font-medium tracking-[-0.02em]">
              {data.patientsTotal === 1 ? "paciente registrado" : "pacientes registrados"}
            </p>

            <dl className="mt-8 divide-y divide-on-invert/15 border-y border-on-invert/15 text-[15px]">
              {data.appointmentsToday !== null ? (
                <div className="flex items-center justify-between py-3.5">
                  <dt className="opacity-70">Citas de hoy</dt>
                  <dd className="tabular font-semibold">{data.appointmentsToday}</dd>
                </div>
              ) : null}
              <div className="flex items-center justify-between py-3.5">
                <dt className="opacity-70">Nuevos este mes</dt>
                <dd className="tabular font-semibold">{data.patientsThisMonth}</dd>
              </div>
              <div className="flex items-center justify-between py-3.5">
                <dt className="opacity-70">Usuarios activos</dt>
                <dd className="tabular font-semibold">{data.activeUsers}</dd>
              </div>
              {data.eventsToday !== null ? (
                <div className="flex items-center justify-between py-3.5">
                  <dt className="opacity-70">Eventos de auditoría hoy</dt>
                  <dd className="tabular font-semibold">{data.eventsToday}</dd>
                </div>
              ) : null}
            </dl>

            <div className="mt-auto pt-8">
              {can("patients.edit") ? (
                <Button onInvert size="lg" className="w-full" onClick={() => navigate("/pacientes?nuevo=1")} icon={<ArrowRight className="size-[18px]" />}>
                  Registrar paciente
                </Button>
              ) : null}
            </div>
          </section>

          {/* Registros recientes */}
          <Card className="lg:col-span-5">
            <CardTitle
              action={
                seePatients ? (
                  <IconButton label="Ver todos los pacientes" onClick={() => navigate("/pacientes")} className="size-10">
                    <ArrowUpRight className="size-[18px]" />
                  </IconButton>
                ) : undefined
              }
            >
              Pacientes nuevos
            </CardTitle>
            <p className="mb-5 text-[13px] text-ink-2">Registros por día en las últimas dos semanas</p>
            <Registrations data={data.registrations} />
          </Card>

          <div className="lg:col-span-3">
            <Clock />
          </div>

          {/* Últimos pacientes */}
          <Card className="lg:col-span-5">
            <CardTitle>Últimos registrados</CardTitle>
            {data.recentPatients.length === 0 ? (
              <p className="py-6 text-sm text-ink-2">Todavía no hay pacientes. El primero aparecerá aquí.</p>
            ) : (
              <ul className="-mx-2">
                {data.recentPatients.map((p) => (
                  <li key={p.id}>
                    <Link to={`/pacientes/${p.id}`} className="flex items-center gap-3 rounded-2xl p-2 transition hover:bg-field">
                      <Avatar text={personInitials(p)} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{fullName(p)}</span>
                        <span className="block text-xs text-ink-3">Historia N.º {recordNo(p.recordNumber)}</span>
                      </span>
                      <span className="shrink-0 text-xs text-ink-3">{timeAgo(p.createdAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Estado del sistema */}
          <Card className="lg:col-span-3">
            <CardTitle>Sistema</CardTitle>
            <dl className="space-y-3.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Base de datos</dt>
                <dd>
                  <Badge>{status.data?.engine === "postgres" ? "PostgreSQL" : "Embebida"}</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Versión</dt>
                <dd>
                  <Badge>{status.data?.version ?? "…"}</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Respaldos</dt>
                <dd>
                  {!data.backup.enabled ? (
                    <Badge>Sin activar</Badge>
                  ) : data.backup.overdue ? (
                    <Badge solid>Atrasado</Badge>
                  ) : (
                    <Badge>{data.backup.lastAt ? timeAgo(data.backup.lastAt) : "Al día"}</Badge>
                  )}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Licencia</dt>
                <dd>
                  <Badge solid={data.license.readOnly}>{LICENSE_STATE_LABELS[data.license.state]}</Badge>
                </dd>
              </div>
            </dl>
          </Card>

          {/* Agenda de hoy */}
          {data.appointmentsToday !== null ? (
            <Card className="lg:col-span-5">
              <CardTitle
                action={
                  <IconButton label="Abrir la agenda" onClick={() => navigate("/agenda")} className="size-10">
                    <ArrowUpRight className="size-[18px]" />
                  </IconButton>
                }
              >
                Próximas citas de hoy
              </CardTitle>
              {data.upcoming.length === 0 ? (
                <p className="py-6 text-sm text-ink-2">No quedan citas pendientes para hoy.</p>
              ) : (
                <ul className="-mx-2">
                  {data.upcoming.map((a) => (
                    <li key={a.id}>
                      <Link to="/agenda" className="flex items-center gap-3 rounded-2xl p-2 transition hover:bg-field">
                        <span className="tabular w-12 shrink-0 text-[15px] font-semibold">{formatTime(a.startsAt)}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium">
                            {a.firstName} {a.lastName}
                          </span>
                          <span className="block truncate text-xs text-ink-3">{a.doctor}</span>
                        </span>
                        <Badge solid={a.status === "en_espera"}>{APPOINTMENT_STATUS_LABELS[a.status as AppointmentStatus]}</Badge>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          ) : null}

          {/* Módulos */}
          <Card className={data.appointmentsToday !== null ? "lg:col-span-7" : "lg:col-span-12"}>
            <CardTitle>Módulos</CardTitle>
            <ul className={cn("grid gap-2 sm:grid-cols-2", data.appointmentsToday === null && "xl:grid-cols-4")}>
              {MODULES.map(({ name, icon: Icon, stage, ready }) => (
                <li key={name} className="flex items-center gap-3 rounded-2xl bg-field p-3">
                  <span className={cn("grid size-10 shrink-0 place-items-center rounded-full", ready ? "bg-invert text-on-invert" : "bg-surface text-ink-2")}>
                    <Icon className="size-[18px]" strokeWidth={1.9} />
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{name}</span>
                  <Badge solid={ready} className={ready ? undefined : "bg-surface"}>
                    {stage}
                  </Badge>
                </li>
              ))}
            </ul>
          </Card>

          {/* Actividad */}
          {seeAudit ? (
            <Card className="lg:col-span-12">
              <CardTitle
                action={
                  <IconButton label="Ver el registro de auditoría" onClick={() => navigate("/auditoria")} className="size-10">
                    <ArrowUpRight className="size-[18px]" />
                  </IconButton>
                }
              >
                Actividad reciente
              </CardTitle>
              <ul className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                {data.recentActivity.map((entry) => (
                  <li key={entry.id} className="flex items-start gap-3">
                    <span className="mt-[7px] size-2 shrink-0 rounded-full bg-ink" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{AUDIT_ACTION_LABELS[entry.action] ?? entry.action}</span>
                      <span className="block text-xs text-ink-3">
                        {entry.username ?? "Sistema"} · {timeAgo(entry.at)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      )}
    </>
  );
}
