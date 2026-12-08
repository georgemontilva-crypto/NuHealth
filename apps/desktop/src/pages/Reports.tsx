import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { ChartNoAxesColumn, Download } from "lucide-react";
import { useState } from "react";
import { APPOINTMENT_STATUS_LABELS, formatAmount, formatMoney, type AppointmentStatus } from "@nuhealth/shared";
import DatePicker, { todayIso } from "../components/DatePicker";
import { Button, Card, CardTitle, EmptyState, Field, Notice, PageHeader, Segmented, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDay } from "../lib/format";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const day = (text: string) => {
  const [y, m, d] = text.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
};

type Preset = "mes" | "anterior" | "anio" | "otro";

function presetRange(preset: Preset): { from: string; to: string } {
  const now = new Date();
  if (preset === "anterior") return { from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: iso(new Date(now.getFullYear(), now.getMonth(), 0)) };
  if (preset === "anio") return { from: iso(new Date(now.getFullYear(), 0, 1)), to: todayIso() };
  return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: todayIso() };
}

/**
 * Descarga una tabla como archivo que Excel abre directo: separado por punto y coma (lo que espera
 * Excel en español) y con la marca que le dice que el texto trae acentos.
 */
function downloadTable(name: string, header: string[], rows: (string | number)[][]) {
  const cell = (value: string | number) => {
    const text = String(value);
    // Un texto que empieza por = + - @ podría ejecutarse como fórmula al abrirlo: se neutraliza.
    const safe = /^[=+\-@]/.test(text) && typeof value === "string" ? `'${text}` : text;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const csv = [header, ...rows].map((row) => row.map(cell).join(";")).join("\r\n");
  const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-2xl bg-field/60 p-4">
      <p className="text-[13px] font-medium text-ink-2">{label}</p>
      <p className="tabular mt-1 text-[28px] font-semibold leading-none tracking-[-0.03em]">{value}</p>
      {hint ? <p className="mt-1.5 text-[13px] text-ink-3">{hint}</p> : null}
    </div>
  );
}

function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="secondary" size="sm" onClick={onClick} icon={<Download className="size-4" />}>
      Excel
    </Button>
  );
}

/** Fila con barra proporcional: se lee de un vistazo cuál pesa más. */
function BarRow({ label, sub, value, share }: { label: string; sub?: string; value: string; share: number }) {
  return (
    <li className="border-b border-line py-2.5 last:border-0">
      <div className="flex items-baseline gap-3">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium">{label}</span>
          {sub ? <span className="tabular block truncate text-[13px] text-ink-3">{sub}</span> : null}
        </span>
        <span className="tabular shrink-0 text-[15px] font-semibold">{value}</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-field">
        <div className="h-full rounded-full bg-invert" style={{ width: `${Math.max(2, Math.round(share * 100))}%` }} />
      </div>
    </li>
  );
}

