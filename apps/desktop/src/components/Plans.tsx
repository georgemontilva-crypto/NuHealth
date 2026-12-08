import { PLAN_TEMPLATE, type PlanBenefit, benefitDetail, formatAmount, formatMoney, parseMoney, planInput, waitLabel } from "@nuhealth/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Lock, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDay } from "../lib/format";
import { useCan } from "../lib/session";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, IconButton, Input, Modal, Notice, Spinner, Textarea, cn } from "./ui";

type Plan = Outputs["plans"]["list"][number];
type Row = { name: string; kind: "incluido" | "descuento"; percent: string; limit: string; after: string };
const toRow = (b: PlanBenefit): Row => ({ name: b.name, kind: b.kind, percent: b.percent ? String(b.percent) : "", limit: b.limitPerYear ? String(b.limitPerYear) : "", after: String(b.afterMonths) });
const KINDS = [
  { value: "incluido", label: "Incluido" },
  { value: "descuento", label: "Con descuento" },
];
const refresh = () => queryClient.invalidateQueries();

function PlanModal({ plan, base, onClose }: { plan: Plan | null; base: string; onClose: () => void }) {
  const trpc = useTRPC();
  const [name, setName] = useState(plan?.name ?? "");
  const [description, setDescription] = useState(plan?.description ?? "");
  const [price, setPrice] = useState(plan ? formatAmount(plan.monthlyPriceMinor, base) : "");
  const [active, setActive] = useState(plan?.active ?? true);
  const [rows, setRows] = useState<Row[]>(() => (plan?.benefits ?? []).map(toRow));
  const [error, setError] = useState<string | null>(null);
  const save = useMutation(trpc.plans.save.mutationOptions({ onSuccess: () => (refresh(), onClose()) }));
  const patch = (index: number, changes: Partial<Row>) => setRows((list) => list.map((row, i) => (i === index ? { ...row, ...changes } : row)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = planInput.safeParse({
      id: plan?.id,
      name,
      description,
      monthlyPriceMinor: parseMoney(price, base) ?? 0,
      active,
      benefits: rows.map((r) => ({ name: r.name, kind: r.kind, percent: r.kind === "descuento" && r.percent ? Number(r.percent) : null, limitPerYear: r.limit ? Number(r.limit) : null, afterMonths: Number(r.after) || 0 })),
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    save.mutate(parsed.data);
  };

  return (
    <Modal title={plan ? "Editar plan" : "Nuevo plan"} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
          <Field label="Nombre del plan">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Plan Esencial" autoComplete="off" />
          </Field>
          <Field label={`Mensualidad (${base})`}>
            <Input value={price} onChange={(e) => setPrice(e.target.value)} inputMode="decimal" placeholder="25,00" autoComplete="off" className="tabular" />
          </Field>
        </div>
        <Field label="Descripción (la ve el paciente)">
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} />
        </Field>

        <div>
          <div className="mb-2 flex items-center justify-between gap-3">
            <p className="text-sm font-medium">Beneficios</p>
            {rows.length === 0 ? (
              <Button size="sm" variant="secondary" onClick={() => setRows(PLAN_TEMPLATE.map(toRow))}>
                Cargar los más comunes
              </Button>
            ) : null}
          </div>
          <p className="mb-3 text-[13px] leading-relaxed text-ink-3">“Meses de espera” es cuántas mensualidades pagadas hacen falta para usar el beneficio. 0 = desde el primer día.</p>
          <ul className="space-y-2">
            {rows.map((row, index) => (
              <li key={index} className="rounded-2xl bg-field p-3">
                <div className="flex items-center gap-2">
                  <Input value={row.name} onChange={(e) => patch(index, { name: e.target.value })} placeholder="Consultas, laboratorio, hospitalización…" autoComplete="off" className="!bg-surface" />
                  <IconButton label={`Quitar ${row.name || "beneficio"}`} onClick={() => setRows((list) => list.filter((_, i) => i !== index))} className="size-10 shrink-0 bg-transparent">
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <label className="block">
                    <span className="mb-1 block text-[12px] text-ink-3">Tipo</span>
                    <Select label="Tipo" value={row.kind} onChange={(kind) => patch(index, { kind: kind as Row["kind"] })} options={KINDS} />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[12px] text-ink-3">% de descuento</span>
                    <Input value={row.percent} onChange={(e) => patch(index, { percent: e.target.value.replace(/\D/g, "").slice(0, 3) })} disabled={row.kind !== "descuento"} inputMode="numeric" placeholder="—" className="!bg-surface disabled:opacity-40" />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[12px] text-ink-3">Veces al año</span>
                    <Input value={row.limit} onChange={(e) => patch(index, { limit: e.target.value.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" placeholder="Sin límite" className="!bg-surface" />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[12px] text-ink-3">Meses de espera</span>
                    <Input value={row.after} onChange={(e) => patch(index, { after: e.target.value.replace(/\D/g, "").slice(0, 2) })} inputMode="numeric" placeholder="0" className="!bg-surface" />
                  </label>
                </div>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => setRows((list) => [...list, { name: "", kind: "incluido", percent: "", limit: "", after: "0" }])} icon={<Plus className="size-4" />}>
            Agregar beneficio
          </Button>
        </div>

        {plan ? (
          <label className="flex items-center gap-3 text-[15px]">
            <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} className="size-5 accent-[var(--nh-ink)]" />
            Plan disponible para nuevos afiliados
          </label>
        ) : null}
        {error || save.isError ? <Notice>{error ?? errorMessage(save.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={save.isPending}>
            Guardar plan
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Ajustes: los planes de salud que ofrece la clínica y quién los ha solicitado. */
export function PlansCard() {
  const trpc = useTRPC();
  const list = useQuery(trpc.plans.list.queryOptions());
  const requests = useQuery(trpc.plans.requests.queryOptions());
  const config = useQuery(trpc.billing.config.queryOptions());
  const [editing, setEditing] = useState<Plan | "nuevo" | null>(null);
  const base = config.data?.configured ? config.data.base : null;

  return (
    <Card>
      <CardTitle
        action={
          base ? (
            <Button variant="secondary" size="sm" onClick={() => setEditing("nuevo")} icon={<Plus className="size-4" />}>
              Nuevo plan
            </Button>
          ) : undefined
        }
      >
        Planes de salud
      </CardTitle>
      <p className="text-sm leading-relaxed text-ink-2">El paciente paga una mensualidad en Caja y, mientras está al día, tiene servicios incluidos o con descuento. Los beneficios con plazo de espera se habilitan a medida que acumula meses pagados.</p>
      {!base && !config.isPending ? (
        <div className="mt-4">
          <Notice>Configura primero las monedas en Caja: la mensualidad se cobra en la moneda principal.</Notice>
        </div>
      ) : list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : (
        <ul className="-mx-2 mt-3">
          {(list.data ?? []).map((plan) => (
            <li key={plan.id} className="border-b border-line last:border-0">
              <button type="button" onClick={() => setEditing(plan)} className="flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", !plan.active && "text-ink-3")}>{plan.name}</span>
                  <span className="block truncate text-[13px] text-ink-3">
                    {plan.benefits.length} {plan.benefits.length === 1 ? "beneficio" : "beneficios"}
                  </span>
                </span>
                <span className="tabular text-[15px] font-semibold">{base ? formatMoney(plan.monthlyPriceMinor, base) : ""} / mes</span>
                {plan.active ? null : <Badge>Cerrado</Badge>}
              </button>
            </li>
          ))}
          {list.data?.length === 0 ? <li className="px-2 py-2 text-[15px] text-ink-3">Todavía no hay planes. Crea uno y actívalos en “App del paciente” para ofrecerlos en la app.</li> : null}
        </ul>
      )}
      {requests.data?.length ? (
        <div className="mt-4 rounded-[20px] bg-field p-4">
          <p className="text-sm font-medium">Solicitudes sin primera mensualidad</p>
          <ul className="mt-2 space-y-1.5">
            {requests.data.map((r) => (
              <li key={r.patientId} className="flex items-center justify-between gap-3 text-[15px]">
                <Link to={`/pacientes/${r.patientId}`} className="truncate underline underline-offset-4">
                  {r.firstName} {r.lastName}
                </Link>
                <span className="shrink-0 text-[13px] text-ink-3">
                  {r.planName}
                  {r.origin === "app" ? " · por la app" : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {editing && base ? <PlanModal plan={editing === "nuevo" ? null : editing} base={base} onClose={() => setEditing(null)} /> : null}
    </Card>
  );
}

/** Ficha del paciente: su plan, lo que tiene habilitado y el cobro de mensualidades. */
export function PatientPlan({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const plans = useQuery(trpc.plans.list.queryOptions());
  const membership = useQuery(trpc.plans.membership.queryOptions({ patientId }));
  const [dialog, setDialog] = useState<null | "afiliar" | "cobrar" | "cancelar">(null);
  const [planId, setPlanId] = useState("");
  const [months, setMonths] = useState("1");
  const [reason, setReason] = useState("");
  const close = () => setDialog(null);
  const done = { onSuccess: () => (refresh(), close()) };
  const enroll = useMutation(trpc.plans.enroll.mutationOptions(done));
  const charge = useMutation(trpc.plans.charge.mutationOptions(done));
  const cancel = useMutation(trpc.plans.cancel.mutationOptions(done));
  const active = (plans.data ?? []).filter((p) => p.active);
  const m = membership.data;
  // Sin planes creados y sin afiliación, la tarjeta no aparece.
  if (!m && active.length === 0) return null;
  const mayCharge = can("billing.charge");
  const STATUS = { solicitada: "Sin pagar", activa: "Al día", vencida: "Vencido" } as const;

  return (
    <Card>
      <CardTitle action={m ? <Badge solid={m.status === "activa"}>{STATUS[m.status]}</Badge> : undefined}>Plan de salud</CardTitle>
      {!m ? (
        <>
          <p className="text-[15px] text-ink-3">Este paciente no tiene un plan.</p>
          {mayCharge ? (
            <Button variant="secondary" className="mt-3" onClick={() => (enroll.reset(), setPlanId(active.length === 1 ? active[0]!.id : ""), setDialog("afiliar"))}>
              Afiliar a un plan
            </Button>
          ) : null}
        </>
      ) : (
        <>
          <p className="text-[20px] font-semibold tracking-[-0.02em]">{m.planName}</p>
          <p className="mt-1 text-sm leading-relaxed text-ink-2">
            {m.monthlyPrice ? `${m.monthlyPrice} al mes · ` : ""}
            {m.monthsPaid === 0
              ? m.monthsPending
                ? `Hay ${m.monthsPending} ${m.monthsPending === 1 ? "mensualidad cargada" : "mensualidades cargadas"} en Caja sin pagar.`
                : `Lo solicitó${m.origin === "app" ? " desde la app" : ""}; empieza cuando pague la primera mensualidad.`
              : `${m.monthsPaid} ${m.monthsPaid === 1 ? "mes pagado" : "meses pagados"} · ${m.status === "activa" ? "cubierto hasta el" : "venció el"} ${formatDay(m.paidThrough) ?? ""}${m.monthsPending ? ` · ${m.monthsPending} por pagar en Caja` : ""}`}
          </p>
          <ul className="mt-3 divide-y divide-line">
            {m.benefits.map((b, index) => (
              <li key={index} className="flex items-center gap-3 py-2.5">
                <span className={cn("grid size-7 shrink-0 place-items-center rounded-full", b.unlocked ? "bg-invert text-on-invert" : "bg-field text-ink-3")}>{b.unlocked ? <Check className="size-4" aria-hidden /> : <Lock className="size-3.5" aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", !b.unlocked && "text-ink-3")}>{b.name}</span>
                  <span className="block truncate text-[13px] text-ink-3">
                    {b.detail}
                    {b.unlocked ? "" : m.status === "activa" ? ` · ${waitLabel(b.afterMonths).toLowerCase()}` : " · no disponible sin el plan al día"}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {mayCharge ? (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button onClick={() => (charge.reset(), setMonths("1"), setDialog("cobrar"))}>Cargar mensualidades a Caja</Button>
              <Button variant="secondary" onClick={() => (cancel.reset(), setReason(""), setDialog("cancelar"))}>
                Cancelar plan
              </Button>
            </div>
          ) : null}
          <p className="mt-3 text-[13px] leading-relaxed text-ink-3">Los descuentos y lo incluido se aplican al crear el cobro en Caja: el sistema muestra qué está habilitado, pero no descuenta solo.</p>
        </>
      )}

      {dialog === "afiliar" ? (
        <Modal title="Afiliar a un plan" onClose={close}>
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), planId && enroll.mutate({ patientId, planId }))}>
            <Field label="Plan">
              <Select label="Plan" value={planId} onChange={setPlanId} options={active.map((p) => ({ value: p.id, label: p.name }))} placeholder="Elegir plan" />
            </Field>
            <p className="text-sm leading-relaxed text-ink-2">El plan empieza a contar cuando se paga la primera mensualidad en Caja.</p>
            {enroll.isError ? <Notice>{errorMessage(enroll.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={close}>
                Cancelar
              </Button>
              <Button type="submit" loading={enroll.isPending} disabled={!planId}>
                Afiliar
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
      {dialog === "cobrar" && m ? (
        <Modal title="Cargar mensualidades a Caja" onClose={close}>
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), charge.mutate({ patientId, months: Number(months) || 0 }))}>
            <Field label="Cuántos meses" hint={m.monthlyPrice ? `${m.monthlyPrice} cada mes.` : undefined}>
              <Input value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, "").slice(0, 2))} inputMode="numeric" autoFocus className="tabular" />
            </Field>
            <p className="text-sm leading-relaxed text-ink-2">Se crea un cobro pendiente en Caja. Los meses cuentan para el plan cuando ese cobro quede pagado.</p>
            {charge.isError ? <Notice>{errorMessage(charge.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={close}>
                Cancelar
              </Button>
              <Button type="submit" loading={charge.isPending} disabled={!Number(months)}>
                Crear el cobro
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
      {dialog === "cancelar" ? (
        <Modal title="Cancelar plan" onClose={close}>
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), cancel.mutate({ patientId, reason }))}>
            <p className="text-sm leading-relaxed text-ink-2">El paciente deja de tener el plan y pierde la antigüedad acumulada. Lo ya cobrado en Caja no cambia.</p>
            <Field label="Motivo">
              <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoComplete="off" autoFocus />
            </Field>
            {cancel.isError ? <Notice>{errorMessage(cancel.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={close}>
                Volver
              </Button>
              <Button type="submit" loading={cancel.isPending} disabled={reason.trim().length < 3}>
                Cancelar plan
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </Card>
  );
}
