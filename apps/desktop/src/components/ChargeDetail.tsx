import { useMutation, useQuery } from "@tanstack/react-query";
import { Ban, Printer, Share2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import {
  CHARGE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  country as countryInfo,
  currency as currencyInfo,
  describeQuote,
  formatAmount,
  formatMoney,
  fromBase,
  parseMoney,
  paymentMethodsFor,
  settle,
  voidChargeInput,
  type CurrencyCode,
  type PaymentKind,
  type PaymentMethod,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDateTime, formatDoc, fullName, recordNo } from "../lib/format";
import { usePrintOrShare } from "../lib/print";
import { useCan } from "../lib/session";
import Select from "./Select";
import { Badge, Button, Field, Input, Modal, Notice, Spinner, Textarea } from "./ui";

export type BillingConfig = Extract<Outputs["billing"]["config"], { configured: true }>;
type Charge = Outputs["billing"]["get"];
type Clinic = Outputs["clinic"]["get"];

export const receiptNo = (n: number) => String(n).padStart(6, "0");
export const quoteOf = (config: BillingConfig, code: string) => config.rates.find((r) => r.currency === code)?.quote ?? null;

/* ───────────── Registrar pago o vuelto ───────────── */

function PayForm({ charge, config, kind }: { charge: Charge; config: BillingConfig; kind: PaymentKind }) {
  const trpc = useTRPC();
  const base = charge.currency;
  const balance = charge.totalMinor - charge.paidMinor;
  const target = kind === "pago" ? balance : -balance;
  const usable = (code: string) => code === base || quoteOf(config, code) !== null;
  const suggestion = (code: string) => (usable(code) ? formatAmount(fromBase(target, code, base, quoteOf(config, code)), code) : "");

  const [currency, setCurrency] = useState<CurrencyCode>(base as CurrencyCode);
  const [amount, setAmount] = useState(() => suggestion(base));
  const [method, setMethod] = useState<PaymentMethod>("efectivo");
  const [reference, setReference] = useState("");
  const [error, setError] = useState<string | null>(null);

  const pay = useMutation(trpc.billing.pay.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  // Los métodos dependen del país de la clínica y de la moneda del pago (Zelle solo en dólares, pago móvil solo en bolívares…).
  const methods = paymentMethodsFor(config.country, currency);
  const methodOptions = methods.map((m) => ({ value: m, label: PAYMENT_METHOD_LABELS[m] }));

  const quote = quoteOf(config, currency);
  const ready = usable(currency);
  const parsed = parseMoney(amount, currency);
  const baseValue = ready && parsed ? settle(parsed, currency, base, quote, target) : null;

  let outcome: string | null = null;
  if (baseValue !== null) {
    const rest = target - baseValue;
    if (kind === "pago") {
      outcome = rest > 0 ? `Queda pendiente ${formatMoney(rest, base)}` : rest < 0 ? `Sobra ${formatMoney(-rest, base)} de vuelto` : "Con esto queda pagado";
    } else {
      outcome = rest > 0 ? `Faltaría entregar ${formatMoney(rest, base)}` : rest < 0 ? "Es más de lo que sobra" : "Con esto el vuelto queda entregado";
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return setError(`Falta la tasa de ${currencyInfo(currency).name}. Actualízala en la pantalla de Caja.`);
    if (!parsed) return setError("Escribe el importe.");
    setError(null);
    pay.mutate({ chargeId: charge.id, kind, currency, amountMinor: parsed, method, reference });
  };

  const options = config.accepted.map((code) => ({
    value: code,
    label: `${currencyInfo(code).name}${usable(code) ? "" : " · sin tasa"}`,
  }));

  return (
    <form onSubmit={submit} noValidate className="space-y-3 rounded-2xl bg-field/60 p-3 sm:p-4">
      <p className="text-[15px] font-semibold">{kind === "pago" ? "Registrar pago" : `Entregar vuelto: sobran ${formatMoney(target, base)}`}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Moneda">
          <Select
            label={kind === "pago" ? "Moneda del pago" : "Moneda del vuelto"}
            value={currency}
            onChange={(code) => {
              setCurrency(code);
              setAmount(suggestion(code));
              if (!paymentMethodsFor(config.country, code).includes(method)) setMethod("efectivo");
              setError(null);
            }}
            options={options}
            className="bg-surface"
          />
        </Field>
        <Field label={`Importe en ${currencyInfo(currency).symbol}`}>
          <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" className="tabular bg-surface" />
        </Field>
        <Field label="Método">
          <Select label="Método" value={method} onChange={setMethod} options={methodOptions} className="bg-surface" />
        </Field>
        <Field label="Referencia">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} autoComplete="off" placeholder="Opcional" className="bg-surface" />
        </Field>
      </div>
      {currency !== base && quote ? (
        <p className="text-[13px] text-ink-2">
          Tasa: {describeQuote(currency, base, quote)}
          {baseValue !== null ? ` · equivale a ${formatMoney(baseValue, base)}` : ""}
        </p>
      ) : null}
      {outcome ? <p className="text-[13px] font-medium">{outcome}</p> : null}
      {error ? <Notice>{error}</Notice> : null}
      {pay.isError ? <Notice>{errorMessage(pay.error)}</Notice> : null}
      <Button type="submit" className="w-full" loading={pay.isPending}>
        {kind === "pago" ? "Registrar pago" : "Registrar vuelto"}
      </Button>
    </form>
  );
}

/* ───────────── Recibo para imprimir ───────────── */

function ReceiptPrint({ charge, clinic }: { charge: Charge; clinic: Clinic | undefined }) {
  const base = charge.currency;
  const balance = charge.totalMinor - charge.paidMinor;
  const cell = { padding: "1.5mm 0", borderBottom: "0.5pt solid #bbb" } as const;
  const right = { ...cell, textAlign: "right", whiteSpace: "nowrap" } as const;
  return createPortal(
    <div className="nh-print">
      <header style={{ display: "flex", justifyContent: "space-between", gap: "8mm", borderBottom: "1.5pt solid #000", paddingBottom: "3mm" }}>
        <div>
          <p style={{ fontSize: "15pt", fontWeight: 700 }}>{clinic?.name}</p>
          {clinic?.taxId ? (
            <p>
              {countryInfo(clinic.country).taxIdLabel} {clinic.taxId}
            </p>
          ) : null}
          {clinic?.address ? <p>{clinic.address}</p> : null}
          {clinic?.phone ? <p>Tel. {clinic.phone}</p> : null}
        </div>
        <div style={{ textAlign: "right" }}>
          <p style={{ fontSize: "13pt", fontWeight: 700 }}>Recibo N.º {receiptNo(charge.number)}</p>
          <p>{charge.createdAt.toLocaleDateString("es-VE", { day: "numeric", month: "long", year: "numeric" })}</p>
          {charge.status === "anulado" ? <p style={{ fontWeight: 700 }}>ANULADO</p> : null}
        </div>
      </header>

      <p style={{ padding: "3mm 0" }}>
        <strong>Paciente:</strong> {fullName(charge.patient)} · {formatDoc(charge.patient.docType, charge.patient.docNumber)} · Historia N.º{" "}
        {recordNo(charge.patient.recordNumber)}
      </p>

      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead>
          <tr>
            <th style={{ ...cell, textAlign: "left", borderBottom: "1pt solid #000" }}>Concepto</th>
            <th style={{ ...right, borderBottom: "1pt solid #000" }}>Cant.</th>
            <th style={{ ...right, borderBottom: "1pt solid #000" }}>Precio</th>
            <th style={{ ...right, borderBottom: "1pt solid #000" }}>Importe</th>
          </tr>
        </thead>
        <tbody>
          {charge.items.map((item) => (
            <tr key={item.id}>
              <td style={cell}>{item.description}</td>
              <td style={right}>{item.quantity}</td>
              <td style={right}>{formatAmount(item.unitPriceMinor, base)}</td>
              <td style={right}>{formatAmount(item.totalMinor, base)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p style={{ textAlign: "right", fontSize: "13pt", fontWeight: 700, padding: "3mm 0" }}>Total: {formatMoney(charge.totalMinor, base)}</p>

      {charge.payments.length ? (
        <>
          <p style={{ fontWeight: 700, marginTop: "2mm" }}>Pagos</p>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <tbody>
              {charge.payments.map((p) => (
                <tr key={p.id}>
                  <td style={cell}>
                    {p.kind === "vuelto" ? "Vuelto entregado" : PAYMENT_METHOD_LABELS[p.method]}
                    {p.kind === "vuelto" ? ` (${PAYMENT_METHOD_LABELS[p.method].toLowerCase()})` : ""}
                    {p.reference ? ` · ref. ${p.reference}` : ""}
                    {p.rate && p.perBase !== null ? ` · tasa ${describeQuote(p.currency, base, { rate: p.rate, perBase: p.perBase })}` : ""}
                  </td>
                  <td style={right}>
                    {p.kind === "vuelto" ? "−" : ""}
                    {formatMoney(p.amountMinor, p.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      <p style={{ textAlign: "right", padding: "3mm 0", fontWeight: 700 }}>
        {balance > 0 ? `Saldo pendiente: ${formatMoney(balance, base)}` : balance < 0 ? `Vuelto pendiente: ${formatMoney(-balance, base)}` : "Pagado en su totalidad"}
      </p>

      <p style={{ marginTop: "8mm", fontSize: "9pt" }}>
        Recibo interno de pago{charge.createdByName ? ` emitido por ${charge.createdByName}` : ""}. No sustituye la factura fiscal.
      </p>
    </div>,
    document.body,
  );
}

/* ───────────── Detalle del cobro ───────────── */

export default function ChargeDetail({ id, config, onClose }: { id: string; config: BillingConfig; onClose: () => void }) {
  const trpc = useTRPC();
  const can = useCan();
  const charge = useQuery(trpc.billing.get.queryOptions({ id }));
  const clinic = useQuery(trpc.clinic.get.queryOptions());
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const voidCharge = useMutation(
    trpc.billing.void.mutationOptions({
      onSuccess: async () => {
        setVoiding(false);
        await queryClient.invalidateQueries();
      },
    }),
  );

  const printer = usePrintOrShare((pdf) => {
    const c = charge.data!;
    return {
      blob: pdf.receiptPdf(c, clinic.data),
      filename: pdf.pdfName(`Recibo ${receiptNo(c.number)} ${fullName(c.patient)}`),
      title: `Recibo N.º ${receiptNo(c.number)}`,
    };
  });

  if (charge.isPending) {
    return (
      <Modal title="Cobro" onClose={onClose}>
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      </Modal>
    );
  }
  if (charge.isError) {
    return (
      <Modal title="Cobro" onClose={onClose} size="sm">
        <Notice>{errorMessage(charge.error)}</Notice>
      </Modal>
    );
  }

  const c = charge.data;
  const base = c.currency;
  const balance = c.totalMinor - c.paidMinor;
  const active = c.status !== "anulado";

  const submitVoid = (e: FormEvent) => {
    e.preventDefault();
    const parsed = voidChargeInput.safeParse({ id: c.id, reason });
    if (!parsed.success) return setReasonError(parsed.error.issues[0]?.message ?? "Explica el motivo");
    setReasonError(null);
    voidCharge.mutate(parsed.data);
  };

  return (
    <Modal title={`Recibo N.º ${receiptNo(c.number)}`} subtitle={`${fullName(c.patient)} · ${formatDateTime(c.createdAt)}`} onClose={onClose}>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge solid={c.status !== "pendiente"}>{balance > 0 && c.paidMinor > 0 && active ? "Abono parcial" : CHARGE_STATUS_LABELS[c.status]}</Badge>
          {can("patients.view") ? (
            <Link to={`/pacientes/${c.patient.id}`} className="text-sm font-medium text-ink-2 underline underline-offset-4 hover:text-ink">
              Ver ficha
            </Link>
          ) : null}
        </div>
        {c.status === "anulado" ? (
          <Notice>
            Anulado: {c.voidReason}
            {c.paidMinor > 0 ? ` Se habían recibido ${formatMoney(c.paidMinor, base)}, que hay que devolver.` : ""}
          </Notice>
        ) : null}

        <ul className="divide-y divide-line border-y border-line">
          {c.items.map((item) => (
            <li key={item.id} className="flex items-baseline gap-3 py-2.5 text-[15px]">
              <span className="min-w-0 flex-1">
                {item.description}
                {item.quantity > 1 ? <span className="text-ink-3"> × {item.quantity}</span> : null}
              </span>
              <span className="tabular shrink-0 font-medium">{formatMoney(item.totalMinor, base)}</span>
            </li>
          ))}
        </ul>
        <div className="flex items-baseline justify-between">
          <span className="text-[15px] text-ink-2">Total</span>
          <span className="tabular text-[26px] font-semibold tracking-[-0.03em]">{formatMoney(c.totalMinor, base)}</span>
        </div>
        {c.notes ? <p className="whitespace-pre-wrap text-sm text-ink-2">{c.notes}</p> : null}

        {c.payments.length ? (
          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-3">Pagos</p>
            <ul className="space-y-2">
              {c.payments.map((p) => (
                <li key={p.id} className="flex items-start gap-3 rounded-2xl bg-field/60 px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">
                      {p.kind === "vuelto" ? "Vuelto · " : ""}
                      {PAYMENT_METHOD_LABELS[p.method]}
                      {p.reference ? ` · ${p.reference}` : ""}
                    </span>
                    <span className="block text-[13px] text-ink-3">
                      {formatDateTime(p.createdAt)}
                      {p.receivedBy ? ` · ${p.receivedBy}` : ""}
                      {p.rate && p.perBase !== null ? ` · ${describeQuote(p.currency, base, { rate: p.rate, perBase: p.perBase })}` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="tabular block text-[15px] font-semibold">
                      {p.kind === "vuelto" ? "−" : ""}
                      {formatMoney(p.amountMinor, p.currency)}
                    </span>
                    {p.currency !== base ? <span className="tabular block text-[13px] text-ink-3">{formatMoney(p.baseMinor, base)}</span> : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {active ? (
          <div className="flex items-baseline justify-between rounded-2xl bg-invert px-4 py-3 text-on-invert">
            <span className="text-[15px]">{balance > 0 ? "Saldo pendiente" : balance < 0 ? "Vuelto pendiente" : "Pagado"}</span>
            <span className="tabular text-[19px] font-semibold">{formatMoney(balance === 0 ? c.totalMinor : Math.abs(balance), base)}</span>
          </div>
        ) : null}

        {active && can("billing.charge") && balance !== 0 ? (
          <PayForm key={`${c.payments.length}-${balance}`} charge={c} config={config} kind={balance > 0 ? "pago" : "vuelto"} />
        ) : null}

        {voiding ? (
          <form onSubmit={submitVoid} noValidate className="space-y-3">
            <Field label="Motivo de la anulación" error={reasonError ?? undefined} hint="El cobro queda en el registro como anulado; no se borra.">
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
            </Field>
            {voidCharge.isError ? <Notice>{errorMessage(voidCharge.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setVoiding(false)}>
                No anular
              </Button>
              <Button type="submit" loading={voidCharge.isPending}>
                Anular cobro
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-2">
            {/* Mismo ancho y alto que la barra del saldo. */}
            <Button
              variant="secondary"
              className="!h-[52px] w-full !rounded-2xl !text-[16px]"
              onClick={printer.print}
              icon={printer.share ? <Share2 className="size-[18px]" /> : <Printer className="size-[18px]" />}
            >
              {printer.share ? "Imprimir o compartir recibo" : "Imprimir recibo"}
            </Button>
            {active && can("billing.manage") ? (
              <Button variant="ghost" className="w-full" onClick={() => setVoiding(true)} icon={<Ban className="size-4" />}>
                Anular cobro
              </Button>
            ) : null}
          </div>
        )}
      </div>
      <ReceiptPrint charge={c} clinic={clinic.data} />
    </Modal>
  );
}
