import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, Lock, Plus, Printer, Share2, Stethoscope, Trash2, TriangleAlert } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  allergyWarnings,
  DIAGNOSIS_KINDS,
  DIAGNOSIS_KIND_LABELS,
  SEX_LABELS,
  addendumInput,
  bmi,
  consultationInput,
  type ConsultationInput,
  type DiagnosisKind,
  type Vitals,
} from "@nuhealth/shared";
import DiagnosisSearch from "../components/DiagnosisSearch";
import { PatientLab } from "../components/LabOrder";
import { DispenseRecipeButton } from "../components/PharmacyModals";
import RecipePrint from "../components/RecipePrint";
import Select from "../components/Select";
import { Badge, Button, Card, CardTitle, EmptyState, Field, IconButton, Input, Modal, Notice, Spinner, Switch, Textarea } from "../components/ui";
import { errorMessage, queryClient, trpcClient, useTRPC, type Outputs } from "../lib/api";
import { age, formatDateTime, formatDoc, formatLongDate, formatTime, fullName, recordNo } from "../lib/format";
import { usePrintOrShare } from "../lib/print";
import { useCan, useSession } from "../lib/session";

type Consultation = Outputs["consultations"]["get"];

const VITALS: { key: keyof Vitals; label: string; short: string; unit: string }[] = [
  { key: "heartRate", label: "Frecuencia cardíaca", short: "FC", unit: "lpm" },
  { key: "respRate", label: "Frecuencia respiratoria", short: "FR", unit: "rpm" },
  { key: "temperature", label: "Temperatura", short: "Temp.", unit: "°C" },
  { key: "spo2", label: "Saturación de oxígeno", short: "SpO₂", unit: "%" },
  { key: "weightKg", label: "Peso", short: "Peso", unit: "kg" },
  { key: "heightCm", label: "Talla", short: "Talla", unit: "cm" },
];

const KIND_OPTIONS = DIAGNOSIS_KINDS.map((kind) => ({ value: kind, label: DIAGNOSIS_KIND_LABELS[kind] }));

/* ───────────── Borrador en pantalla ───────────── */

interface Draft {
  reason: string;
  illness: string;
  exam: string;
  plan: string;
  indications: string;
  vitals: Record<keyof Vitals, string>;
  diagnoses: { code: string; text: string; kind: DiagnosisKind }[];
  prescription: { drug: string; presentation: string; instructions: string }[];
}

const numberText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));

function toDraft(c: Consultation): Draft {
  const vitals = {} as Record<keyof Vitals, string>;
  for (const key of Object.keys(c.vitals) as (keyof Vitals)[]) vitals[key] = numberText(c.vitals[key]);
  return {
    reason: c.reason,
    illness: c.illness,
    exam: c.exam,
    plan: c.plan,
    indications: c.indications,
    vitals,
    diagnoses: c.diagnoses.map((d) => ({ ...d })),
    prescription: c.prescription.map((p) => ({ ...p })),
  };
}

const parseNumber = (text: string) => (text.trim() === "" ? null : Number(text.trim().replace(",", ".")));

/** Convierte lo escrito en lo que se guarda. Las filas vacías se ignoran. */
function toPayload(draft: Draft): { ok: true; data: ConsultationInput } | { ok: false; message: string } {
  const vitals = {} as Record<keyof Vitals, number | null>;
  for (const key of Object.keys(draft.vitals) as (keyof Vitals)[]) vitals[key] = parseNumber(draft.vitals[key]);
  const parsed = consultationInput.safeParse({
    ...draft,
    vitals,
    diagnoses: draft.diagnoses.filter((d) => d.text.trim() || d.code.trim()),
    prescription: draft.prescription.filter((p) => p.drug.trim() || p.presentation.trim() || p.instructions.trim()),
  });
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, message: parsed.error.issues[0]?.message ?? "Revisa los datos" };
}

/* ───────────── Encabezado común ───────────── */

