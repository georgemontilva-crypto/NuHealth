import { useMutation, useQuery } from "@tanstack/react-query";
import { Ban, Check, ChevronRight, FlaskConical, Plus, Printer, Share2, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import {
  LAB_FLAGS,
  LAB_FLAG_LABELS,
  LAB_ORDER_STATUS_LABELS,
  labOrderInput,
  labTestInput,
  voidLabOrderInput,
  type LabFlag,
} from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { formatDateTime, fullName } from "../lib/format";
import { usePrintOrShare } from "../lib/print";
import { useCan } from "../lib/session";
import PatientPicker, { type PickedPatient } from "./PatientPicker";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, IconButton, Input, Modal, Notice, Spinner, Switch, Textarea, cn } from "./ui";

type Order = Outputs["lab"]["get"];
type Test = Outputs["lab"]["tests"][number];

export const labNo = (n: number) => String(n).padStart(6, "0");
const FLAG_OPTIONS = [{ value: "" as const, label: "Sin marcar" }, ...LAB_FLAGS.map((f) => ({ value: f, label: LAB_FLAG_LABELS[f] }))];

/* ───────────── Catálogo de exámenes ───────────── */

export function LabCatalog({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const list = useQuery(trpc.lab.tests.queryOptions());
  const [editing, setEditing] = useState<Test | null>(null);
  const [form, setForm] = useState({ name: "", unit: "", reference: "" });
  const [error, setError] = useState<string | null>(null);
  const reset = () => {
    setEditing(null);
    setForm({ name: "", unit: "", reference: "" });
  };
  const save = useMutation(
    trpc.lab.saveTest.mutationOptions({
      onSuccess: async () => {
        reset();
        await queryClient.invalidateQueries();
      },
    }),
  );
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = labTestInput.safeParse({ id: editing?.id, ...form, active: editing?.active ?? true });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    save.mutate(parsed.data);
  };

  return (
    <Modal title="Catálogo de exámenes" onClose={onClose}>
      <div className="space-y-4">
        <form onSubmit={submit} noValidate className="space-y-3 rounded-2xl bg-field/60 p-3 sm:p-4">
          <p className="text-[15px] font-semibold">{editing ? "Editar examen" : "Nuevo examen"}</p>
          <Field label="Nombre">
            <Input value={form.name} onChange={set("name")} maxLength={120} autoComplete="off" placeholder="Glicemia" className="bg-surface" />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Unidad">
              <Input value={form.unit} onChange={set("unit")} maxLength={30} autoComplete="off" placeholder="mg/dL" className="bg-surface" />
            </Field>
            <Field label="Valores de referencia">
              <Input value={form.reference} onChange={set("reference")} maxLength={120} autoComplete="off" placeholder="70 – 100" className="bg-surface" />
            </Field>
          </div>
          {error ? <Notice>{error}</Notice> : null}
          {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
          <div className="flex gap-2">
            <Button type="submit" size="sm" loading={save.isPending}>
              {editing ? "Guardar cambios" : "Agregar"}
            </Button>
            {editing ? (
              <Button size="sm" variant="ghost" onClick={reset}>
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
          <p className="text-[15px] text-ink-3">Todavía no hay exámenes. También se puede pedir uno escribiendo su nombre a mano.</p>
        ) : (
          <ul className="divide-y divide-line">
            {list.data.map((t) => (
              <li key={t.id} className="flex items-center gap-3 py-2.5">
                <button
                  type="button"
                  className="min-w-0 flex-1 text-left"
                  title="Editar"
                  onClick={() => {
                    setEditing(t);
                    setForm({ name: t.name, unit: t.unit, reference: t.reference });
                  }}
                >
                  <span className={cn("block truncate text-[15px] font-medium", !t.active && "text-ink-3 line-through")}>{t.name}</span>
                  <span className="block truncate text-[13px] text-ink-3">{[t.unit, t.reference].filter(Boolean).join(" · ") || "Sin unidad ni referencia"}</span>
                </button>
                <Switch
                  checked={t.active}
                  onChange={(active) => save.mutate({ id: t.id, name: t.name, unit: t.unit, reference: t.reference, active })}
                  label={t.active ? `Desactivar ${t.name}` : `Activar ${t.name}`}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}

/* ───────────── Nueva orden ───────────── */

export function NewLabOrder({
  patient: fixedPatient,
  consultationId,
  onClose,
  onCreated,
}: {
  /** Si se abre desde una ficha o consulta, el paciente ya viene dado. */
  patient?: { id: string; name: string };
  consultationId?: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const trpc = useTRPC();
  const tests = useQuery(trpc.lab.tests.queryOptions());
  const [patient, setPatient] = useState<PickedPatient | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [extras, setExtras] = useState<string[]>([]);
  const [extra, setExtra] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const create = useMutation(
    trpc.lab.request.mutationOptions({
      onSuccess: async ({ id }) => {
        await queryClient.invalidateQueries();
        onCreated(id);
      },
    }),
  );
  const active = (tests.data ?? []).filter((t) => t.active);
  const toggle = (id: string) => setChosen((list) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]));
  const addExtra = () => {
    const name = extra.trim();
    if (name.length < 2) return;
    setExtras((list) => (list.includes(name) ? list : [...list, name]));
    setExtra("");
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const pending = extra.trim().length >= 2 && !extras.includes(extra.trim()) ? [extra.trim()] : [];
    const items = [
      ...active.filter((t) => chosen.includes(t.id)).map((t) => ({ testId: t.id, name: t.name })),
      ...[...extras, ...pending].map((name) => ({ testId: null, name })),
    ];
    const parsed = labOrderInput.safeParse({ patientId: fixedPatient?.id ?? patient?.id ?? "", consultationId, items, notes });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    create.mutate(parsed.data);
  };

  return (
    <Modal title="Solicitar exámenes" subtitle={fixedPatient?.name} onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        {fixedPatient ? null : (
          <Field label="Paciente">
            <PatientPicker value={patient} onChange={setPatient} />
          </Field>
        )}

        <div>
          <p className="mb-2 text-[13px] font-medium text-ink-2">Exámenes</p>
          {active.length ? (
            <div className="flex flex-wrap gap-2">
              {active.map((t) => {
                const on = chosen.includes(t.id);
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(t.id)}
                    className={cn(
                      "inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 py-2 text-left text-sm font-medium transition",
                      on ? "bg-invert text-on-invert" : "bg-field text-ink-2 hover:text-ink",
                    )}
                  >
                    {on ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
                    {t.name}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-sm text-ink-3">El catálogo está vacío: escribe abajo los exámenes que necesitas.</p>
          )}
          {extras.length ? (
            <ul className="mt-2 flex flex-wrap gap-2">
              {extras.map((name) => (
                <li key={name} className="inline-flex min-h-10 items-center gap-1 rounded-full bg-invert py-1 pl-3.5 pr-1 text-sm font-medium text-on-invert">
                  {name}
                  <button
                    type="button"
                    aria-label={`Quitar ${name}`}
                    onClick={() => setExtras((list) => list.filter((x) => x !== name))}
                    className="grid size-8 place-items-center rounded-full opacity-70 hover:opacity-100"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="mt-3 flex items-center gap-2">
            <Input
              aria-label="Otro examen"
              placeholder="Otro examen que no está en la lista"
              value={extra}
              onChange={(e) => setExtra(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addExtra();
                }
              }}
              maxLength={120}
              autoComplete="off"
            />
            <IconButton label="Agregar examen" onClick={addExtra}>
              <Plus className="size-[18px]" />
            </IconButton>
          </div>
        </div>

        <Field label="Indicación para el laboratorio">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Opcional: dato clínico, ayuno, urgencia…" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {create.isError ? <Notice>{errorMessage(create.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={create.isPending}>
            Crear orden
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Orden: cargar resultados o leer el informe ───────────── */

function ResultsEditor({ order }: { order: Order }) {
  const trpc = useTRPC();
  const [rows, setRows] = useState(() => order.items.map((i) => ({ itemId: i.id, result: i.result, flag: (i.flag ?? "") as LabFlag | "" })));
  const [labNotes, setLabNotes] = useState(order.labNotes);
  const [saved, setSaved] = useState(false);
  const payload = () => ({ id: order.id, results: rows.map((r) => ({ itemId: r.itemId, result: r.result, flag: r.flag || null })), labNotes });
  const save = useMutation(trpc.lab.saveResults.mutationOptions({ onSuccess: () => setSaved(true) }));
  const validate = useMutation(trpc.lab.validate.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const setRow = (i: number, patch: Partial<(typeof rows)[number]>) => {
    setSaved(false);
    // Un aviso de "faltan resultados" deja de ser cierto en cuanto se escribe.
    if (validate.isError) validate.reset();
    setRows((list) => list.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(payload());
      }}
    >
      <ul className="space-y-3">
        {order.items.map((item, i) => (
          <li key={item.id} className="rounded-2xl bg-field/60 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <p className="text-[15px] font-semibold">{item.name}</p>
              {item.reference ? (
                <p className="text-[13px] text-ink-2">
                  Referencia: {item.reference} {item.unit}
                </p>
              ) : null}
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-[1fr_11rem]">
              <span className="relative block">
                <Input
                  aria-label={`Resultado de ${item.name}`}
                  placeholder="Resultado"
                  value={rows[i]?.result ?? ""}
                  onChange={(e) => setRow(i, { result: e.target.value })}
                  maxLength={200}
                  autoComplete="off"
                  className={cn("bg-surface", item.unit && "pr-20")}
                />
                {item.unit ? <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[13px] text-ink-3">{item.unit}</span> : null}
              </span>
              <Select label={`Valoración de ${item.name}`} value={rows[i]?.flag ?? ""} onChange={(flag) => setRow(i, { flag })} options={FLAG_OPTIONS} className="bg-surface" />
            </div>
          </li>
        ))}
      </ul>
      <Field label="Observaciones del laboratorio">
        <Textarea
          value={labNotes}
          onChange={(e) => {
            setSaved(false);
            setLabNotes(e.target.value);
          }}
          rows={2}
          placeholder="Opcional"
        />
      </Field>
      {save.isError ? <Notice>{errorMessage(save.error)}</Notice> : null}
      {validate.isError ? <Notice>{errorMessage(validate.error)}</Notice> : null}
      <p className="text-[13px] text-ink-3" role="status">
        {saved ? "Resultados guardados. Falta validar para que el médico los vea como definitivos." : "Al validar, el informe queda con tu nombre y ya no se puede cambiar."}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="submit" variant="secondary" loading={save.isPending}>
          Guardar
        </Button>
        <Button onClick={() => validate.mutate(payload())} loading={validate.isPending} icon={<Check className="size-4" />}>
          Validar e informar
        </Button>
      </div>
    </form>
  );
}

export function LabOrderModal({ id, onClose }: { id: string; onClose: () => void }) {
  const trpc = useTRPC();
  const can = useCan();
  const order = useQuery(trpc.lab.get.queryOptions({ id }));
  const clinic = useQuery(trpc.clinic.get.queryOptions());
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const voidOrder = useMutation(
    trpc.lab.void.mutationOptions({
      onSuccess: async () => {
        setVoiding(false);
        await queryClient.invalidateQueries();
      },
    }),
  );
  const printer = usePrintOrShare(
    (pdf) => {
      const o = order.data!;
      return {
        blob: pdf.labReportPdf(o, clinic.data),
        filename: pdf.pdfName(`Laboratorio ${labNo(o.number)} ${fullName(o.patient)}`),
        title: `Informe de laboratorio N.º ${labNo(o.number)}`,
      };
    },
    { pdfAlways: true },
  );

  if (order.isPending) {
    return (
      <Modal title="Orden de laboratorio" onClose={onClose}>
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      </Modal>
    );
  }
  if (order.isError) {
    return (
      <Modal title="Orden de laboratorio" onClose={onClose} size="sm">
        <Notice>{errorMessage(order.error)}</Notice>
      </Modal>
    );
  }

  const o = order.data;
  const pending = o.status === "solicitada";
  const submitVoid = (e: FormEvent) => {
    e.preventDefault();
    const parsed = voidLabOrderInput.safeParse({ id: o.id, reason });
    if (!parsed.success) return setReasonError(parsed.error.issues[0]?.message ?? "Explica el motivo");
    setReasonError(null);
    voidOrder.mutate(parsed.data);
  };

  return (
    <Modal title={`Laboratorio N.º ${labNo(o.number)}`} subtitle={`${fullName(o.patient)} · ${formatDateTime(o.createdAt)}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge solid={o.status === "lista"}>{LAB_ORDER_STATUS_LABELS[o.status]}</Badge>
          {o.requestedByName ? <span className="text-sm text-ink-2">Solicitada por {o.requestedByName}</span> : null}
        </div>
        {o.notes ? <p className="whitespace-pre-wrap rounded-2xl bg-field/60 px-4 py-3 text-[15px]">{o.notes}</p> : null}
        {o.status === "anulada" ? <Notice>Anulada: {o.voidReason}</Notice> : null}

        {pending && can("lab.result") && !voiding ? (
          <ResultsEditor key={o.id} order={o} />
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {o.items.map((item) => {
                const flagged = item.flag && item.flag !== "normal";
                return (
                  <li key={item.id} className="flex items-start gap-3 py-2.5">
                    <span className="min-w-0 flex-1">
                      <span className="block text-[15px] font-medium">{item.name}</span>
                      {item.reference ? (
                        <span className="block text-[13px] text-ink-3">
                          Referencia: {item.reference} {item.unit}
                        </span>
                      ) : null}
                    </span>
                    {o.status === "lista" && !o.resultsHidden ? (
                      <span className="shrink-0 text-right">
                        <span className={cn("tabular block text-[15px]", flagged ? "font-bold" : "font-medium")}>
                          {item.result} {item.unit}
                        </span>
                        {item.flag ? <Badge solid={Boolean(flagged)}>{LAB_FLAG_LABELS[item.flag]}</Badge> : null}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {o.resultsHidden && o.status === "lista" ? <p className="text-sm text-ink-2">Los resultados están listos. Tu rol no tiene acceso a verlos.</p> : null}
            {pending ? <p className="text-sm text-ink-2">Esperando resultados del laboratorio.</p> : null}
            {o.labNotes ? (
              <div>
                <p className="mb-1 text-[13px] font-medium text-ink-3">Observaciones del laboratorio</p>
                <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{o.labNotes}</p>
              </div>
            ) : null}
            {o.status === "lista" && o.resulter && o.resultedAt ? (
              <p className="text-[13px] text-ink-3">
                Validado por {o.resulter.fullName} · {formatDateTime(o.resultedAt)}
              </p>
            ) : null}
            {o.status === "lista" && !o.resultsHidden ? (
              <Button
                variant="secondary"
                className="!h-[52px] w-full !rounded-2xl !text-[16px]"
                onClick={printer.print}
                icon={printer.share ? <Share2 className="size-[18px]" /> : <Printer className="size-[18px]" />}
              >
                {printer.share ? "Imprimir o compartir informe" : "Abrir informe en PDF"}
              </Button>
            ) : null}
          </>
        )}

        {pending && can("lab.request") ? (
          voiding ? (
            <form onSubmit={submitVoid} noValidate className="space-y-3">
              <Field label="Motivo de la anulación" error={reasonError ?? undefined}>
                <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
              </Field>
              {voidOrder.isError ? <Notice>{errorMessage(voidOrder.error)}</Notice> : null}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="secondary" onClick={() => setVoiding(false)}>
                  No anular
                </Button>
                <Button type="submit" loading={voidOrder.isPending}>
                  Anular orden
                </Button>
              </div>
            </form>
          ) : (
            <Button variant="ghost" className="w-full" onClick={() => setVoiding(true)} icon={<Ban className="size-4" />}>
              Anular orden
            </Button>
          )
        ) : null}
      </div>
    </Modal>
  );
}

/* ───────────── Tarjeta para la ficha del paciente y la consulta ───────────── */

export function PatientLab({ patient, consultationId }: { patient: { id: string; name: string }; consultationId?: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("lab.view");
  const list = useQuery(trpc.lab.orders.queryOptions({ patientId: patient.id }, { enabled: allowed }));
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  if (!allowed) return null;

  return (
    <Card>
      <CardTitle
        action={
          can("lab.request") ? (
            <Button size="sm" variant="secondary" onClick={() => setCreating(true)} icon={<FlaskConical className="size-4" />}>
              Solicitar
            </Button>
          ) : undefined
        }
      >
        Laboratorio
      </CardTitle>
      {list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Sin órdenes de laboratorio.</p>
      ) : (
        <ul className="-mx-2">
          {list.data.slice(0, 8).map((o) => (
            <li key={o.id} className="border-b border-line last:border-0">
              <button type="button" onClick={() => setOpen(o.id)} className="flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", o.status === "anulada" && "text-ink-3 line-through")}>{o.tests.join(" · ")}</span>
                  <span className="tabular block truncate text-[13px] text-ink-3">
                    N.º {labNo(o.number)} · {formatDateTime(o.createdAt)}
                  </span>
                </span>
                <Badge solid={o.status === "lista"}>{LAB_ORDER_STATUS_LABELS[o.status]}</Badge>
                <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {creating ? (
        <NewLabOrder
          patient={patient}
          consultationId={consultationId}
          onClose={() => setCreating(false)}
          onCreated={() => setCreating(false)}
        />
      ) : null}
      {open ? <LabOrderModal id={open} onClose={() => setOpen(null)} /> : null}
    </Card>
  );
}
