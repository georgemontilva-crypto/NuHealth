import { useQuery } from "@tanstack/react-query";
import { Pill, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { EXPIRY_WARNING_DAYS, formatMoney } from "@nuhealth/shared";
import { DispenseModal, ProductForm, ProductModal, productLabel, type Product } from "../components/PharmacyModals";
import { Badge, Button, Card, CardTitle, EmptyState, Notice, PageHeader, Segmented, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDateTime, formatDay } from "../lib/format";
import { useCan } from "../lib/session";

type Filter = "todos" | "poca" | "vence";

export default function Pharmacy() {
  const trpc = useTRPC();
  const can = useCan();
  const products = useQuery(trpc.pharmacy.products.queryOptions());
  const info = useQuery(trpc.pharmacy.info.queryOptions());
  const recent = useQuery(trpc.pharmacy.dispensations.queryOptions({}));
  const [filter, setFilter] = useState<Filter>("todos");
  const [search, setSearch] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Product | "nuevo" | null>(null);
  const [dispensing, setDispensing] = useState(false);

  const currency = info.data?.currency ?? null;
  const all = products.data ?? [];
  const low = all.filter((p) => p.low);
  const expiring = all.filter((p) => p.expiringSoon || p.expired > 0);
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    const base = filter === "poca" ? low : filter === "vence" ? expiring : all;
    return term ? base.filter((p) => productLabel(p).toLowerCase().includes(term)) : base;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products.data, filter, search]);
  // El producto abierto se toma siempre de la lista fresca, para que la existencia se actualice tras una entrada.
  const opened = openId ? all.find((p) => p.id === openId) : undefined;

  return (
    <>
      <PageHeader
        title="Farmacia"
        subtitle={all.length ? `${all.length === 1 ? "1 producto" : `${all.length} productos`} en inventario` : "Inventario y despacho"}
        actions={
          <>
            {can("pharmacy.manage") ? (
              <Button variant="surface" onClick={() => setEditing("nuevo")} icon={<Plus className="size-[18px]" />}>
                Nuevo producto
              </Button>
            ) : null}
            {can("pharmacy.dispense") ? (
              <Button onClick={() => setDispensing(true)} icon={<Pill className="size-[18px]" />} disabled={!products.data}>
                Despachar
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-4">
        <Card>
          <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
            <Segmented
              value={filter}
              onChange={setFilter}
              options={[
                { value: "todos", label: "Todos" },
                { value: "poca", label: `Por reponer${low.length ? ` (${low.length})` : ""}` },
                { value: "vence", label: `Por vencer${expiring.length ? ` (${expiring.length})` : ""}` },
              ]}
            />
            <label className="relative block min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
              <input
                aria-label="Buscar producto"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar producto"
                className="h-11 w-full min-w-0 rounded-full bg-field pl-11 pr-4 text-[15px] outline-none placeholder:text-ink-3 focus:ring-2 focus:ring-ink"
              />
            </label>
          </div>

          {products.isPending ? (
            <div className="grid place-items-center py-10">
              <Spinner />
            </div>
          ) : products.isError ? (
            <Notice>{errorMessage(products.error)}</Notice>
          ) : shown.length === 0 ? (
            <EmptyState
              icon={<Pill className="size-6" />}
              title={all.length === 0 ? "Todavía no hay productos" : filter === "poca" ? "Nada por reponer" : filter === "vence" ? "Nada por vencer" : "Sin resultados"}
              text={all.length === 0 && can("pharmacy.manage") ? "Crea el primero con «Nuevo producto» y registra su entrada." : filter === "vence" ? `Se avisa ${EXPIRY_WARNING_DAYS} días antes del vencimiento.` : undefined}
            />
          ) : (
            <ul className="-mx-2">
              {shown.map((p) => (
                <li key={p.id} className="border-b border-line last:border-0">
                  <button type="button" onClick={() => setOpenId(p.id)} className="flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                    <span className="min-w-0 flex-1">
                      <span className={p.active ? "block truncate text-[15px] font-medium" : "block truncate text-[15px] font-medium text-ink-3 line-through"}>{p.name}</span>
                      <span className="block truncate text-[13px] text-ink-3">
                        {[p.presentation, currency && p.priceMinor > 0 ? formatMoney(p.priceMinor, currency) : "", p.nextExpiry ? `vence ${formatDay(p.nextExpiry)}` : ""].filter(Boolean).join(" · ") ||
                          "Sin presentación"}
                      </span>
                      {p.low || p.expiringSoon || p.expired > 0 ? (
                        <span className="mt-1 flex flex-wrap gap-1.5">
                          {p.low ? <Badge solid>Por reponer</Badge> : null}
                          {p.expired > 0 ? <Badge solid>{p.expired} vencidas</Badge> : null}
                          {p.expiringSoon ? <Badge>Vence pronto</Badge> : null}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="tabular block text-[22px] font-semibold leading-none tracking-[-0.02em]">{p.stock}</span>
                      <span className="block text-[12px] text-ink-3">mín. {p.minStock}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardTitle>Últimos despachos</CardTitle>
          {recent.isPending ? (
            <div className="grid place-items-center py-6">
              <Spinner />
            </div>
          ) : !recent.data || recent.data.length === 0 ? (
            <p className="text-[15px] text-ink-3">Sin despachos todavía.</p>
          ) : (
            <ul className="divide-y divide-line">
              {recent.data.slice(0, 12).map((d) => (
                <li key={d.id} className="flex items-start gap-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{d.items.map((i) => `${i.quantity} × ${i.name}`).join(" · ")}</span>
                    <span className="tabular block truncate text-[13px] text-ink-3">
                      N.º {String(d.number).padStart(6, "0")} · {formatDateTime(d.createdAt)}
                      {d.patientLastName ? ` · ${d.patientLastName}, ${d.patientFirstName}` : " · sin paciente"}
                    </span>
                  </span>
                  {d.chargeId ? <Badge>Con cobro</Badge> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {opened && !editing ? <ProductModal product={opened} currency={currency} onClose={() => setOpenId(null)} onEdit={() => setEditing(opened)} /> : null}
      {editing ? <ProductForm product={editing === "nuevo" ? null : editing} currency={currency} onClose={() => setEditing(null)} /> : null}
      {dispensing && products.data ? <DispenseModal products={products.data} currency={currency} onClose={() => setDispensing(false)} /> : null}
    </>
  );
}
