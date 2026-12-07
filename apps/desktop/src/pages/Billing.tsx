import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Plus, RefreshCw, Settings2, Wallet } from "lucide-react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import {
  CHARGE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  currency as currencyInfo,
  describeQuote,
  formatMoney,
  type CurrencyCode,
  type PaymentMethod,
} from "@nuhealth/shared";
import { BillingSettings, CurrencyForm, NewCharge, RateModal } from "../components/BillingModals";
import CashShift from "../components/CashShift";
import ChargeDetail, { receiptNo, type BillingConfig } from "../components/ChargeDetail";
import DatePicker, { todayIso } from "../components/DatePicker";
import { Badge, Button, Card, CardTitle, EmptyState, Notice, PageHeader, Segmented, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatLongDate, formatTime, timeAgo } from "../lib/format";
import { useCan } from "../lib/session";

function dayRange(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  const from = new Date(y!, m! - 1, d!);
  const to = new Date(y!, m! - 1, d! + 1);
  return { from, to };
}

/* ───────────── Tasas ───────────── */

function Rates({ config, onEdit }: { config: BillingConfig; onEdit: (code: CurrencyCode) => void }) {
  const can = useCan();
  if (config.rates.length === 0) return null;
  const startOfToday = dayRange(todayIso()).from;
  return (
    <Card>
      <CardTitle>Tasas de cambio</CardTitle>
      <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {config.rates.map(({ currency: code, quote }) => {
          const stale = quote !== null && quote.createdAt < startOfToday;
          return (
            <li key={code} className="flex items-center gap-3 rounded-2xl bg-field/60 p-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-ink-3">{currencyInfo(code).name}</span>
                <span className="tabular block truncate text-[15px] font-semibold">{quote ? describeQuote(code, config.base, quote) : "Sin tasa"}</span>
                <span className="block truncate text-[13px] text-ink-3">
                  {quote ? `Actualizada ${timeAgo(quote.createdAt)}` : "No se puede cobrar en esta moneda todavía"}
                </span>
              </span>
              {stale ? <Badge solid>No es de hoy</Badge> : null}
              {can("billing.charge") ? (
                <Button size="sm" variant="secondary" onClick={() => onEdit(code)} icon={<RefreshCw className="size-3.5" />} className="bg-surface">
                  {quote ? "Cambiar" : "Poner"}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/* ───────────── Caja ───────────── */

function Cashier({ config }: { config: BillingConfig }) {
  const trpc = useTRPC();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [day, setDay] = useState(todayIso());
  const [tab, setTab] = useState<"dia" | "pendientes">("dia");
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const [rateFor, setRateFor] = useState<CurrencyCode | null>(null);
  const openId = params.get("cobro");
  const open = (id: string | null) =>
    setParams(
      (p) => {
        if (id) p.set("cobro", id);
        else p.delete("cobro");
        return p;
      },
      { replace: true },
    );

  const range = useMemo(() => dayRange(day), [day]);
  const summary = useQuery(trpc.billing.summary.queryOptions(range, { placeholderData: keepPreviousData }));
  const list = useQuery(trpc.billing.charges.queryOptions(tab === "dia" ? range : { pending: true }, { placeholderData: keepPreviousData }));
  const base = config.base;
  const isToday = day === todayIso();

  // Lo cobrado, agrupado por moneda.
  const byCurrency = useMemo(() => {
    const groups = new Map<string, { total: number; methods: { method: PaymentMethod; amountMinor: number }[] }>();
    for (const line of summary.data?.lines ?? []) {
      const group = groups.get(line.currency) ?? { total: 0, methods: [] };
      group.total += line.amountMinor;
      group.methods.push({ method: line.method, amountMinor: line.amountMinor });
      groups.set(line.currency, group);
    }
    return [...groups.entries()];
  }, [summary.data]);

  return (
    <>
      <PageHeader
        title="Caja"
        subtitle={`${formatLongDate(range.from)}${isToday ? " · hoy" : ""}`}
        actions={
          <>
            {can("billing.manage") ? (
              <Button variant="surface" onClick={() => setSettings(true)} icon={<Settings2 className="size-[18px]" />}>
                Configurar
              </Button>
            ) : null}
            {can("billing.charge") ? (
              <Button onClick={() => setCreating(true)} icon={<Plus className="size-[18px]" />}>
                Nuevo cobro
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4">
        <CashShift config={config} />
        <Rates config={config} onEdit={setRateFor} />

        <div className="grid gap-4 lg:grid-cols-12">
          <section className="rounded-card bg-invert p-6 text-on-invert sm:p-8 lg:col-span-5">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[13px] font-medium opacity-60">Cobrado {isToday ? "hoy" : "ese día"}</p>
              <div className="w-40 shrink-0 [&_input]:!h-10 [&_input]:bg-on-invert/10 [&_input]:text-on-invert [&_button]:text-on-invert/70">
                <DatePicker label="Día del cierre" value={day} onChange={(iso) => iso && setDay(iso)} max={todayIso()} required />
              </div>
            </div>
            <p className="tabular mt-5 text-[40px] font-semibold leading-none tracking-[-0.04em] sm:text-[48px]">
              {formatMoney(summary.data?.collectedBaseMinor ?? 0, base)}
            </p>
            <p className="mt-2 text-[13px] opacity-60">Equivalente en {currencyInfo(base).name.toLowerCase()}, a la tasa de cada pago</p>
            <dl className="mt-6 divide-y divide-on-invert/15 border-y border-on-invert/15 text-[15px]">
              <div className="flex items-center justify-between py-3">
                <dt className="opacity-70">Cobros creados</dt>
                <dd className="tabular font-semibold">{summary.data?.charges ?? 0}</dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="opacity-70">Importe de esos cobros</dt>
                <dd className="tabular font-semibold">{formatMoney(summary.data?.billedMinor ?? 0, base)}</dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="opacity-70">Por cobrar (todas las fechas)</dt>
                <dd className="tabular font-semibold">{formatMoney(summary.data?.pendingMinor ?? 0, base)}</dd>
              </div>
              {summary.data?.voided ? (
                <div className="flex items-center justify-between py-3">
                  <dt className="opacity-70">Anulados</dt>
                  <dd className="tabular font-semibold">{summary.data.voided}</dd>
                </div>
              ) : null}
            </dl>
          </section>

          <Card className="lg:col-span-7">
            <CardTitle>Cierre por moneda</CardTitle>
            {summary.isError ? (
              <Notice>{errorMessage(summary.error)}</Notice>
            ) : byCurrency.length === 0 ? (
              <p className="py-4 text-[15px] text-ink-3">Sin pagos registrados este día.</p>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {byCurrency.map(([code, group]) => (
                  <li key={code} className="rounded-2xl bg-field/60 p-4">
                    <p className="text-[13px] text-ink-3">{currencyInfo(code).name}</p>
                    <p className="tabular mt-0.5 text-[22px] font-semibold tracking-[-0.02em]">{formatMoney(group.total, code)}</p>
                    <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-sm">
                      {group.methods.map(({ method, amountMinor }) => (
                        <li key={method} className="flex items-baseline justify-between gap-3">
                          <span className="text-ink-2">{PAYMENT_METHOD_LABELS[method]}</span>
                          <span className="tabular font-medium">{formatMoney(amountMinor, code)}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-4 text-[13px] text-ink-3">Es lo que debe haber entrado por cada vía, ya descontados los vueltos.</p>
          </Card>
        </div>

        <Card>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-[17px] font-semibold tracking-[-0.02em]">Cobros</h2>
            <Segmented
              value={tab}
              onChange={setTab}
              options={[
                { value: "dia", label: isToday ? "De hoy" : "De ese día" },
                { value: "pendientes", label: `Pendientes${summary.data?.pendingCharges ? ` (${summary.data.pendingCharges})` : ""}` },
              ]}
            />
          </div>
          {list.isPending ? (
            <div className="grid place-items-center py-10">
              <Spinner />
            </div>
          ) : list.isError ? (
            <Notice>{errorMessage(list.error)}</Notice>
          ) : list.data.length === 0 ? (
            <EmptyState
              icon={<Wallet className="size-6" />}
              title={tab === "dia" ? "Sin cobros este día" : "Nada pendiente por cobrar"}
              text={tab === "dia" && can("billing.charge") ? "Crea el primero con «Nuevo cobro»." : undefined}
            />
          ) : (
            <ul className="-mx-2">
              {list.data.map((c) => {
                const balance = c.totalMinor - c.paidMinor;
                const partial = c.status === "pendiente" && c.paidMinor > 0;
                return (
                  <li key={c.id} className="border-b border-line last:border-0">
                    <button type="button" onClick={() => open(c.id)} className="flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                      <span className="min-w-0 flex-1">
                        <span className={c.status === "anulado" ? "block truncate text-[15px] font-medium text-ink-3 line-through" : "block truncate text-[15px] font-medium"}>
                          {c.patientLastName}, {c.patientFirstName}
                        </span>
                        <span className="tabular block truncate text-[13px] text-ink-3">
                          N.º {receiptNo(c.number)} · {tab === "dia" ? formatTime(c.createdAt) : formatLongDate(c.createdAt)}
                          {partial ? ` · debe ${formatMoney(balance, c.currency)}` : ""}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="tabular block text-[15px] font-semibold">{formatMoney(c.totalMinor, c.currency)}</span>
                        <Badge solid={c.status === "pagado"}>{partial ? "Abono parcial" : CHARGE_STATUS_LABELS[c.status]}</Badge>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {creating ? (
        <NewCharge
          config={config}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setTab("dia");
            setDay(todayIso());
            open(id);
          }}
        />
      ) : null}
      {settings ? <BillingSettings config={config} onClose={() => setSettings(false)} /> : null}
      {rateFor ? <RateModal config={config} code={rateFor} onClose={() => setRateFor(null)} /> : null}
      {openId && !creating ? <ChargeDetail id={openId} config={config} onClose={() => open(null)} /> : null}
    </>
  );
}

/* ───────────── Página ───────────── */

export default function Billing() {
  const trpc = useTRPC();
  const can = useCan();
  const config = useQuery(trpc.billing.config.queryOptions());

  if (config.isPending) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (config.isError) return <Notice>{errorMessage(config.error)}</Notice>;

  if (!config.data.configured) {
    return (
      <>
        <PageHeader title="Caja" subtitle="Antes del primer cobro, elige el país y con qué monedas trabaja la clínica." />
        <Card className="max-w-2xl">
          {can("billing.manage") ? (
            <CurrencyForm config={null} country={config.data.country} onDone={() => {}} />
          ) : (
            <EmptyState icon={<Wallet className="size-6" />} title="La caja no está configurada" text="Un administrador debe elegir las monedas de la clínica." />
          )}
        </Card>
      </>
    );
  }

  return <Cashier config={config.data} />;
}
