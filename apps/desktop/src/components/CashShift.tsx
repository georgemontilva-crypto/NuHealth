import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, History, Lock, LockOpen } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  CASH_MOVEMENT_LABELS,
  PAYMENT_METHOD_LABELS,
  cashMovementInput,
  currency as currencyInfo,
  formatAmount,
  formatMoney,
  parseMoney,
  type CashCount,
  type CashMovementKind,
  type CurrencyCode,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDateTime, formatTime } from "../lib/format";
import { useCan } from "../lib/session";
import type { BillingConfig } from "./ChargeDetail";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, Input, Modal, Notice, Segmented, Spinner, Textarea } from "./ui";

type Session = NonNullable<Outputs["billing"]["session"]>;

const shiftNo = (n: number) => String(n).padStart(4, "0");
const differenceText = (minor: number, code: string) =>
  minor === 0 ? "Cuadra" : `${minor > 0 ? "Sobran" : "Faltan"} ${formatMoney(Math.abs(minor), code)}`;

/* ───────────── Abrir ───────────── */

function OpenShift({ config, onClose }: { config: BillingConfig; onClose: () => void }) {
  const trpc = useTRPC();
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const open = useMutation(
    trpc.billing.openSession.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const opening: CashCount[] = [];
    for (const code of config.accepted) {
      const text = amounts[code]?.trim() ?? "";
      if (!text) continue;
      const amountMinor = parseMoney(text, code);
      if (amountMinor === null) return setError(`Revisa el fondo en ${currencyInfo(code).name}.`);
      opening.push({ currency: code, amountMinor });
    }
    setError(null);
    open.mutate({ opening });
  };

  return (
    <Modal title="Abrir turno" subtitle="Cuenta el efectivo con el que empiezas. Si empiezas sin fondo, déjalo vacío." onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        {config.accepted.map((code) => (
          <Field key={code} label={`Fondo en ${currencyInfo(code).name} (${currencyInfo(code).symbol})`}>
            <Input
              value={amounts[code] ?? ""}
              onChange={(e) => setAmounts((a) => ({ ...a, [code]: e.target.value }))}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0"
              className="tabular"
            />
          </Field>
        ))}
        {error ? <Notice>{error}</Notice> : null}
        {open.isError ? <Notice>{errorMessage(open.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={open.isPending}>
            Abrir turno
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Ingreso o retiro ───────────── */

function Movement({ config, onClose }: { config: BillingConfig; onClose: () => void }) {
  const trpc = useTRPC();
  const [kind, setKind] = useState<CashMovementKind>("egreso");
  const [code, setCode] = useState<CurrencyCode>(config.base);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const add = useMutation(
    trpc.billing.addMovement.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = cashMovementInput.safeParse({ kind, currency: code, amountMinor: parseMoney(amount, code) ?? 0, reason });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    add.mutate(parsed.data);
  };

  return (
    <Modal title="Ingreso o retiro de efectivo" subtitle="Dinero que entra o sale de la caja sin ser el pago de un cobro." onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { value: "egreso", label: "Retiro" },
            { value: "ingreso", label: "Ingreso" },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Moneda">
            <Select label="Moneda del movimiento" value={code} onChange={setCode} options={config.accepted.map((c) => ({ value: c, label: currencyInfo(c).name }))} />
          </Field>
          <Field label={`Importe en ${currencyInfo(code).symbol}`}>
            <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" autoComplete="off" className="tabular" />
          </Field>
        </div>
        <Field label="Motivo" hint="Por ejemplo: depósito en banco, compra de insumos, cambio para vueltos.">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={160} autoComplete="off" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {add.isError ? <Notice>{errorMessage(add.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={add.isPending}>
            {kind === "egreso" ? "Registrar retiro" : "Registrar ingreso"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Cerrar con arqueo ───────────── */

function CloseShift({ config, session, onClose }: { config: BillingConfig; session: Session; onClose: () => void }) {
  const trpc = useTRPC();
  const codes = [...new Set([...session.cash.map((c) => c.currency), ...config.accepted])];
  const expectedOf = (code: string) => session.cash.find((c) => c.currency === code)?.expectedMinor ?? 0;
  const [counted, setCounted] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const close = useMutation(trpc.billing.closeSession.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const list: CashCount[] = [];
    for (const code of codes) {
      const text = counted[code]?.trim() ?? "";
      const amountMinor = text ? parseMoney(text, code) : 0;
      if (amountMinor === null) return setError(`Revisa lo contado en ${currencyInfo(code).name}.`);
      list.push({ currency: code as CurrencyCode, amountMinor });
    }
    setError(null);
    close.mutate({ counted: list, notes });
  };

  if (close.isSuccess) {
    const { differences, number } = close.data;
    return (
      <Modal title={`Turno N.º ${shiftNo(number)} cerrado`} onClose={onClose} size="sm">
        <div className="space-y-4">
          {differences.length === 0 ? (
            <p className="text-[15px]">La caja cuadra: lo contado coincide con lo esperado.</p>
          ) : (
            <ul className="space-y-2">
              {differences.map((d) => (
                <li key={d.currency} className="rounded-2xl bg-field/60 px-4 py-3 text-[15px] font-medium">
                  {differenceText(d.amountMinor, d.currency)}
                </li>
              ))}
            </ul>
          )}
          <Button className="w-full" onClick={onClose}>
            Listo
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={`Cerrar turno N.º ${shiftNo(session.number)}`} subtitle="Cuenta el efectivo que hay en la caja y escríbelo por moneda." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <ul className="space-y-3">
          {codes.map((code) => {
            const expected = expectedOf(code);
            const text = counted[code]?.trim() ?? "";
            const value = text ? parseMoney(text, code) : 0;
            return (
              <li key={code} className="rounded-2xl bg-field/60 p-3 sm:p-4">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="text-[15px] font-semibold">{currencyInfo(code).name}</p>
                  <p className="tabular text-[13px] text-ink-2">Debe haber {formatMoney(expected, code)}</p>
                </div>
                <div className="mt-2 grid items-center gap-2 sm:grid-cols-[1fr_auto]">
                  <Input
                    aria-label={`Efectivo contado en ${currencyInfo(code).name}`}
                    value={counted[code] ?? ""}
                    onChange={(e) => setCounted((c) => ({ ...c, [code]: e.target.value }))}
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder={`Contado en ${currencyInfo(code).symbol}`}
                    className="tabular bg-surface"
                  />
                  <p className="tabular text-[13px] font-medium sm:min-w-36 sm:text-right">{value === null ? "Importe inválido" : differenceText(value - expected, code)}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {session.others.length ? (
          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-3">Recibido por otras vías (no está en la caja)</p>
            <ul className="space-y-1.5 text-sm">
              {session.others.map((o) => (
                <li key={`${o.currency}-${o.method}`} className="flex items-baseline justify-between gap-3">
                  <span className="text-ink-2">{PAYMENT_METHOD_LABELS[o.method]}</span>
                  <span className="tabular font-medium">{formatMoney(o.amountMinor, o.currency)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <Field label="Observaciones">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Opcional" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {close.isError ? <Notice>{errorMessage(close.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={close.isPending} icon={<Lock className="size-4" />}>
            Cerrar turno
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Turnos anteriores ───────────── */

function ShiftHistory({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const list = useQuery(trpc.billing.sessions.queryOptions());
  return (
    <Modal title="Turnos de caja" onClose={onClose}>
      {list.isPending ? (
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Todavía no se ha abierto ningún turno.</p>
      ) : (
        <ul className="space-y-3">
          {list.data.map((s) => {
            const codes = [...new Set([...(s.expected ?? []).map((e) => e.currency), ...(s.counted ?? []).map((c) => c.currency)])];
            return (
              <li key={s.id} className="rounded-2xl bg-field/60 p-3 sm:p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-[15px] font-semibold">
                      N.º {shiftNo(s.number)} · {s.userName}
                    </p>
                    <p className="text-[13px] text-ink-3">
                      {formatDateTime(s.openedAt)}
                      {s.closedAt ? ` → ${formatDateTime(s.closedAt)}` : ""}
                    </p>
                  </div>
                  <Badge solid={s.status === "abierta"}>{s.status === "abierta" ? "Abierto" : "Cerrado"}</Badge>
                </div>
                {s.status === "cerrada" ? (
                  <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-sm">
                    {codes.length === 0 ? <li className="text-ink-3">Sin efectivo en el turno.</li> : null}
                    {codes.map((code) => {
                      const expected = s.expected?.find((e) => e.currency === code)?.amountMinor ?? 0;
                      const counted = s.counted?.find((c) => c.currency === code)?.amountMinor ?? 0;
                      return (
                        <li key={code} className="flex flex-wrap items-baseline justify-between gap-x-3">
                          <span className="tabular text-ink-2">
                            Contado {formatMoney(counted, code)} de {formatAmount(expected, code)}
                          </span>
                          <span className="tabular font-medium">{differenceText(counted - expected, code)}</span>
                        </li>
                      );
                    })}
                    {s.notes ? <li className="pt-1 text-ink-2">{s.notes}</li> : null}
                  </ul>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}

/* ───────────── Tarjeta en la pantalla de Caja ───────────── */

export default function CashShift({ config }: { config: BillingConfig }) {
  const trpc = useTRPC();
  const can = useCan();
  const session = useQuery(trpc.billing.session.queryOptions());
  const [modal, setModal] = useState<"abrir" | "movimiento" | "historial" | null>(null);
  // El turno que se está cerrando se guarda aparte: al cerrarlo deja de ser "el turno abierto",
  // pero la ventana tiene que seguir en pantalla para mostrar cómo cuadró.
  const [closing, setClosing] = useState<Session | null>(null);
  const cashier = can("billing.charge");
  const s = session.data ?? null;

  return (
    <Card>
      <CardTitle
        action={
          <Button size="sm" variant="secondary" onClick={() => setModal("historial")} icon={<History className="size-4" />}>
            Turnos
          </Button>
        }
      >
        {s ? `Turno N.º ${shiftNo(s.number)}` : "Turno de caja"}
      </CardTitle>

      {session.isPending ? (
        <div className="grid place-items-center py-4">
          <Spinner />
        </div>
      ) : session.isError ? (
        <Notice>{errorMessage(session.error)}</Notice>
      ) : s ? (
        <>
          <p className="-mt-2 mb-3 text-[13px] text-ink-3">Abierto {formatDateTime(s.openedAt)} · efectivo que debe haber en la caja:</p>
          <ul className="flex flex-wrap gap-2">
            {s.cash.length === 0 ? <li className="text-[15px] text-ink-3">Sin efectivo todavía.</li> : null}
            {s.cash.map((c) => (
              <li key={c.currency} className="rounded-2xl bg-field/60 px-4 py-2.5">
                <span className="block text-[13px] text-ink-3">{currencyInfo(c.currency).name}</span>
                <span className="tabular block text-[19px] font-semibold tracking-[-0.02em]">{formatMoney(c.expectedMinor, c.currency)}</span>
              </li>
            ))}
          </ul>
          {s.movements.length ? (
            <ul className="mt-3 space-y-1 text-[13px] text-ink-2">
              {s.movements.map((m) => (
                <li key={m.id} className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate">
                    {formatTime(m.createdAt)} · {CASH_MOVEMENT_LABELS[m.kind]}: {m.reason}
                  </span>
                  <span className="tabular shrink-0 font-medium">
                    {m.kind === "egreso" ? "−" : "+"}
                    {formatMoney(m.amountMinor, m.currency)}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Button variant="secondary" onClick={() => setModal("movimiento")} icon={<ArrowLeftRight className="size-4" />}>
              Ingreso o retiro
            </Button>
            <Button onClick={() => setClosing(s)} icon={<Lock className="size-4" />}>
              Cerrar turno
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-[15px] text-ink-2">
            {cashier
              ? "No tienes un turno abierto. Puedes cobrar igual, pero sin turno no hay arqueo de tu caja."
              : "Aquí se ven los turnos de quienes cobran y cómo cerró cada caja."}
          </p>
          {cashier ? (
            <Button onClick={() => setModal("abrir")} icon={<LockOpen className="size-4" />}>
              Abrir turno
            </Button>
          ) : null}
        </div>
      )}

      {modal === "abrir" ? <OpenShift config={config} onClose={() => setModal(null)} /> : null}
      {modal === "movimiento" ? <Movement config={config} onClose={() => setModal(null)} /> : null}
      {closing ? <CloseShift config={config} session={closing} onClose={() => setClosing(null)} /> : null}
      {modal === "historial" ? <ShiftHistory onClose={() => setModal(null)} /> : null}
    </Card>
  );
}
