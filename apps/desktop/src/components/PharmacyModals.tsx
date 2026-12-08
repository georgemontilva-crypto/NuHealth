import { useMutation, useQuery } from "@tanstack/react-query";
import { PackagePlus, Pencil, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import {
  STOCK_MOVEMENT_LABELS,
  currency as currencyInfo,
  dispenseInput,
  formatAmount,
  formatMoney,
  parseMoney,
  productInput,
  stockAdjustInput,
  stockEntryInput,
  type PrescriptionItem,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDateTime, formatDay } from "../lib/format";
import { useCan } from "../lib/session";
import DatePicker, { todayIso } from "./DatePicker";
import PatientPicker, { type PickedPatient } from "./PatientPicker";
import Select from "./Select";
import { Badge, Button, Field, IconButton, Input, Modal, Notice, Spinner, Switch, Textarea, cn } from "./ui";

export type Product = Outputs["pharmacy"]["products"][number];

export const productLabel = (p: { name: string; presentation: string }) => [p.name, p.presentation].filter(Boolean).join(" · ");
const units = (n: number) => (n === 1 ? "1 unidad" : `${n} unidades`);
const onlyDigits = (text: string) => text.replace(/\D/g, "").slice(0, 7);

/* ───────────── Producto: crear o editar ───────────── */

export function ProductForm({ product, currency, onClose }: { product: Product | null; currency: string | null; onClose: () => void }) {
  const trpc = useTRPC();
  const [form, setForm] = useState({
    name: product?.name ?? "",
    presentation: product?.presentation ?? "",
    price: product && currency ? formatAmount(product.priceMinor, currency) : "",
    minStock: product ? String(product.minStock) : "",
  });
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(
    trpc.pharmacy.saveProduct.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const priceMinor = currency && form.price.trim() ? parseMoney(form.price, currency) : (product?.priceMinor ?? 0);
    if (priceMinor === null) return setError("Revisa el precio.");
    const parsed = productInput.safeParse({ id: product?.id, name: form.name, presentation: form.presentation, priceMinor, minStock: Number(form.minStock) || 0, active: product?.active ?? true });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    save.mutate(parsed.data);
  };

  return (
    <Modal title={product ? "Editar producto" : "Nuevo producto"} onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nombre">
          <Input value={form.name} onChange={set("name")} maxLength={120} autoComplete="off" placeholder="Amoxicilina" />
        </Field>
        <Field label="Concentración y presentación">
          <Input value={form.presentation} onChange={set("presentation")} maxLength={120} autoComplete="off" placeholder="500 mg, cápsula" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {currency ? (
            <Field label={`Precio por unidad (${currencyInfo(currency).symbol})`}>
              <Input value={form.price} onChange={set("price")} inputMode="decimal" autoComplete="off" placeholder="0" className="tabular" />
            </Field>
          ) : null}
          <Field label="Existencia mínima" className={currency ? undefined : "col-span-2"}>
            <Input value={form.minStock} onChange={(e) => setForm((f) => ({ ...f, minStock: onlyDigits(e.target.value) }))} inputMode="numeric" autoComplete="off" placeholder="0" className="tabular" />
          </Field>
        </div>
        <p className="text-[13px] text-ink-3">
          {currency ? "Cuando la existencia llegue al mínimo o baje, el producto se marca para reponer." : "Para poner precios, primero configura las monedas en Caja."}
        </p>
        {error ? <Notice>{error}</Notice> : null}
        {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={save.isPending}>
            Guardar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Producto: lotes, entradas, ajustes y movimientos ───────────── */

function EntryForm({ productId, onDone }: { productId: string; onDone: () => void }) {
  const trpc = useTRPC();
  const [quantity, setQuantity] = useState("");
  const [lot, setLot] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [error, setError] = useState<string | null>(null);
  const receive = useMutation(
    trpc.pharmacy.receive.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onDone();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = stockEntryInput.safeParse({ productId, quantity: Number(quantity) || 0, lot, expiresOn: expiresOn || null });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    receive.mutate(parsed.data);
  };
  return (
    <form onSubmit={submit} noValidate className="space-y-3 rounded-2xl bg-field/60 p-3 sm:p-4">
      <p className="text-[15px] font-semibold">Registrar entrada</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Cantidad">
          <Input value={quantity} onChange={(e) => setQuantity(onlyDigits(e.target.value))} inputMode="numeric" autoComplete="off" className="tabular bg-surface" />
        </Field>
        <Field label="Lote">
          <Input value={lot} onChange={(e) => setLot(e.target.value)} maxLength={40} autoComplete="off" placeholder="Opcional" className="bg-surface" />
        </Field>
        <Field label="Vence">
          <div className="[&_input]:bg-surface">
            <DatePicker label="Fecha de vencimiento" value={expiresOn} onChange={setExpiresOn} />
          </div>
        </Field>
      </div>
      {error ? <Notice>{error}</Notice> : null}
      {receive.isError ? <Notice>{errorMessage(receive.error)}</Notice> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={receive.isPending}>
          Guardar entrada
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function AdjustForm({ lot, onDone }: { lot: { id: string; lot: string; quantity: number }; onDone: () => void }) {
  const trpc = useTRPC();
  const [quantity, setQuantity] = useState(String(lot.quantity));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const adjust = useMutation(
    trpc.pharmacy.adjust.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onDone();
      },
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = stockAdjustInput.safeParse({ lotId: lot.id, quantity: quantity === "" ? Number.NaN : Number(quantity), reason });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    adjust.mutate(parsed.data);
  };
  return (
    <form onSubmit={submit} noValidate className="mt-3 space-y-3 border-t border-line pt-3">
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <Field label="Existencia real">
          <Input value={quantity} onChange={(e) => setQuantity(onlyDigits(e.target.value))} inputMode="numeric" autoComplete="off" className="tabular bg-surface" />
        </Field>
        <Field label="Motivo">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={160} autoComplete="off" placeholder="Rotura, vencido retirado, error de conteo…" className="bg-surface" />
        </Field>
      </div>
      {error ? <Notice>{error}</Notice> : null}
      {adjust.isError ? <Notice>{errorMessage(adjust.error)}</Notice> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={adjust.isPending}>
          Guardar ajuste
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

export function ProductModal({ product, currency, onClose, onEdit }: { product: Product; currency: string | null; onClose: () => void; onEdit: () => void }) {
  const trpc = useTRPC();
  const can = useCan();
  const manage = can("pharmacy.manage");
  const detail = useQuery(trpc.pharmacy.product.queryOptions({ id: product.id }));
  const [entering, setEntering] = useState(false);
  const [adjusting, setAdjusting] = useState<string | null>(null);
  const toggle = useMutation(trpc.pharmacy.saveProduct.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  return (
    <Modal title={product.name} subtitle={product.presentation || undefined} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-end justify-between gap-3 rounded-2xl bg-invert px-4 py-3 text-on-invert">
          <div>
            <p className="text-[13px] opacity-70">Existencia disponible</p>
            <p className="tabular text-[30px] font-semibold leading-none tracking-[-0.03em]">{product.stock}</p>
          </div>
          <p className="tabular text-right text-[13px] opacity-70">
            Mínimo {product.minStock}
            {currency && product.priceMinor > 0 ? <span className="block">{formatMoney(product.priceMinor, currency)} c/u</span> : null}
          </p>
        </div>
        {product.expired > 0 ? <Notice>Hay {units(product.expired)} vencidas en estante. No se despachan: retíralas con un ajuste.</Notice> : null}

        {manage ? (
          entering ? (
            <EntryForm productId={product.id} onDone={() => setEntering(false)} />
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button className="flex-1" onClick={() => setEntering(true)} icon={<PackagePlus className="size-4" />}>
                Registrar entrada
              </Button>
              <Button variant="secondary" onClick={onEdit} icon={<Pencil className="size-4" />}>
                Editar
              </Button>
            </div>
          )
        ) : null}

        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-3">Lotes con existencia</p>
          {detail.isPending ? (
            <div className="grid place-items-center py-6">
              <Spinner />
            </div>
          ) : detail.isError ? (
            <Notice>{errorMessage(detail.error)}</Notice>
          ) : detail.data.lots.length === 0 ? (
            <p className="text-[15px] text-ink-3">Sin existencia.</p>
          ) : (
            <ul className="space-y-2">
              {detail.data.lots.map((lot) => (
                <li key={lot.id} className="rounded-2xl bg-field/60 p-3">
                  <div className="flex items-center gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{lot.lot ? `Lote ${lot.lot}` : "Sin número de lote"}</span>
                      <span className="block text-[13px] text-ink-3">{lot.expiresOn ? `Vence ${formatDay(lot.expiresOn)}` : "Sin fecha de vencimiento"}</span>
                    </span>
                    {lot.expired ? <Badge solid>Vencido</Badge> : null}
                    <span className="tabular text-[17px] font-semibold">{lot.quantity}</span>
                    {manage && adjusting !== lot.id ? (
                      <Button size="sm" variant="secondary" className="bg-surface" onClick={() => setAdjusting(lot.id)}>
                        Ajustar
                      </Button>
                    ) : null}
                  </div>
                  {adjusting === lot.id ? <AdjustForm lot={lot} onDone={() => setAdjusting(null)} /> : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        {detail.data?.movements.length ? (
          <div>
            <p className="mb-2 text-[13px] font-medium text-ink-3">Últimos movimientos</p>
            <ul className="divide-y divide-line text-sm">
              {detail.data.movements.map((m) => (
                <li key={m.id} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">
                      {STOCK_MOVEMENT_LABELS[m.kind]}
                      {m.note ? `: ${m.note}` : ""}
                    </span>
                    <span className="block truncate text-[13px] text-ink-3">
                      {formatDateTime(m.createdAt)}
                      {m.by ? ` · ${m.by}` : ""}
                      {m.lot ? ` · lote ${m.lot}` : ""}
                    </span>
                  </span>
                  <span className="tabular shrink-0 font-semibold">{m.quantity > 0 ? `+${m.quantity}` : m.quantity}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {manage ? (
          <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
            <span className="text-sm text-ink-2">{product.active ? "Producto activo: aparece al despachar" : "Producto desactivado: no aparece al despachar"}</span>
            <Switch
              checked={product.active}
              onChange={(active) => toggle.mutate({ id: product.id, name: product.name, presentation: product.presentation, priceMinor: product.priceMinor, minStock: product.minStock, active })}
              label={product.active ? "Desactivar producto" : "Activar producto"}
            />
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

/* ───────────── Despacho ───────────── */

export function DispenseModal({
  products,
  currency,
  patient: fixedPatient,
  consultationId,
  prescription,
  onClose,
}: {
  products: Product[];
  currency: string | null;
  patient?: { id: string; name: string };
  consultationId?: string;
  /** Récipe de la consulta, para tenerlo a la vista mientras se eligen los productos. */
  prescription?: PrescriptionItem[];
  onClose: () => void;
}) {
  const trpc = useTRPC();
  const [patient, setPatient] = useState<PickedPatient | null>(null);
  const [lines, setLines] = useState<{ productId: string; quantity: string }[]>([]);
  const [notes, setNotes] = useState("");
  const [charge, setCharge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dispense = useMutation(trpc.pharmacy.dispense.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  // Un aviso del servidor ("solo quedan 43") deja de valer en cuanto se cambian las líneas.
  useEffect(() => {
    if (dispense.isError) dispense.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines]);

  const patientId = fixedPatient?.id ?? patient?.id ?? null;
  const available = products.filter((p) => p.active && p.stock > 0);
  const options = available.filter((p) => !lines.some((l) => l.productId === p.id)).map((p) => ({ value: p.id, label: `${productLabel(p)} — hay ${p.stock}` }));
  const byId = (id: string) => products.find((p) => p.id === id);
  const total = lines.reduce((sum, l) => sum + (byId(l.productId)?.priceMinor ?? 0) * (Number(l.quantity) || 0), 0);
  const canCharge = Boolean(currency && patientId && total > 0);

  // Alergias del paciente frente a lo que se va a despachar.
  const productIds = lines.map((l) => l.productId);
  const allergy = useQuery(trpc.pharmacy.allergyCheck.queryOptions({ patientId: patientId ?? "", productIds }, { enabled: Boolean(patientId) && productIds.length > 0 }));
  const warnings = patientId && productIds.length > 0 ? (allergy.data?.warnings ?? []) : [];
  const [acknowledged, setAcknowledged] = useState(false);
  const warned = warnings.map((w) => w.drug).join("|");
  useEffect(() => setAcknowledged(false), [warned, patientId]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = dispenseInput.safeParse({
      patientId,
      consultationId,
      items: lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity) || 0 })),
      notes,
      createCharge: charge && canCharge,
      acknowledgeAllergies: warnings.length > 0 && acknowledged,
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    dispense.mutate(parsed.data);
  };

  if (dispense.isSuccess) {
    return (
      <Modal title={`Despacho N.º ${String(dispense.data.number).padStart(6, "0")} registrado`} onClose={onClose} size="sm">
        <div className="space-y-4">
          <p className="text-[15px] text-ink-2">
            La existencia ya quedó descontada.
            {dispense.data.chargeId ? " Se dejó un cobro pendiente en Caja con lo despachado." : ""}
          </p>
          <Button className="w-full" onClick={onClose}>
            Listo
          </Button>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Despachar" subtitle={fixedPatient?.name} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {fixedPatient ? null : (
          <Field label="Paciente" hint="Opcional: déjalo vacío para una venta sin paciente.">
            <PatientPicker value={patient} onChange={setPatient} />
          </Field>
        )}
        {prescription?.length ? (
          <div className="rounded-2xl border border-line p-3">
            <p className="mb-1.5 text-[13px] font-medium text-ink-3">Récipe de la consulta</p>
            <ul className="space-y-1 text-sm">
              {prescription.map((item, i) => (
                <li key={i}>
                  <span className="font-medium">{item.drug}</span>
                  {item.presentation ? <span className="text-ink-2"> · {item.presentation}</span> : null}
                  {item.instructions ? <span className="block text-[13px] text-ink-3">{item.instructions}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Productos</p>
          <ul className="space-y-2">
            {lines.map((line, i) => {
              const p = byId(line.productId);
              if (!p) return null;
              const over = (Number(line.quantity) || 0) > p.stock;
              return (
                <li key={line.productId} className="rounded-2xl bg-field/60 p-2.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 pl-1.5">
                      <span className="block truncate text-[15px] font-medium">{productLabel(p)}</span>
                      <span className={cn("block text-[13px]", over ? "font-semibold text-ink" : "text-ink-3")}>
                        {over ? `Solo hay ${p.stock}` : `Hay ${p.stock}`}
                        {currency && p.priceMinor > 0 ? ` · ${formatMoney(p.priceMinor, currency)} c/u` : ""}
                      </span>
                    </span>
                    {/* El campo ocupa todo el ancho de su caja: la caja es la que fija el tamaño. */}
                    <span className="block w-20 shrink-0">
                      <Input
                        aria-label={`Cantidad de ${p.name}`}
                        value={line.quantity}
                        onChange={(e) => setLines((list) => list.map((l, j) => (j === i ? { ...l, quantity: onlyDigits(e.target.value) } : l)))}
                        inputMode="numeric"
                        autoComplete="off"
                        className="tabular bg-surface text-center"
                      />
                    </span>
                    <IconButton label={`Quitar ${p.name}`} surface onClick={() => setLines((list) => list.filter((_, j) => j !== i))}>
                      <Trash2 className="size-[18px]" />
                    </IconButton>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className={lines.length ? "mt-2" : undefined}>
            {options.length ? (
              <Select label="Agregar producto" value="" onChange={(id) => setLines((list) => [...list, { productId: id, quantity: "1" }])} options={options} placeholder="Agregar producto" />
            ) : (
              <p className="text-sm text-ink-3">{available.length ? "Ya agregaste todos los productos con existencia." : "No hay productos con existencia disponible."}</p>
            )}
          </div>
        </div>

        <Field label="Nota">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Opcional" />
        </Field>

        {currency && total > 0 ? (
          <div className="rounded-2xl bg-invert px-4 py-3 text-on-invert">
            <div className="flex items-baseline justify-between">
              <span className="text-[15px]">Total</span>
              <span className="tabular text-[22px] font-semibold">{formatMoney(total, currency)}</span>
            </div>
          </div>
        ) : null}
        {currency && total > 0 ? (
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink-2">{patientId ? "Dejar el cobro pendiente en Caja" : "Para dejar el cobro en Caja, elige al paciente"}</span>
            <Switch checked={charge && canCharge} onChange={setCharge} label="Dejar el cobro pendiente en Caja" disabled={!canCharge} />
          </div>
        ) : null}

        {warnings.length > 0 ? (
          <div className="space-y-3 rounded-2xl border-2 border-ink p-4">
            <p className="text-[15px] font-semibold">Alerta de alergia</p>
            <p className="text-sm font-medium">Alergias registradas: {allergy.data?.allergies}</p>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {warnings.map((w) => (
                <li key={w.drug}>{w.message}</li>
              ))}
            </ul>
            <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
              <p className="text-sm font-medium">Revisé la alergia y despacho igual</p>
              <Switch checked={acknowledged} onChange={setAcknowledged} label="Revisé la alergia y despacho igual" />
            </div>
          </div>
        ) : null}
        {error ? <Notice>{error}</Notice> : null}
        {dispense.isError ? <Notice>{errorMessage(dispense.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={dispense.isPending} disabled={warnings.length > 0 && !acknowledged}>
            Despachar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Botón para despachar el récipe de una consulta firmada. Carga el inventario solo al abrirse. */
export function DispenseRecipeButton({ patient, consultationId, prescription }: { patient: { id: string; name: string }; consultationId: string; prescription: PrescriptionItem[] }) {
  const trpc = useTRPC();
  const can = useCan();
  const [open, setOpen] = useState(false);
  const allowed = can("pharmacy.dispense");
  const products = useQuery(trpc.pharmacy.products.queryOptions(undefined, { enabled: allowed && open }));
  const info = useQuery(trpc.pharmacy.info.queryOptions(undefined, { enabled: allowed && open }));
  if (!allowed) return null;
  return (
    <>
      <Button variant="secondary" className="mt-2 !h-[52px] w-full !rounded-2xl !text-[16px]" onClick={() => setOpen(true)} loading={open && products.isPending}>
        Despachar en farmacia
      </Button>
      {open && products.data && info.data ? (
        <DispenseModal
          products={products.data}
          currency={info.data.currency}
          patient={patient}
          consultationId={consultationId}
          prescription={prescription}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
