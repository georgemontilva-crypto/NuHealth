import { ChevronLeft, ChevronRight, FileSignature, Receipt } from "lucide-react";
import { type FormEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { Approval, Me, PatientRequest } from "./api";
import { Badge, Button, Card, Empty, Field, Input, Notice, Sheet, cn, fmt } from "./ui";

type Patient = NonNullable<Me["patient"]>;
type Act = (type: PatientRequest["type"], payload: Record<string, unknown>) => Promise<void>;
const message = (problem: unknown) => (problem instanceof Error ? problem.message : "Algo falló. Intenta de nuevo.");

/** Recuadro para firmar con el dedo. Entrega la firma como imagen, en negro sobre blanco. */
function SignaturePad({ onChange }: { onChange: (image: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const length = useRef(0);
  const [empty, setEmpty] = useState(true);

  const reset = () => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.strokeStyle = "#000000";
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    length.current = 0;
    setEmpty(true);
    onChange(null);
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(reset, []);

  const point = (e: PointerEvent<HTMLCanvasElement>) => {
    const c = canvas.current!;
    const box = c.getBoundingClientRect();
    return { x: ((e.clientX - box.left) / box.width) * c.width, y: ((e.clientY - box.top) / box.height) * c.height };
  };
  const start = (e: PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const { x, y } = point(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const { x, y } = point(e);
    const ctx = canvas.current!.getContext("2d")!;
    ctx.lineTo(x, y);
    ctx.stroke();
    length.current += Math.abs(e.movementX) + Math.abs(e.movementY) + 1;
  };
  const end = () => {
    if (!drawing.current) return;
    drawing.current = false;
    // Un toque o una rayita no cuentan como firma.
    if (length.current < 40) return;
    setEmpty(false);
    onChange(canvas.current!.toDataURL("image/png"));
  };

  return (
    <div>
      <div className="relative overflow-hidden rounded-2xl border-2 border-ink bg-white">
        <canvas ref={canvas} width={640} height={240} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end} className="block h-[150px] w-full touch-none" aria-label="Recuadro para firmar" />
        {empty ? <p className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-neutral-400">Firma aquí con el dedo</p> : null}
      </div>
      <button type="button" onClick={reset} className="mt-2 h-9 rounded-full bg-field px-4 text-sm font-medium">
        Borrar y firmar de nuevo
      </button>
    </div>
  );
}

function Answer({ approval, patient, act, onClose }: { approval: Approval; patient: Patient; act: Act; onClose: () => void }) {
  const consent = approval.kind === "consentimiento";
  const [read, setRead] = useState(false);
  const [name, setName] = useState(`${patient.firstName} ${patient.lastName}`);
  const [signature, setSignature] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | "si" | "no">(null);

  const send = async (accept: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (accept) await act("approval.accept", { approvalId: approval.id, hash: approval.hash, signerName: name.trim(), signature: consent ? signature : null });
      else await act("approval.decline", { approvalId: approval.id, reason });
      setDone(accept ? "si" : "no");
    } catch (problem) {
      setError(message(problem));
    } finally {
      setBusy(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 5) return setError("Escribe tu nombre completo.");
    if (consent && !read) return setError("Marca que leíste el documento.");
    if (consent && !signature) return setError("Falta tu firma.");
    void send(true);
  };

  if (done) {
    return (
      <Sheet title={done === "si" ? (consent ? "Firma enviada" : "Aprobación enviada") : "Respuesta enviada"} onClose={onClose}>
        <p className="text-[15px] leading-relaxed text-ink-2">
          {done === "si" ? "La clínica la registra en uno o dos minutos. Cuando quede guardada la verás aquí como respondida." : "La clínica recibe tu respuesta en uno o dos minutos y se pondrá en contacto contigo."}
        </p>
        <Button className="mt-5" onClick={onClose}>
          Listo
        </Button>
      </Sheet>
    );
  }

  return (
    <Sheet title={approval.title} onClose={onClose}>
      <p className="text-[13px] text-ink-3">
        N.º {String(approval.number).padStart(6, "0")}
        {approval.by ? ` · ${approval.by}` : ""} · {fmt.date(approval.requestedAt)}
      </p>

      {consent ? (
        <div className="mt-3 rounded-2xl bg-field px-4 py-4 text-[15px] leading-relaxed whitespace-pre-wrap">{approval.body}</div>
      ) : approval.charge ? (
        <div className="mt-3 rounded-2xl bg-field px-4 py-2">
          <ul className="divide-y divide-line">
            {approval.charge.items.map((item, index) => (
              <li key={index} className="flex items-baseline justify-between gap-3 py-2.5">
                <span className="min-w-0 text-[15px]">
                  {item.quantity > 1 ? `${item.quantity} × ` : ""}
                  {item.description}
                </span>
                <span className="tabular shrink-0 text-[15px] font-medium">{item.total}</span>
              </li>
            ))}
          </ul>
          <div className="flex items-baseline justify-between gap-3 border-t-2 border-ink py-3">
            <span className="text-[15px] font-semibold">Total</span>
            <span className="tabular text-[20px] font-semibold">{approval.charge.total}</span>
          </div>
        </div>
      ) : null}

      {declining ? (
        <div className="mt-5 space-y-4">
          <Field label={consent ? "¿Por qué no aceptas? (opcional)" : "¿Por qué no lo apruebas? (opcional)"}>
            <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} autoComplete="off" />
          </Field>
          {error ? <Notice>{error}</Notice> : null}
          <Button loading={busy} onClick={() => void send(false)}>
            {consent ? "Enviar que no acepto" : "Enviar que no lo apruebo"}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => (setError(null), setDeclining(false))}>
            Volver
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-5 space-y-4">
          {consent ? (
            <>
              <label className="flex items-start gap-3">
                <input type="checkbox" checked={read} onChange={(e) => (setError(null), setRead(e.target.checked))} className="mt-0.5 size-6 shrink-0 accent-[var(--nh-ink)]" />
                <span className="text-[15px] leading-snug">Leí el documento completo, lo entiendo y pude hacer mis preguntas.</span>
              </label>
              <Field label="Tu nombre completo">
                <Input value={name} onChange={(e) => (setError(null), setName(e.target.value))} maxLength={120} autoComplete="name" />
              </Field>
              <div>
                <p className="mb-1.5 text-sm font-medium text-ink-2">Tu firma</p>
                <SignaturePad onChange={(image) => (setError(null), setSignature(image))} />
              </div>
              <p className="text-[13px] leading-relaxed text-ink-3">Si tienes dudas, no firmes: pregunta primero en la clínica. Puedes retirar tu consentimiento antes del procedimiento.</p>
            </>
          ) : (
            <p className="text-sm leading-relaxed text-ink-2">Al aprobar confirmas que estás de acuerdo con estos conceptos y su total. El pago se hace en la clínica; aquí no se cobra nada.</p>
          )}
          {error ? <Notice>{error}</Notice> : null}
          <Button type="submit" loading={busy}>
            {consent ? "Firmar y enviar" : `Aprobar ${approval.charge?.total ?? ""}`}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => (setError(null), setDeclining(true))}>
            {consent ? "No acepto" : "No lo apruebo"}
          </Button>
        </form>
      )}
    </Sheet>
  );
}

export function Approvals({ me, patient, act, back }: { me: Me; patient: Patient; act: Act; back: () => void }) {
  const [open, setOpen] = useState<Approval | null>(null);
  const list = patient.approvals ?? [];
  const sent = (id: string) => me.requests.some((r) => r.status === "pendiente" && r.payload.approvalId === id);
  const label = (a: Approval) => (sent(a.id) ? "Enviando respuesta" : a.status === "pendiente" ? "Espera tu respuesta" : a.status === "aprobado" ? (a.kind === "consentimiento" ? "Firmado" : "Aprobado") : "No aceptado");

  return (
    <div className="space-y-3">
      <button type="button" onClick={back} className="-ml-1 inline-flex h-9 items-center gap-1 rounded-full pr-3 text-sm font-medium text-ink-2">
        <ChevronLeft className="size-5" aria-hidden />
        Inicio
      </button>
      <header className="px-1">
        <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.035em]">Firmas y cobros</h1>
        <p className="mt-1 text-[15px] text-ink-2">Lo que la clínica te pide firmar o aprobar</p>
      </header>
      {list.length === 0 ? <Empty title="Nada por responder" text="Cuando la clínica te envíe un consentimiento o un cobro, aparece aquí." /> : null}
      {list.map((a) => {
        const waiting = a.status === "pendiente" && !sent(a.id);
        return (
          <button key={a.id} type="button" disabled={!waiting && a.status === "pendiente"} onClick={() => setOpen(a)} className="block w-full text-left">
            <Card className={cn("flex items-center gap-3", waiting && "border-2 border-ink")}>
              <span className={cn("grid size-11 shrink-0 place-items-center rounded-full", waiting ? "bg-invert text-on-invert" : "bg-field text-ink-2")}>
                {a.kind === "consentimiento" ? <FileSignature className="size-5" aria-hidden /> : <Receipt className="size-5" aria-hidden />}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-semibold">{a.title}</p>
                <p className="mt-0.5 truncate text-sm text-ink-2">{a.charge ? a.charge.total : a.by} · {fmt.shortDay(a.respondedAt ?? a.requestedAt)}</p>
                <div className="mt-2">
                  <Badge solid={a.status === "aprobado"}>{label(a)}</Badge>
                </div>
              </div>
              <ChevronRight className="size-5 shrink-0 text-ink-3" aria-hidden />
            </Card>
          </button>
        );
      })}

      {open && open.status === "pendiente" ? <Answer approval={open} patient={patient} act={act} onClose={() => setOpen(null)} /> : null}
      {open && open.status !== "pendiente" ? (
        <Sheet title={open.title} onClose={() => setOpen(null)}>
          <p className="text-[13px] text-ink-3">
            N.º {String(open.number).padStart(6, "0")} · {label(open)} el {open.respondedAt ? fmt.date(open.respondedAt) : ""}
          </p>
          {open.body ? <div className="mt-3 rounded-2xl bg-field px-4 py-4 text-[15px] leading-relaxed whitespace-pre-wrap">{open.body}</div> : null}
          {open.charge ? (
            <div className="mt-3 rounded-2xl bg-field px-4 py-3">
              {open.charge.items.map((item, index) => (
                <p key={index} className="flex justify-between gap-3 py-1 text-[15px]">
                  <span>{item.quantity > 1 ? `${item.quantity} × ` : ""}{item.description}</span>
                  <span className="tabular shrink-0">{item.total}</span>
                </p>
              ))}
              <p className="mt-2 flex justify-between gap-3 border-t border-line pt-2 text-[15px] font-semibold">
                <span>Total</span>
                <span className="tabular">{open.charge.total}</span>
              </p>
              <p className="mt-1 flex justify-between gap-3 text-sm text-ink-2">
                <span>Por pagar</span>
                <span className="tabular">{open.charge.balance}</span>
              </p>
            </div>
          ) : null}
        </Sheet>
      ) : null}
    </div>
  );
}
