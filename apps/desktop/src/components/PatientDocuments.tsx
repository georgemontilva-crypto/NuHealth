import { useMutation, useQuery } from "@tanstack/react-query";
import { FileSignature, FileText, Paperclip, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import {
  CERTIFICATE_KINDS,
  CERTIFICATE_KIND_LABELS,
  CLINICAL_DOCUMENT_KINDS,
  DOCUMENT_KINDS,
  DOCUMENT_KIND_LABELS,
  MAX_DOCUMENT_BYTES,
  certificateInput,
  certificateTemplate,
  documentMetaInput,
  type CertificateKind,
  type DocumentKind,
} from "@nuhealth/shared";
import { errorMessage, openDocument, queryClient, trpcClient, uploadDocument, useTRPC } from "../lib/api";
import { formatBytes, formatDateTime, formatDoc, fullName } from "../lib/format";
import { sharesInsteadOfPrinting } from "../lib/print";
import { useCan, useSession } from "../lib/session";
import DatePicker, { todayIso } from "./DatePicker";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, IconButton, Input, Modal, Notice, Spinner, Textarea, cn } from "./ui";

interface PatientRef {
  id: string;
  firstName: string;
  lastName: string;
  docType: Parameters<typeof formatDoc>[0];
  docNumber: string | null;
}

/** Abre en PDF un documento emitido. El módulo del PDF se carga solo cuando hace falta. */
async function openCertificate(id: string) {
  const [certificate, clinic, pdf] = await Promise.all([trpcClient.certificates.get.query({ id }), trpcClient.clinic.get.query(), import("../lib/pdf")]);
  const title = `${certificate.title} ${fullName(certificate.patient)}`;
  pdf.deliverPdf(pdf.certificatePdf(certificate, clinic), pdf.pdfName(title), title, sharesInsteadOfPrinting());
}

/* ───────────── Anular (adjunto o documento emitido) ───────────── */

function VoidModal({ title, onClose, onConfirm, saving, error }: { title: string; onClose: () => void; onConfirm: (reason: string) => void; saving: boolean; error: string | null }) {
  const [reason, setReason] = useState("");
  return (
    <Modal title="Anular documento" subtitle={`“${title}” queda marcado como anulado. No se borra.`} onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onConfirm(reason);
        }}
        className="space-y-4"
      >
        <Field label="Motivo">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={200} autoComplete="off" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={saving} disabled={reason.trim().length < 3}>
            Anular
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Adjuntar un archivo ───────────── */