function PatientStrip({ c }: { c: Consultation }) {
  const years = age(c.patient.birthDate);
  return (
    <>
      <Link
        to={`/pacientes/${c.patient.id}`}
        className="mb-5 inline-flex items-center gap-1 rounded-full py-1 pr-3 text-sm font-medium text-ink-2 transition hover:text-ink"
      >
        <ChevronLeft className="size-[18px]" />
        {fullName(c.patient)}
      </Link>
      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.035em] sm:text-[30px]">Consulta</h1>
            <p className="mt-1 text-[15px] text-ink-2">
              {formatLongDate(c.startedAt)} · {formatTime(c.startedAt)} · {c.doctor.fullName}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Badge solid>{fullName(c.patient)}</Badge>
              <Badge>Historia N.º {recordNo(c.patient.recordNumber)}</Badge>
              <Badge>{formatDoc(c.patient.docType, c.patient.docNumber)}</Badge>
              {years ? <Badge>{years}</Badge> : null}
              {c.patient.sex ? <Badge>{SEX_LABELS[c.patient.sex]}</Badge> : null}
            </div>
          </div>
          <span className="self-start sm:self-center">
            {c.status === "firmada" ? (
              <Badge solid>
                <Lock className="size-3" /> Firmada
              </Badge>
            ) : (
              <Badge>Borrador</Badge>
            )}
          </span>
        </div>
      </Card>
      {c.patient.allergies ? (
        <Card className="border-2 border-ink">
          <div className="flex items-start gap-3">
            <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden />
            <div className="min-w-0">
              <p className="text-[15px] font-semibold">Alergias</p>
              <p className="whitespace-pre-wrap text-[15px] font-medium leading-relaxed">{c.patient.allergies}</p>
            </div>
          </div>
        </Card>
      ) : null}
    </>
  );
}

/* ───────────── Editor (borrador propio) ───────────── */

function NumberInput({ value, onChange, unit, id, label }: { value: string; onChange: (v: string) => void; unit?: string; id?: string; label?: string }) {
  return (
    <span className="relative block">
      <Input
        id={id}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9.,]/g, "").slice(0, 6))}
        inputMode="decimal"
        autoComplete="off"
        className={unit ? "tabular pr-12" : "tabular"}
      />
      {unit ? <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[13px] text-ink-3">{unit}</span> : null}
    </span>
  );
}

