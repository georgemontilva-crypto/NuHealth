import { Check, ChevronLeft, Lock } from "lucide-react";
import { useState } from "react";
import type { Me, PatientRequest, Plan } from "./api";
import { Badge, Button, Card, Empty, Notice, Sheet, cn, fmt } from "./ui";

type Patient = NonNullable<Me["patient"]>;
type Act = (type: PatientRequest["type"], payload: Record<string, unknown>) => Promise<void>;
const wait = (months: number) => (months <= 0 ? "Desde el primer día" : months === 1 ? "Después de 1 mes pagado" : `Después de ${months} meses pagados`);
const day = (iso: string) => fmt.date(`${iso}T12:00:00`);

/** Planes de salud de la clínica: el del paciente, con lo que ya tiene habilitado, o los que puede solicitar. */
export function Plans({ me, patient, act, back }: { me: Me; patient: Patient; act: Act; back: () => void }) {
  const [open, setOpen] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const mine = patient.membership ?? null;
  const asked = me.requests.some((r) => r.type === "plan.request" && r.status === "pendiente");
  const rejected = me.requests.find((r) => r.type === "plan.request" && r.status === "rechazada" && Date.now() - new Date(r.createdAt).getTime() < 86_400_000);

  const request = async (plan: Plan) => {
    setBusy(true);
    setError(null);
    try {
      await act("plan.request", { planId: plan.id });
      setSent(true);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "No se pudo enviar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <button type="button" onClick={back} className="-ml-1 inline-flex h-9 items-center gap-1 rounded-full pr-3 text-sm font-medium text-ink-2">
        <ChevronLeft className="size-5" aria-hidden />
        Inicio
      </button>
      <header className="px-1">
        <h1 className="text-[30px] font-semibold leading-tight tracking-[-0.035em]">{mine ? "Mi plan" : "Planes de salud"}</h1>
        <p className="mt-1 text-[15px] text-ink-2">{me.clinic.name}</p>
      </header>

      {mine ? (
        <>
          <Card invert={mine.status === "activa"} className={mine.status === "activa" ? undefined : "border-2 border-ink"}>
            <p className="text-[13px] font-medium opacity-70">{mine.status === "activa" ? "Al día" : mine.status === "vencida" ? "Vencido" : "Solicitado"}</p>
            <p className="mt-1 text-[24px] font-semibold leading-tight tracking-[-0.02em]">{mine.planName}</p>
            <p className="mt-2 text-[15px] leading-relaxed opacity-80">
              {mine.status === "solicitada"
                ? "Empieza cuando pagues la primera mensualidad en la caja de la clínica."
                : mine.status === "activa"
                  ? `Cubierto hasta el ${mine.paidThrough ? day(mine.paidThrough) : ""} · ${mine.monthsPaid} ${mine.monthsPaid === 1 ? "mes pagado" : "meses pagados"}`
                  : `Venció el ${mine.paidThrough ? day(mine.paidThrough) : ""}. Paga tu mensualidad en la clínica para volver a usarlo; conservas tus ${mine.monthsPaid} meses de antigüedad.`}
            </p>
          </Card>
          <p className="px-1 pt-2 text-[13px] font-medium text-ink-3">Lo que incluye</p>
          <Card className="divide-y divide-line !py-1">
            {mine.benefits.map((b, index) => {
              const left = b.afterMonths - mine.monthsPaid;
              return (
                <div key={index} className="flex items-center gap-3 py-3">
                  <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", b.unlocked ? "bg-invert text-on-invert" : "bg-field text-ink-3")}>{b.unlocked ? <Check className="size-4" aria-hidden /> : <Lock className="size-4" aria-hidden />}</span>
                  <div className="min-w-0 flex-1">
                    <p className={cn("text-[15px] font-medium", !b.unlocked && "text-ink-2")}>{b.name}</p>
                    <p className="text-[13px] text-ink-3">
                      {b.detail}
                      {b.unlocked ? "" : mine.status === "activa" && left > 0 ? ` · se habilita en ${left} ${left === 1 ? "mes" : "meses"} más` : mine.status === "solicitada" ? ` · ${wait(b.afterMonths).toLowerCase()}` : " · con el plan al día"}
                    </p>
                  </div>
                </div>
              );
            })}
          </Card>
          <Card>
            <p className="text-sm leading-relaxed text-ink-2">Las mensualidades se pagan en la caja de la clínica. Para usar un beneficio, avisa en recepción que tienes el plan; al pedir una cita aquí puedes marcar “Por mi plan”.</p>
          </Card>
        </>
      ) : (
        <>
          {asked ? (
            <Card className="border-2 border-ink">
              <p className="text-[15px] font-medium">Tu solicitud va en camino a la clínica.</p>
            </Card>
          ) : null}
          {rejected ? <Notice>{rejected.message}</Notice> : null}
          {(me.plans ?? []).length === 0 ? <Empty title="Sin planes por ahora" text="Cuando la clínica publique sus planes de salud, aparecen aquí." /> : null}
          {(me.plans ?? []).map((plan) => (
            <button key={plan.id} type="button" onClick={() => (setError(null), setSent(false), setOpen(plan))} className="block w-full text-left">
              <Card>
                <div className="flex items-start justify-between gap-3">
                  <p className="text-[20px] font-semibold leading-tight tracking-[-0.02em]">{plan.name}</p>
                  <Badge solid>{plan.price}</Badge>
                </div>
                {plan.description ? <p className="mt-2 text-sm leading-relaxed text-ink-2">{plan.description}</p> : null}
                <p className="mt-3 text-[13px] text-ink-3">
                  {plan.benefits.length} {plan.benefits.length === 1 ? "beneficio" : "beneficios"} · ver detalle
                </p>
              </Card>
            </button>
          ))}
        </>
      )}

      {open ? (
        <Sheet title={open.name} onClose={() => setOpen(null)}>
          {sent ? (
            <>
              <p className="text-[15px] leading-relaxed text-ink-2">La clínica recibió tu solicitud. El plan empieza cuando pagues la primera mensualidad en la caja de la clínica.</p>
              <Button className="mt-5" onClick={() => setOpen(null)}>
                Listo
              </Button>
            </>
          ) : (
            <>
              <p className="text-[22px] font-semibold tracking-[-0.02em]">{open.price}</p>
              {open.description ? <p className="mt-1 text-sm leading-relaxed text-ink-2">{open.description}</p> : null}
              <ul className="mt-4 divide-y divide-line rounded-2xl bg-field px-4">
                {open.benefits.map((b, index) => (
                  <li key={index} className="py-3">
                    <p className="text-[15px] font-medium">{b.name}</p>
                    <p className="text-[13px] text-ink-2">{b.detail}</p>
                    <p className="text-[13px] text-ink-3">{wait(b.afterMonths)}</p>
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-[13px] leading-relaxed text-ink-3">Algunos beneficios se habilitan después de varios meses pagados. Aquí no se paga: la mensualidad se paga en la clínica, donde también te entregan las condiciones completas.</p>
              <div className="mt-4 space-y-2">
                {error ? <Notice>{error}</Notice> : null}
                <Button loading={busy} disabled={asked} onClick={() => void request(open)}>
                  {asked ? "Solicitud en camino" : "Solicitar este plan"}
                </Button>
              </div>
            </>
          )}
        </Sheet>
      ) : null}
    </div>
  );
}