function AttachModal({ patientId, onClose }: { patientId: string; onClose: () => void }) {
  const can = useCan();
  const input = useRef<HTMLInputElement>(null);
  const kinds = DOCUMENT_KINDS.filter((k) => can("records.view") || !CLINICAL_DOCUMENT_KINDS.includes(k));
  const [kind, setKind] = useState<DocumentKind>("consentimiento");
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: (args: { meta: { patientId: string; kind: string; title: string; notes: string }; file: File }) => uploadDocument(args.meta, args.file),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!file) return setError("Elige el archivo: un PDF o una foto.");
    if (file.size > MAX_DOCUMENT_BYTES) return setError(`El archivo pesa ${formatBytes(file.size)}. El máximo es ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB.`);
    const parsed = documentMetaInput.safeParse({ patientId, kind, title, notes, fileName: file.name });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    setError(null);
    upload.mutate({ meta: { patientId, kind, title: parsed.data.title, notes: parsed.data.notes }, file });
  };

  return (
    <Modal title="Adjuntar documento" subtitle="Un PDF o una foto: consentimiento firmado, estudio, identificación." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Tipo">
          <Select label="Tipo de documento" value={kind} onChange={setKind} options={kinds.map((k) => ({ value: k, label: DOCUMENT_KIND_LABELS[k] }))} />
        </Field>
        <Field label="Título">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} autoComplete="off" placeholder="Consentimiento de endoscopia" />
        </Field>
        <div>
          <p className="mb-1.5 text-[13px] font-medium text-ink-2">Archivo</p>
          <input
            ref={input}
            type="file"
            accept="application/pdf,image/jpeg,image/png,image/webp"
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const picked = e.target.files?.[0] ?? null;
              setFile(picked);
              if (picked && !title.trim()) setTitle(picked.name.replace(/\.[^.]+$/, "").slice(0, 120));
            }}
          />
          <button
            type="button"
            onClick={() => input.current?.click()}
            className="flex w-full items-center gap-3 rounded-2xl bg-field px-4 py-3 text-left transition hover:bg-line"
          >
            <Paperclip className="size-[18px] shrink-0 text-ink-2" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className={cn("block truncate text-[15px]", file ? "font-medium" : "text-ink-3")}>{file ? file.name : "Elegir archivo o tomar foto"}</span>
              {file ? <span className="block text-[13px] text-ink-3">{formatBytes(file.size)}</span> : null}
            </span>
          </button>
        </div>
        <Field label="Nota">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={500} placeholder="Opcional" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        {upload.isError ? <Notice>{upload.error instanceof Error ? upload.error.message : "No se pudo adjuntar el documento."}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={upload.isPending}>
            Adjuntar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Emitir constancia, reposo, referencia, informe o consentimiento ───────────── */

function IssueModal({ patient, onClose }: { patient: PatientRef; onClose: () => void }) {
  const trpc = useTRPC();
  const me = useSession();
  const [kind, setKind] = useState<CertificateKind>("constancia");
  const [restFrom, setRestFrom] = useState(todayIso());
  const [restDays, setRestDays] = useState("3");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // La plantilla se vuelve a llenar al cambiar el tipo o los días, mientras nadie haya escrito encima.
  useEffect(() => {
    if (touched) return;
    const template = certificateTemplate(kind, {
      patient: fullName(patient),
      document: formatDoc(patient.docType, patient.docNumber),
      doctor: me.fullName,
      today: todayIso(),
      restFrom,
      restDays: Number(restDays) || 1,
    });
    setTitle(template.title);
    setBody(template.body);
  }, [kind, restFrom, restDays, touched, patient, me.fullName]);

  const issue = useMutation(
    trpc.certificates.issue.mutationOptions({
      onSuccess: async (created) => {
        await queryClient.invalidateQueries();
        onClose();
        void openCertificate(created.id);
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = certificateInput.safeParse({ patientId: patient.id, kind, title, body, restFrom: kind === "reposo" ? restFrom : null, restDays: kind === "reposo" ? Number(restDays) || 0 : null });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
    if (/\[[^\]\n]{2,60}\]/.test(body)) return setError("Falta completar lo que está entre corchetes.");
    setError(null);
    issue.mutate(parsed.data);
  };

  return (
    <Modal title="Emitir documento" subtitle="Sale con tu nombre y matrícula. Una vez emitido no se modifica: si hay un error, se anula y se emite otro." onClose={onClose}>
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Tipo">
          <Select
            label="Tipo de documento"
            value={kind}
            onChange={(next) => {
              setKind(next);
              setTouched(false);
            }}
            options={CERTIFICATE_KINDS.map((k) => ({ value: k, label: CERTIFICATE_KIND_LABELS[k] }))}
          />
        </Field>
        {kind === "reposo" ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Desde">
              <DatePicker label="Inicio del reposo" value={restFrom} onChange={setRestFrom} />
            </Field>
            <Field label="Días">
              <Input value={restDays} onChange={(e) => setRestDays(e.target.value.replace(/\D/g, "").slice(0, 3))} inputMode="numeric" autoComplete="off" className="tabular" />
            </Field>
          </div>
        ) : null}
        <Field label="Título">
          <Input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTouched(true);
            }}
            maxLength={120}
            autoComplete="off"
          />
        </Field>
        <Field label="Contenido" hint="Completa lo que está entre corchetes.">
          <Textarea
            value={body}
            onChange={(e) => {
              setBody(e.target.value);
              setTouched(true);
            }}
            rows={10}
            maxLength={8000}
          />
        </Field>
        {kind === "consentimiento" ? (
          <p className="text-[13px] leading-relaxed text-ink-3">Se imprime con espacio para la firma del paciente o su representante. Una vez firmado, adjunta la foto o el escaneo en Documentos.</p>
        ) : null}
        {error ? <Notice>{error}</Notice> : null}
        {issue.isError ? <Notice>{errorMessage(issue.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={issue.isPending}>
            Emitir e imprimir
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ───────────── Tarjetas de la ficha ───────────── */

/** Documentos que la clínica emite al paciente. Solo para quien ve la historia. */
export function PatientCertificates({ patient }: { patient: PatientRef }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("records.view");
  const list = useQuery(trpc.certificates.list.queryOptions({ patientId: patient.id }, { enabled: allowed }));
  const [issuing, setIssuing] = useState(false);
  const [voiding, setVoiding] = useState<{ id: string; title: string } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const voidIt = useMutation(
    trpc.certificates.void.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        setVoiding(null);
      },
    }),
  );
  if (!allowed) return null;

  const open = async (id: string) => {
    setOpening(id);
    try {
      await openCertificate(id);
    } finally {
      setOpening(null);
    }
  };

  return (
    <Card>
      <CardTitle
        action={
          can("records.edit") ? (
            <Button variant="secondary" size="sm" onClick={() => setIssuing(true)} icon={<Plus className="size-4" />}>
              Emitir
            </Button>
          ) : undefined
        }
      >
        Constancias y reposos
      </CardTitle>
      {list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Sin documentos emitidos. Aquí salen constancias, reposos, referencias, informes y consentimientos.</p>
      ) : (
        <ul className="-mx-2">
          {list.data.map((c) => (
            <li key={c.id} className="flex items-center gap-1 border-b border-line last:border-0">
              <button type="button" onClick={() => open(c.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">{opening === c.id ? <Spinner className="size-4" /> : <FileSignature className="size-[18px]" aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", c.voidedAt && "text-ink-3 line-through")}>{c.title}</span>
                  <span className="tabular block truncate text-[13px] text-ink-3">
                    N.º {String(c.number).padStart(6, "0")} · {formatDateTime(c.createdAt)} · {c.doctorName}
                  </span>
                </span>
                {c.voidedAt ? <Badge>Anulado</Badge> : null}
              </button>
              {!c.voidedAt && can("records.edit") ? (
                <IconButton label={`Anular ${c.title}`} onClick={() => setVoiding({ id: c.id, title: c.title })} className="size-9 bg-transparent">
                  <Trash2 className="size-4" />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {issuing ? <IssueModal patient={patient} onClose={() => setIssuing(false)} /> : null}
      {voiding ? (
        <VoidModal
          title={voiding.title}
          onClose={() => {
            setVoiding(null);
            voidIt.reset();
          }}
          saving={voidIt.isPending}
          error={voidIt.isError ? errorMessage(voidIt.error) : null}
          onConfirm={(reason) => voidIt.mutate({ id: voiding.id, reason })}
        />
      ) : null}
    </Card>
  );
}

/** Archivos adjuntos a la ficha. */
export function PatientAttachments({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("documents.view");
  const list = useQuery(trpc.documents.list.queryOptions({ patientId }, { enabled: allowed }));
  const [attaching, setAttaching] = useState(false);
  const [voiding, setVoiding] = useState<{ id: string; title: string } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const voidIt = useMutation(
    trpc.documents.void.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        setVoiding(null);
      },
    }),
  );
  if (!allowed) return null;

  const open = async (id: string, title: string) => {
    setOpening(id);
    setError(null);
    try {
      await openDocument(id, title);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo abrir el documento.");
    } finally {
      setOpening(null);
    }
  };

  return (
    <Card>
      <CardTitle
        action={
          can("documents.add") ? (
            <Button variant="secondary" size="sm" onClick={() => setAttaching(true)} icon={<Paperclip className="size-4" />}>
              Adjuntar
            </Button>
          ) : undefined
        }
      >
        Documentos
      </CardTitle>
      {error ? (
        <div className="mb-3">
          <Notice>{error}</Notice>
        </div>
      ) : null}
      {list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Sin documentos adjuntos. Aquí van los consentimientos firmados, estudios e identificación.</p>
      ) : (
        <ul className="-mx-2">
          {list.data.map((d) => (
            <li key={d.id} className="flex items-center gap-1 border-b border-line last:border-0">
              <button type="button" onClick={() => open(d.id, d.title)} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">{opening === d.id ? <Spinner className="size-4" /> : <FileText className="size-[18px]" aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[15px] font-medium", d.voidedAt && "text-ink-3 line-through")}>{d.title}</span>
                  <span className="block truncate text-[13px] text-ink-3">
                    {DOCUMENT_KIND_LABELS[d.kind]} · {formatDateTime(d.createdAt)} · {formatBytes(d.sizeBytes)}
                    {d.voidedAt && d.voidReason ? ` · anulado: ${d.voidReason}` : ""}
                  </span>
                </span>
                {d.voidedAt ? <Badge>Anulado</Badge> : null}
              </button>
              {!d.voidedAt && can("documents.add") ? (
                <IconButton label={`Anular ${d.title}`} onClick={() => setVoiding({ id: d.id, title: d.title })} className="size-9 bg-transparent">
                  <Trash2 className="size-4" />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {attaching ? <AttachModal patientId={patientId} onClose={() => setAttaching(false)} /> : null}
      {voiding ? (
        <VoidModal
          title={voiding.title}
          onClose={() => {
            setVoiding(null);
            voidIt.reset();
          }}
          saving={voidIt.isPending}
          error={voidIt.isError ? errorMessage(voidIt.error) : null}
          onConfirm={(reason) => voidIt.mutate({ id: voiding.id, reason })}
        />
      ) : null}
    </Card>
  );
}
