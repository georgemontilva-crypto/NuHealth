import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  COUNTRIES,
  CURRENCIES,
  chargeInput,
  country as countryInfo,
  currency as currencyInfo,
  formatAmount,
  formatMoney,
  fromBase,
  parseMoney,
  rateSchema,
  serviceInput,
  type CurrencyCode,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { quoteOf, type BillingConfig } from "./ChargeDetail";
import PatientPicker, { type PickedPatient } from "./PatientPicker";
import Select from "./Select";
import { Button, Field, IconButton, Input, Modal, Notice, Segmented, Spinner, Switch, Textarea, cn } from "./ui";

type Service = Outputs["billing"]["services"][number];

const CURRENCY_OPTIONS = CURRENCIES.map((c) => ({ value: c.code, label: `${c.name} (${c.symbol})` }));

/* ───────────── Monedas ───────────── */

const COUNTRY_OPTIONS = COUNTRIES.map((c) => ({ value: c.code as string, label: c.name }));

export function CurrencyForm({
  config,
  country: initialCountry,
  onDone,
  onCancel,
}: {
  config: BillingConfig | null;
  /** País actual de la clínica. */
  country: string;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const trpc = useTRPC();
  const suggested = countryInfo(initialCountry).currencies;
  const [country, setCountry] = useState(countryInfo(initialCountry).code);
  // La primera vez se proponen las monedas habituales del país; después manda lo guardado.
  const [base, setBase] = useState<CurrencyCode | "">(config?.base ?? suggested[0] ?? "");
  const [accepted, setAccepted] = useState<CurrencyCode[]>(config?.accepted ?? [...suggested]);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(
    trpc.billing.configure.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onDone();
      },
    }),
  );

  const toggle = (code: CurrencyCode) => setAccepted((list) => (list.includes(code) ? list.filter((c) => c !== code) : [...list, code]));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!base) return setError("Elige la moneda principal.");
    setError(null);
    save.mutate({ base, accepted: [base, ...accepted], country });
  };

  const pickCountry = (code: string) => {
    setCountry(code);
    // Sin cobros todavía, cambiar de país propone sus monedas.
    if (!config) {
      const next = countryInfo(code).currencies;
      setBase(next[0] ?? "");
      setAccepted([...next]);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <Field label="País de la clínica" hint="Según el país y la moneda, la caja ofrece los métodos de pago que existen allí.">
        <Select label="País de la clínica" value={country} onChange={pickCountry} options={COUNTRY_OPTIONS} />
      </Field>
      <Field
        label="Moneda principal"
        hint={
          config?.baseLocked
            ? "Ya hay cobros en esta moneda, así que no se puede cambiar."
            : "En ella pones los precios y se llevan las cuentas. Después del primer cobro ya no se puede cambiar."
        }
      >
        <Select label="Moneda principal" value={base} onChange={setBase} options={CURRENCY_OPTIONS} placeholder="Elegir moneda" disabled={config?.baseLocked} />
      </Field>
      <div>
        <p className="mb-2 text-[13px] font-medium text-ink-2">Otras monedas que aceptas</p>
        <div className="flex flex-wrap gap-2">
          {CURRENCIES.filter((c) => c.code !== base).map((c) => {
            const on = accepted.includes(c.code);
            return (
              <button
                key={c.code}
                type="button"
                aria-pressed={on}
                onClick={() => toggle(c.code)}
                className={cn(
                  "inline-flex h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition",
                  on ? "bg-invert text-on-invert" : "bg-field text-ink-2 hover:text-ink",
                )}
              >
                {on ? <Check className="size-3.5" aria-hidden /> : null}
                {c.name}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[13px] text-ink-3">Para cobrar en cada una hay que registrar su tasa de cambio.</p>
      </div>
      {error ? <Notice>{error}</Notice> : null}
      {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel ? (
          <Button variant="secondary" onClick={onCancel}>
            Cancelar
          </Button>
        ) : null}
        <Button type="submit" loading={save.isPending}>
          Guardar monedas
        </Button>
      </div>
    </form>
  );
}

/* ───────────── Servicios y precios ───────────── */

function ServicesForm({ config }: { config: BillingConfig }) {
  const trpc = useTRPC();
  const list = useQuery(trpc.billing.services.queryOptions());
  const [editing, setEditing] = useState<Service | null>(null);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(
    trpc.billing.saveService.mutationOptions({
      onSuccess: async () => {
        setEditing(null);
        setName("");
        setPrice("");
        await queryClient.invalidateQueries();
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const priceMinor = parseMoney(price, config.base);
    if (priceMinor === null) return setError("Escribe el precio.");
    const parsed = serviceInput.safeParse({ id: editing?.id, name, priceMinor, active: editing?.active ?? true });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    save.mutate(parsed.data);
  };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} noValidate className="space-y-3 rounded-2xl bg-field/60 p-3 sm:p-4">
        <p className="text-[15px] font-semibold">{editing ? "Editar servicio" : "Nuevo servicio"}</p>
        <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
          <Field label="Nombre">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="off" placeholder="Consulta general" className="bg-surface" />
          </Field>
          <Field label={`Precio en ${currencyInfo(config.base).symbol}`}>
            <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" autoComplete="off" className="tabular bg-surface" />
          </Field>
        </div>
        {error ? <Notice>{error}</Notice> : null}
        {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
        <div className="flex gap-2">
          <Button type="submit" size="sm" loading={save.isPending}>
            {editing ? "Guardar cambios" : "Agregar"}
          </Button>
          {editing ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setEditing(null);
                setName("");
                setPrice("");
              }}
            >
              Cancelar
            </Button>
          ) : null}
        </div>
      </form>

      {list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : !list.data || list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Todavía no hay servicios. También se puede cobrar escribiendo el concepto a mano.</p>
      ) : (
        <ul className="divide-y divide-line">
          {list.data.map((s) => (
            <li key={s.id} className="flex items-center gap-3 py-2.5">
              <button
                type="button"
                className="min-w-0 flex-1 text-left"
                title="Editar"
                onClick={() => {
                  setEditing(s);
                  setName(s.name);
                  setPrice(formatAmount(s.priceMinor, config.base));
                }}
              >
                <span className={cn("block truncate text-[15px] font-medium", !s.active && "text-ink-3 line-through")}>{s.name}</span>
                <span className="tabular block text-[13px] text-ink-3">{formatMoney(s.priceMinor, config.base)}</span>
              </button>
              <Switch
                checked={s.active}
                onChange={(active) => save.mutate({ id: s.id, name: s.name, priceMinor: s.priceMinor, active })}
                label={s.active ? `Desactivar ${s.name}` : `Activar ${s.name}`}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function BillingSettings({ config, onClose }: { config: BillingConfig; onClose: () => void }) {
  const [tab, setTab] = useState<"servicios" | "monedas">("servicios");
  return (
    <Modal title="Configurar caja" onClose={onClose}>
      <div className="space-y-5">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { value: "servicios", label: "Servicios y precios" },
            { value: "monedas", label: "País y monedas" },
          ]}
        />
        {tab === "servicios" ? <ServicesForm config={config} /> : <CurrencyForm config={config} country={config.country} onDone={onClose} onCancel={onClose} />}
      </div>
    </Modal>
  );
}

/* ───────────── Tasa de cambio ───────────── */

export function RateModal({ config, code, onClose }: { config: BillingConfig; code: CurrencyCode; onClose: () => void }) {
  const trpc = useTRPC();
  const current = quoteOf(config, code);
  const [perBase, setPerBase] = useState(current?.perBase ?? true);
  const [rate, setRate] = useState(current ? current.rate.replace(".", ",") : "");
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(
    trpc.billing.setRate.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const b = currencyInfo(config.base);
  const c = currencyInfo(code);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = rateSchema.safeParse(rate);
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Tasa inválida");
    setError(null);
    save.mutate({ currency: code, rate: parsed.data, perBase });
  };

  return (
    <Modal title={`Tasa de ${c.name}`} subtitle="Vale para los pagos que se registren desde ahora. Los anteriores conservan la suya." onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Segmented
          value={perBase ? "a" : "b"}
          onChange={(v) => {
            setPerBase(v === "a");
            setRate("");
          }}
          options={[
            { value: "a", label: `1 ${b.symbol} = ? ${c.symbol}` },
            { value: "b", label: `1 ${c.symbol} = ? ${b.symbol}` },
          ]}
        />
        <Field label={perBase ? `Cuántos ${c.symbol} vale 1 ${b.symbol}` : `Cuántos ${b.symbol} vale 1 ${c.symbol}`} error={error ?? undefined}>
          <Input value={rate} onChange={(e) => setRate(e.target.value)} inputMode="decimal" autoComplete="off" autoFocus className="tabular" />
        </Field>
        {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={save.isPending}>
            Guardar tasa
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Nuevo cobro ───────────── */

interface Line {
  serviceId: string | null;
  description: string;
  quantity: string;
  price: string;
}

export function NewCharge({ config, onClose, onCreated }: { config: BillingConfig; onClose: () => void; onCreated: (id: string) => void }) {
  const trpc = useTRPC();
  const services = useQuery(trpc.billing.services.queryOptions());
  const [patient, setPatient] = useState<PickedPatient | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(
    trpc.billing.create.mutationOptions({
      onSuccess: async ({ id }) => {
        await queryClient.invalidateQueries();
        onCreated(id);
      },
    }),
  );
  const base = config.base;
  const active = (services.data ?? []).filter((s) => s.active);
  const serviceOptions = [...active.map((s) => ({ value: s.id, label: `${s.name} · ${formatMoney(s.priceMinor, base)}` })), { value: "otro", label: "Otro concepto…" }];

  const addLine = (value: string) => {
    const service = active.find((s) => s.id === value);
    setLines((list) => [
      ...list,
      service
        ? { serviceId: service.id, description: service.name, quantity: "1", price: formatAmount(service.priceMinor, base) }
        : { serviceId: null, description: "", quantity: "1", price: "" },
    ]);
  };
  const setLine = (i: number, patch: Partial<Line>) => setLines((list) => list.map((line, j) => (j === i ? { ...line, ...patch } : line)));

  const total = lines.reduce((sum, line) => sum + (parseMoney(line.price, base) ?? 0) * (Number(line.quantity) || 0), 0);
  const others = config.accepted.filter((code) => code !== base && quoteOf(config, code));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const items = [];
    for (const [i, line] of lines.entries()) {
      const unitPriceMinor = parseMoney(line.price, base);
      if (unitPriceMinor === null) return setError(`Escribe el precio del concepto ${i + 1}.`);
      items.push({ serviceId: line.serviceId, description: line.description, quantity: Number(line.quantity) || 0, unitPriceMinor });
    }
    const parsed = chargeInput.safeParse({ patientId: patient?.id ?? "", items, notes });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    if (total <= 0) return setError("El total debe ser mayor que cero.");
    setError(null);
    create.mutate(parsed.data);
  };

  return (
    <Modal title="Nuevo cobro" onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Paciente">
          <PatientPicker value={patient} onChange={setPatient} />
        </Field>

        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Conceptos</p>
          <ul className="space-y-2">
            {lines.map((line, i) => (
              <li key={i} className="rounded-2xl bg-field/60 p-2.5">
                <div className="flex items-center gap-2">
                  <Input
                    aria-label={`Concepto ${i + 1}`}
                    placeholder="Concepto"
                    value={line.description}
                    onChange={(e) => setLine(i, { description: e.target.value, serviceId: null })}
                    maxLength={160}
                    className="bg-surface"
                  />
                  <IconButton label={`Quitar concepto ${i + 1}`} surface onClick={() => setLines((list) => list.filter((_, j) => j !== i))}>
                    <Trash2 className="size-[18px]" />
                  </IconButton>
                </div>
                <div className="mt-2 grid grid-cols-[5rem_1fr] gap-2">
                  <Input
                    aria-label={`Cantidad del concepto ${i + 1}`}
                    value={line.quantity}
                    onChange={(e) => setLine(i, { quantity: e.target.value.replace(/\D/g, "").slice(0, 3) })}
                    inputMode="numeric"
                    className="tabular bg-surface text-center"
                  />
                  <span className="relative block">
                    <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[13px] text-ink-3">{currencyInfo(base).symbol}</span>
                    <Input
                      aria-label={`Precio del concepto ${i + 1}`}
                      placeholder="Precio"
                      value={line.price}
                      onChange={(e) => setLine(i, { price: e.target.value })}
                      inputMode="decimal"
                      className="tabular bg-surface pl-14 text-right"
                    />
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <div className={lines.length ? "mt-2" : undefined}>
            {active.length > 0 ? (
              <Select label="Agregar concepto" value="" onChange={addLine} options={serviceOptions} placeholder="Agregar servicio o concepto" />
            ) : (
              <Button variant="secondary" size="sm" onClick={() => addLine("otro")} icon={<Plus className="size-4" />}>
                Agregar concepto
              </Button>
            )}
          </div>
        </div>

        <Field label="Nota">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Opcional" />
        </Field>

        <div className="rounded-2xl bg-invert px-4 py-3 text-on-invert">
          <div className="flex items-baseline justify-between">
            <span className="text-[15px]">Total</span>
            <span className="tabular text-[22px] font-semibold">{formatMoney(total, base)}</span>
          </div>
          {total > 0 && others.length ? (
            <p className="tabular mt-1 text-right text-[13px] opacity-70">
              {others.map((code) => formatMoney(fromBase(total, code, base, quoteOf(config, code)), code)).join(" · ")}
            </p>
          ) : null}
        </div>

        {error ? <Notice>{error}</Notice> : null}
        {create.isError ? <Notice>{errorMessage(create.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={create.isPending}>
            Crear cobro
          </Button>
        </div>
      </form>
    </Modal>
  );
}