export default function Reports() {
  const trpc = useTRPC();
  const [preset, setPreset] = useState<Preset>("mes");
  const [custom, setCustom] = useState(presetRange("mes"));
  const { from, to } = preset === "otro" ? custom : presetRange(preset);
  const valid = from <= to;
  // El día final se incluye completo.
  const input = { from: day(from), to: new Date(day(to).getTime() + 86_400_000) };
  const report = useQuery(trpc.reports.summary.queryOptions(input, { enabled: valid, placeholderData: keepPreviousData }));
  const data = report.data;
  const period = `${from}_a_${to}`;
  const topDiagnosis = data?.morbidity[0]?.total ?? 1;
  const topService = data?.income?.byService[0]?.totalMinor ?? 1;

  return (
    <>
      <PageHeader title="Reportes" subtitle={valid ? `Del ${formatDay(from)} al ${formatDay(to)}` : "Elige un periodo"} />

      <Card className="mb-4">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end">
          <Segmented<Preset>
            value={preset}
            onChange={setPreset}
            options={[
              { value: "mes", label: "Este mes" },
              { value: "anterior", label: "Mes pasado" },
              { value: "anio", label: "Este año" },
              { value: "otro", label: "Otro" },
            ]}
          />
          {preset === "otro" ? (
            <div className="grid flex-1 grid-cols-2 gap-3 sm:max-w-md">
              <Field label="Desde">
                <DatePicker label="Desde" value={custom.from} onChange={(value) => setCustom((c) => ({ ...c, from: value }))} max={todayIso()} />
              </Field>
              <Field label="Hasta">
                <DatePicker label="Hasta" value={custom.to} onChange={(value) => setCustom((c) => ({ ...c, to: value }))} max={todayIso()} />
              </Field>
            </div>
          ) : null}
        </div>
        {!valid ? (
          <div className="mt-4">
            <Notice>La fecha inicial no puede ser posterior a la final.</Notice>
          </div>
        ) : null}
      </Card>

      {!valid ? null : report.isPending ? (
        <div className="grid place-items-center py-24">
          <Spinner className="size-7" />
        </div>
      ) : report.isError || !data ? (
        <Card>
          <EmptyState icon={<ChartNoAxesColumn className="size-6" />} title="No se pudo armar el reporte" text={report.isError ? errorMessage(report.error) : undefined} />
        </Card>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-12" style={{ opacity: report.isPlaceholderData ? 0.6 : 1 }}>
          <Card className="lg:col-span-12">
            <CardTitle>Atención</CardTitle>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              <Stat label="Consultas firmadas" value={data.care.consultations} />
              <Stat label="Citas" value={data.care.appointments} hint={data.care.appointmentsByStatus.atendida ? `${data.care.appointmentsByStatus.atendida} atendidas` : undefined} />
              <Stat label="Pacientes nuevos" value={data.care.newPatients} />
              <Stat label="Órdenes de laboratorio" value={data.care.labOrders} />
              <Stat label="Despachos de farmacia" value={data.care.dispensations} />
              <Stat label="Ingresos hospitalarios" value={data.inpatient.admissions} hint={data.inpatient.averageStayDays ? `estancia media ${String(data.inpatient.averageStayDays).replace(".", ",")} días` : undefined} />
            </div>
          </Card>

          <Card className="lg:col-span-7">
            <CardTitle
              action={
                data.morbidity.length ? (
                  <ExportButton
                    onClick={() =>
                      downloadTable(`morbilidad_${period}`, ["Código CIE-10", "Diagnóstico", "Total", "Femenino", "Masculino"], data.morbidity.map((m) => [m.code, m.text, m.total, m.female, m.male]))
                    }
                  />
                ) : undefined
              }
            >
              Morbilidad
            </CardTitle>
            {data.morbidity.length === 0 ? (
              <p className="text-[15px] text-ink-3">Sin consultas firmadas en el periodo.</p>
            ) : (
              <ul>
                {data.morbidity.slice(0, 15).map((m) => (
                  <BarRow key={`${m.code}|${m.text}`} label={m.text} sub={[m.code || "Sin código", `F ${m.female} · M ${m.male}`].join(" · ")} value={String(m.total)} share={m.total / topDiagnosis} />
                ))}
              </ul>
            )}
            {data.morbidity.length > 15 ? <p className="mt-2 text-[13px] text-ink-3">Se muestran los 15 más frecuentes de {data.morbidity.length}. El archivo de Excel los trae todos.</p> : null}
          </Card>

          <div className="grid gap-4 lg:col-span-5">
            <Card>
              <CardTitle
                action={
                  data.income?.byService.length ? (
                    <ExportButton
                      onClick={() =>
                        downloadTable(
                          `ingresos_${period}`,
                          ["Servicio", "Cantidad", `Total (${data.income?.currency})`],
                          (data.income?.byService ?? []).map((s) => [s.service, s.quantity, formatAmount(s.totalMinor, data.income?.currency ?? "USD")]),
                        )
                      }
                    />
                  ) : undefined
                }
              >
                Ingresos
              </CardTitle>
              {!data.income ? (
                <p className="text-[15px] text-ink-3">La caja no está configurada.</p>
              ) : (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Stat label="Facturado" value={formatMoney(data.income.billedMinor, data.income.currency)} hint={`${data.income.charges} ${data.income.charges === 1 ? "cobro" : "cobros"}`} />
                    <Stat label="Cobrado" value={formatMoney(data.income.collectedMinor, data.income.currency)} hint={`por cobrar ${formatMoney(data.income.billedMinor - data.income.collectedMinor, data.income.currency)}`} />
                  </div>
                  {data.income.byService.length ? (
                    <ul className="mt-3">
                      {data.income.byService.slice(0, 10).map((s) => (
                        <BarRow key={s.service} label={s.service} sub={`${s.quantity} ${s.quantity === 1 ? "vez" : "veces"}`} value={formatMoney(s.totalMinor, data.income?.currency ?? "USD")} share={s.totalMinor / topService} />
                      ))}
                    </ul>
                  ) : null}
                </>
              )}
            </Card>

            <Card>
              <CardTitle
                action={
                  data.care.byDoctor.length ? <ExportButton onClick={() => downloadTable(`consultas_por_profesional_${period}`, ["Profesional", "Consultas firmadas"], data.care.byDoctor.map((d) => [d.doctor, d.n]))} /> : undefined
                }
              >
                Consultas por profesional
              </CardTitle>
              {data.care.byDoctor.length === 0 ? (
                <p className="text-[15px] text-ink-3">Sin consultas firmadas en el periodo.</p>
              ) : (
                <ul>
                  {data.care.byDoctor.map((d) => (
                    <BarRow key={d.doctor} label={d.doctor} value={String(d.n)} share={d.n / (data.care.byDoctor[0]?.n ?? 1)} />
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardTitle>Citas y hospitalización</CardTitle>
              <dl className="space-y-3 text-sm">
                {(Object.keys(data.care.appointmentsByStatus) as AppointmentStatus[]).map((status) => (
                  <div key={status} className="flex items-center justify-between gap-3">
                    <dt className="text-ink-2">Citas: {APPOINTMENT_STATUS_LABELS[status].toLowerCase()}</dt>
                    <dd className="tabular font-semibold">{data.care.appointmentsByStatus[status]}</dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-ink-2">Egresos en el periodo</dt>
                  <dd className="tabular font-semibold">{data.inpatient.discharges}</dd>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-ink-2">Camas ocupadas ahora</dt>
                  <dd className="tabular font-semibold">
                    {data.inpatient.occupiedNow} de {data.inpatient.beds}
                  </dd>
                </div>
              </dl>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