function Editor({ c }: { c: Consultation }) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(() => toDraft(c));
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const version = useRef(0);
  const latest = useRef({ draft, dirty });
  latest.current = { draft, dirty };

  const change = (update: (d: Draft) => Draft) => {
    version.current += 1;
    setDirty(true);
    setDraft(update);
  };
  const text = (key: "reason" | "illness" | "exam" | "plan" | "indications") => (e: { target: { value: string } }) =>
    change((d) => ({ ...d, [key]: e.target.value }));

  const save = useMutation(trpc.consultations.save.mutationOptions());
  const sign = useMutation(
    trpc.consultations.sign.mutationOptions({
      onSuccess: async () => {
        latest.current.dirty = false;
        setDirty(false);
        await queryClient.invalidateQueries();
      },
    }),
  );
  const discard = useMutation(
    trpc.consultations.discard.mutationOptions({
      onSuccess: async () => {
        latest.current.dirty = false;
        await queryClient.invalidateQueries();
        navigate(`/pacientes/${c.patient.id}`, { replace: true });
      },
    }),
  );

  const saveNow = (showErrors: boolean) => {
    const payload = toPayload(draft);
    if (!payload.ok) {
      if (showErrors) setError(payload.message);
      return;
    }
    setError(null);
    const savedVersion = version.current;
    save.mutate(
      { id: c.id, data: payload.data },
      {
        onSuccess: () => {
          setSavedAt(new Date());
          if (version.current === savedVersion) setDirty(false);
          // El historial de la ficha muestra el motivo y los diagnósticos: que no quede con lo anterior.
          void queryClient.invalidateQueries(trpc.consultations.list.pathFilter());
        },
      },
    );
  };

  // Guardado automático: un momento después de dejar de escribir.
  useEffect(() => {
    if (!dirty) return;
    const id = setTimeout(() => saveNow(false), 2500);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty]);

  // Al salir de la pantalla con cambios pendientes, se guardan igual.
  useEffect(
    () => () => {
      if (!latest.current.dirty) return;
      const payload = toPayload(latest.current.draft);
      if (!payload.ok) return;
      // Al terminar se refresca lo que ya esté en pantalla (el historial de la ficha, por ejemplo).
      void trpcClient.consultations.save
        .mutate({ id: c.id, data: payload.data })
        .then(() => queryClient.invalidateQueries())
        .catch(() => {});
    },
    [c.id],
  );

  const trySign = () => {
    const payload = toPayload(draft);
    if (!payload.ok) return setError(payload.message);
    if (!payload.data.reason) return setError("Escribe el motivo de consulta antes de firmar.");
    if (payload.data.diagnoses.length === 0) return setError("Agrega al menos un diagnóstico antes de firmar.");
    setError(null);
    setAcknowledged(false);
    setConfirming(true);
  };

  // Alergias: se compara cada medicamento del récipe con lo registrado en la ficha.
  const warnings = allergyWarnings(c.patient.allergies, draft.prescription.map((p) => p.drug));
  const [acknowledged, setAcknowledged] = useState(false);

  const imc = bmi(parseNumber(draft.vitals.weightKg), parseNumber(draft.vitals.heightCm));
  const status = save.isPending ? "Guardando…" : dirty ? "Cambios sin guardar" : savedAt ? `Guardado a las ${formatTime(savedAt)}` : "Borrador";

  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        saveNow(true);
      }}
      className="grid gap-4"
    >
      <Card>
        <CardTitle>Motivo y enfermedad actual</CardTitle>
        <div className="space-y-4">
          <Field label="Motivo de consulta">
            <Input value={draft.reason} onChange={text("reason")} maxLength={500} autoComplete="off" />
          </Field>
          <Field label="Enfermedad actual">
            <Textarea value={draft.illness} onChange={text("illness")} rows={4} />
          </Field>
        </div>
      </Card>

      <Card>
        <CardTitle>Signos vitales</CardTitle>
        <div className="grid grid-cols-2 gap-x-3 gap-y-4 lg:grid-cols-4">
          <Field label="Tensión arterial" className="col-span-2">
            <div className="flex items-center gap-2">
              <NumberInput value={draft.vitals.systolic} onChange={(v) => change((d) => ({ ...d, vitals: { ...d.vitals, systolic: v } }))} />
              <span className="text-lg text-ink-3">/</span>
              <NumberInput
                id="ta-diastolica"
                label="Tensión diastólica"
                value={draft.vitals.diastolic}
                onChange={(v) => change((d) => ({ ...d, vitals: { ...d.vitals, diastolic: v } }))}
                unit="mmHg"
              />
            </div>
          </Field>
          {VITALS.map(({ key, label, unit }) => (
            <Field key={key} label={label}>
              <NumberInput value={draft.vitals[key]} onChange={(v) => change((d) => ({ ...d, vitals: { ...d.vitals, [key]: v } }))} unit={unit} />
            </Field>
          ))}
          <div>
            <p className="mb-1.5 text-[13px] font-medium text-ink-2">Índice de masa corporal</p>
            <p className="tabular flex h-12 items-center rounded-2xl bg-field px-4 text-[15px] text-ink-2">{imc ? `${String(imc).replace(".", ",")} kg/m²` : "—"}</p>
          </div>
        </div>
      </Card>

      <Card>
        <CardTitle>Examen físico</CardTitle>
        <Field label="Hallazgos">
          <Textarea value={draft.exam} onChange={text("exam")} rows={4} />
        </Field>
      </Card>

      <Card>
        <CardTitle>Diagnósticos</CardTitle>
        <ul className="space-y-3">
          {draft.diagnoses.map((d, i) => {
            const set = (patch: Partial<Draft["diagnoses"][number]>) =>
              change((prev) => ({ ...prev, diagnoses: prev.diagnoses.map((row, j) => (j === i ? { ...row, ...patch } : row)) }));
            return (
              <li key={i} className="grid grid-cols-[1fr_auto] gap-2 rounded-2xl bg-field/60 p-2 sm:grid-cols-[7rem_1fr_10rem_auto] sm:bg-transparent sm:p-0">
                <DiagnosisSearch
                  label={`Diagnóstico ${i + 1}`}
                  value={d.text}
                  onText={(text) => set({ text })}
                  onPick={(picked) => set(picked)}
                  className="col-span-2 max-sm:bg-surface sm:order-2 sm:col-span-1"
                  listClassName="col-span-2 sm:order-5 sm:col-span-4"
                />
                <Input
                  aria-label={`Código CIE-10 del diagnóstico ${i + 1}`}
                  placeholder="CIE-10"
                  value={d.code}
                  onChange={(e) => set({ code: e.target.value.toUpperCase() })}
                  maxLength={10}
                  autoCapitalize="characters"
                  className="tabular max-sm:bg-surface sm:order-1"
                />
                <IconButton
                  label={`Quitar diagnóstico ${i + 1}`}
                  onClick={() => change((prev) => ({ ...prev, diagnoses: prev.diagnoses.filter((_, j) => j !== i) }))}
                  className="sm:order-4"
                >
                  <Trash2 className="size-[18px]" />
                </IconButton>
                <Select label={`Tipo del diagnóstico ${i + 1}`} value={d.kind} onChange={(kind) => set({ kind })} options={KIND_OPTIONS} className="col-span-2 max-sm:bg-surface sm:order-3 sm:col-span-1" />
              </li>
            );
          })}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          className={draft.diagnoses.length ? "mt-3" : undefined}
          onClick={() => change((d) => ({ ...d, diagnoses: [...d.diagnoses, { code: "", text: "", kind: "presuntivo" }] }))}
          icon={<Plus className="size-4" />}
        >
          Agregar diagnóstico
        </Button>
      </Card>

      <Card>
        <CardTitle>Plan</CardTitle>
        <Field label="Conducta y estudios solicitados">
          <Textarea value={draft.plan} onChange={text("plan")} rows={3} />
        </Field>
      </Card>

      <Card>
        <CardTitle>Récipe e indicaciones</CardTitle>
        <ul className="space-y-3">
          {draft.prescription.map((p, i) => {
            const set = (patch: Partial<Draft["prescription"][number]>) =>
              change((prev) => ({ ...prev, prescription: prev.prescription.map((row, j) => (j === i ? { ...row, ...patch } : row)) }));
            return (
              <li key={i} className="rounded-2xl bg-field/60 p-3">
                <div className="flex items-center gap-2">
                  <Input aria-label={`Medicamento ${i + 1}`} placeholder="Medicamento" value={p.drug} onChange={(e) => set({ drug: e.target.value })} maxLength={120} className="bg-surface" />
                  <IconButton
                    label={`Quitar medicamento ${i + 1}`}
                    surface
                    onClick={() => change((prev) => ({ ...prev, prescription: prev.prescription.filter((_, j) => j !== i) }))}
                  >
                    <Trash2 className="size-[18px]" />
                  </IconButton>
                </div>
                {warnings
                  .filter((w) => w.drug === p.drug)
                  .slice(0, 1)
                  .map((w) => (
                    <div key={w.match} className="mt-2">
                      <Notice>Alerta de alergia. {w.message}</Notice>
                    </div>
                  ))}
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Input
                    aria-label={`Presentación y cantidad del medicamento ${i + 1}`}
                    placeholder="Presentación y cantidad"
                    value={p.presentation}
                    onChange={(e) => set({ presentation: e.target.value })}
                    maxLength={120}
                    className="bg-surface"
                  />
                  <Input
                    aria-label={`Cómo tomar el medicamento ${i + 1}`}
                    placeholder="Cómo tomarlo"
                    value={p.instructions}
                    onChange={(e) => set({ instructions: e.target.value })}
                    maxLength={300}
                    className="bg-surface"
                  />
                </div>
              </li>
            );
          })}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          className={draft.prescription.length ? "mt-3" : undefined}
          onClick={() => change((d) => ({ ...d, prescription: [...d.prescription, { drug: "", presentation: "", instructions: "" }] }))}
          icon={<Plus className="size-4" />}
        >
          Agregar medicamento
        </Button>
        <p className="mt-2 text-[13px] text-ink-3">Ejemplo: Amoxicilina · 500 mg, 21 cápsulas · 1 cápsula cada 8 horas por 7 días.</p>
        <div className="mt-4">
          <Field label="Indicaciones generales" hint="Reposo, dieta, signos de alarma, cuándo volver.">
            <Textarea value={draft.indications} onChange={text("indications")} rows={3} />
          </Field>
        </div>
      </Card>

      <Card>
        {error ? (
          <div className="mb-4">
            <Notice>{error}</Notice>
          </div>
        ) : null}
        {save.isError ? (
          <div className="mb-4">
            <Notice>No se pudo guardar: {errorMessage(save.error)}</Notice>
          </div>
        ) : null}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <p className="flex-1 text-sm text-ink-2" role="status">
            {status}
          </p>
          <Button variant="ghost" onClick={() => setDiscarding(true)}>
            Descartar
          </Button>
          <Button type="submit" variant="secondary" loading={save.isPending}>
            Guardar borrador
          </Button>
          <Button onClick={trySign} icon={<Lock className="size-4" />}>
            Firmar consulta
          </Button>
        </div>
      </Card>

      {confirming ? (
        <Modal title="Firmar consulta" subtitle="Una vez firmada no se puede modificar ni borrar." onClose={() => setConfirming(false)} size="sm">
          <div className="space-y-4">
            <p className="text-[15px] text-ink-2">Si después hace falta corregir o ampliar algo, se agrega como nota adicional y queda con tu nombre y la fecha.</p>
            {warnings.length > 0 ? (
              <div className="space-y-3 rounded-2xl border-2 border-ink p-4">
                <p className="flex items-center gap-2 text-[15px] font-semibold">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden />
                  Alerta de alergia
                </p>
                <p className="text-sm font-medium">Alergias registradas: {c.patient.allergies}</p>
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {warnings.map((w) => (
                    <li key={w.drug}>{w.message}</li>
                  ))}
                </ul>
                <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
                  <p className="text-sm font-medium">Revisé la alergia y mantengo el récipe</p>
                  <Switch checked={acknowledged} onChange={setAcknowledged} label="Revisé la alergia y mantengo el récipe" />
                </div>
              </div>
            ) : null}
            {sign.isError ? <Notice>{errorMessage(sign.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setConfirming(false)}>
                Seguir editando
              </Button>
              <Button
                loading={sign.isPending}
                disabled={warnings.length > 0 && !acknowledged}
                onClick={() => {
                  const payload = toPayload(draft);
                  if (payload.ok) sign.mutate({ id: c.id, data: payload.data, acknowledgeAllergies: warnings.length > 0 && acknowledged });
                }}
              >
                Firmar
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}

      {discarding ? (
        <Modal title="Descartar borrador" subtitle="Se pierde lo escrito en esta consulta." onClose={() => setDiscarding(false)} size="sm">
          <div className="space-y-4">
            {discard.isError ? <Notice>{errorMessage(discard.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setDiscarding(false)}>
                Conservar
              </Button>
              <Button loading={discard.isPending} onClick={() => discard.mutate({ id: c.id })}>
                Descartar
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </form>
  );
}

/* ───────────── Lectura (firmada, o borrador de otra persona) ───────────── */

function Block({ title, children }: { title: string; children: string }) {
  if (!children) return null;
  return (
    <div>
      <p className="mb-1 text-[13px] font-medium text-ink-3">{title}</p>
      <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{children}</p>
    </div>
  );
}

function ReadView({ c }: { c: Consultation }) {
  const trpc = useTRPC();
  const can = useCan();
  const clinic = useQuery(trpc.clinic.get.queryOptions());
  const [note, setNote] = useState("");
  const [noteError, setNoteError] = useState<string | null>(null);
  const addendum = useMutation(
    trpc.consultations.addAddendum.mutationOptions({
      onSuccess: async () => {
        setNote("");
        await queryClient.invalidateQueries();
      },
    }),
  );

  const printer = usePrintOrShare((pdf) => ({
    blob: pdf.recipePdf(c, clinic.data),
    filename: pdf.pdfName(`Récipe ${fullName(c.patient)}`),
    title: `Récipe de ${fullName(c.patient)}`,
  }));

  const v = c.vitals;
  const imc = bmi(v.weightKg, v.heightCm);
  const n = (x: number) => String(x).replace(".", ",");
  const vitals = [
    v.systolic !== null && v.diastolic !== null ? `TA ${v.systolic}/${v.diastolic} mmHg` : null,
    ...VITALS.map(({ key, short, unit }) => (v[key] !== null ? `${short} ${n(v[key])} ${unit}` : null)),
    imc ? `IMC ${n(imc)}` : null,
  ].filter((x): x is string => x !== null);
  const signed = c.status === "firmada";
  const printable = signed && (c.prescription.length > 0 || c.indications !== "");

  const submitNote = (e: FormEvent) => {
    e.preventDefault();
    const parsed = addendumInput.safeParse({ id: c.id, text: note });
    if (!parsed.success) return setNoteError(parsed.error.issues[0]?.message ?? "Escribe la nota");
    setNoteError(null);
    addendum.mutate(parsed.data);
  };

  return (
    <div className="grid gap-4">
      {!signed ? <Notice>Borrador de {c.doctor.fullName}: todavía no está firmada y puede cambiar.</Notice> : null}

      <Card>
        <div className="space-y-5">
          <Block title="Motivo de consulta">{c.reason}</Block>
          <Block title="Enfermedad actual">{c.illness}</Block>
          {vitals.length ? (
            <div>
              <p className="mb-2 text-[13px] font-medium text-ink-3">Signos vitales</p>
              <div className="flex flex-wrap gap-2">
                {vitals.map((text) => (
                  <Badge key={text}>{text}</Badge>
                ))}
              </div>
            </div>
          ) : null}
          <Block title="Examen físico">{c.exam}</Block>
          {c.diagnoses.length ? (
            <div>
              <p className="mb-2 text-[13px] font-medium text-ink-3">Diagnósticos</p>
              <ul className="space-y-2">
                {c.diagnoses.map((d, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2 text-[15px] font-medium">
                    {d.code ? <Badge solid>{d.code}</Badge> : null}
                    <span>{d.text}</span>
                    <Badge>{DIAGNOSIS_KIND_LABELS[d.kind]}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Block title="Plan">{c.plan}</Block>
        </div>
      </Card>

      {c.prescription.length > 0 || c.indications ? (
        <Card>
          <CardTitle>Récipe e indicaciones</CardTitle>
          <ol className="space-y-3">
            {c.prescription.map((p, i) => (
              <li key={i} className="rounded-2xl bg-field/60 p-3">
                <p className="text-[15px] font-semibold">
                  {i + 1}. {p.drug}
                </p>
                {p.presentation ? <p className="text-sm text-ink-2">{p.presentation}</p> : null}
                {p.instructions ? <p className="mt-1 text-[15px]">{p.instructions}</p> : null}
              </li>
            ))}
          </ol>
          {c.indications ? (
            <div className={c.prescription.length ? "mt-4" : undefined}>
              <Block title="Indicaciones generales">{c.indications}</Block>
            </div>
          ) : null}
          {printable ? (
            <Button
              variant="secondary"
              className="mt-4 !h-[52px] w-full !rounded-2xl !text-[16px]"
              onClick={printer.print}
              icon={printer.share ? <Share2 className="size-[18px]" /> : <Printer className="size-[18px]" />}
            >
              {printer.share ? "Imprimir o compartir récipe" : "Imprimir récipe"}
            </Button>
          ) : null}
          {signed && c.prescription.length > 0 ? (
            <DispenseRecipeButton patient={{ id: c.patient.id, name: fullName(c.patient) }} consultationId={c.id} prescription={c.prescription} />
          ) : null}
        </Card>
      ) : null}

      {signed ? (
        <Card>
          <CardTitle>Notas adicionales</CardTitle>
          {c.addenda.length === 0 ? (
            <p className="text-[15px] text-ink-3">Sin notas adicionales.</p>
          ) : (
            <ul className="space-y-3">
              {c.addenda.map((a) => (
                <li key={a.id} className="rounded-2xl bg-field/60 p-3">
                  <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{a.text}</p>
                  <p className="mt-1 text-[13px] text-ink-3">
                    {a.author} · {formatDateTime(a.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {can("records.edit") ? (
            <form onSubmit={submitNote} noValidate className="mt-4 space-y-3">
              <Field label="Agregar nota" error={noteError ?? undefined} hint="Queda con tu nombre y la fecha. No se puede borrar.">
                <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
              </Field>
              {addendum.isError ? <Notice>{errorMessage(addendum.error)}</Notice> : null}
              <Button type="submit" variant="secondary" loading={addendum.isPending} disabled={!note.trim()}>
                Agregar nota
              </Button>
            </form>
          ) : null}
        </Card>
      ) : null}

      {signed && c.signedAt ? (
        <p className="px-2 text-[13px] text-ink-3">
          Firmada por {c.doctor.fullName} · {formatDateTime(c.signedAt)}
        </p>
      ) : null}

      {printable ? <RecipePrint consultation={c} clinic={clinic.data} /> : null}
    </div>
  );
}

/* ───────────── Página ───────────── */

export default function ConsultationPage() {
  const { id = "" } = useParams();
  const trpc = useTRPC();
  const me = useSession();
  // Sin caché: al volver a entrar siempre se parte de lo último guardado en el servidor.
  const consultation = useQuery(trpc.consultations.get.queryOptions({ id }, { staleTime: 0, gcTime: 0, retry: false }));

  if (consultation.isPending) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (consultation.isError) {
    return (
      <Card>
        <EmptyState
          icon={<Stethoscope className="size-6" />}
          title="No se pudo abrir la consulta"
          text={errorMessage(consultation.error)}
          action={
            <Link to="/pacientes">
              <Button variant="secondary">Volver a pacientes</Button>
            </Link>
          }
        />
      </Card>
    );
  }

  const c = consultation.data;
  const editable = c.status === "borrador" && c.doctor.id === me.id;
  return (
    <div className="grid gap-4">
      <PatientStrip c={c} />
      {editable ? <Editor key={c.id} c={c} /> : <ReadView c={c} />}
      <PatientLab patient={{ id: c.patient.id, name: fullName(c.patient) }} consultationId={c.id} />
    </div>
  );
}
