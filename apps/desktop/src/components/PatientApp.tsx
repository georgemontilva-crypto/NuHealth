import { portalSettingsInput } from "@nuhealth/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { FileSignature, MapPin, Phone, Receipt, RefreshCw, ShieldCheck, Siren, Smartphone, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link } from "react-router";
import { errorMessage, queryClient, useTRPC } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useCan } from "../lib/session";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, IconButton, Input, Modal, Notice, Spinner, Switch, cn } from "./ui";

const DAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"];
const ACCESS_LABELS = { sin_acceso: "Sin acceso", invitado: "Código entregado", codigo_vencido: "Código vencido", activo: "App activa", revocado: "Acceso retirado" } as const;

function Toggle({ label, text, checked, onChange }: { label: string; text: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p className="text-[15px] font-medium">{label}</p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-2">{text}</p>
      </div>
      <Switch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

/** Ajustes: enlace de la clínica con el servicio de la app del paciente. */
export function PatientAppCard() {
  const trpc = useTRPC();
  const settings = useQuery(trpc.portal.settings.queryOptions());
  const [form, setForm] = useState<null | { enabled: boolean; url: string; key: string; emergencyPhone: string; ambulance: boolean; plans: boolean; autoInvite: boolean; booking: { enabled: boolean; allowVirtual: boolean; days: number[]; from: string; to: string; slotMinutes: number; daysAhead: number } }>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (settings.data && !form) {
      const { enabled, url, emergencyPhone, ambulance, plans, autoInvite, booking } = settings.data;
      setForm({ enabled, url, key: "", emergencyPhone, ambulance, plans, autoInvite, booking });
    }
  }, [settings.data, form]);

  const refresh = () => queryClient.invalidateQueries();
  const save = useMutation(trpc.portal.save.mutationOptions({ onSuccess: refresh }));
  const sync = useMutation(trpc.portal.syncNow.mutationOptions({ onSuccess: refresh }));
  const data = settings.data;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    const parsed = portalSettingsInput.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
      return;
    }
    setError(null);
    save.mutate(parsed.data, { onSuccess: () => setForm((f) => (f ? { ...f, key: "" } : f)) });
  };
  const patch = (changes: Partial<NonNullable<typeof form>>) => {
    save.reset();
    setForm((f) => (f ? { ...f, ...changes } : f));
  };
  const book = (changes: Partial<NonNullable<typeof form>["booking"]>) => {
    save.reset();
    setForm((f) => (f ? { ...f, booking: { ...f.booking, ...changes } } : f));
  };

  return (
    <Card>
      <CardTitle action={data ? <Badge solid={data.enabled}>{data.enabled ? "Activada" : "Desactivada"}</Badge> : undefined}>App del paciente</CardTitle>
      {settings.isPending || !form ? (
        <div className="grid place-items-center py-8">{settings.isError ? <Notice>{errorMessage(settings.error)}</Notice> : <Spinner />}</div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-5">
          <p className="text-sm leading-relaxed text-ink-2">
            Los pacientes ven sus resultados y piden citas desde su teléfono. La app vive en un servicio aparte en internet: este sistema le envía solo los datos de quienes tienen la app activa, y
            sigue funcionando igual si se cae el internet.
          </p>
          <Toggle label="Activar la app del paciente" text="Mientras esté desactivada, nada sale de la clínica." checked={form.enabled} onChange={(enabled) => patch({ enabled })} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Dirección del servicio">
              <Input value={form.url} onChange={(e) => patch({ url: e.target.value })} placeholder="https://pacientes.miclinica.com" autoComplete="off" inputMode="url" />
            </Field>
            <Field label="Clave de enlace" hint={data?.hasKey ? "Ya hay una clave guardada. Escribe otra solo para cambiarla." : "La misma que tiene configurada el servicio."}>
              <Input type="password" value={form.key} onChange={(e) => patch({ key: e.target.value })} placeholder={data?.hasKey ? "••••••••••••" : "Pega la clave"} autoComplete="off" />
            </Field>
            <Field label="Teléfono de emergencias" hint="El que marca la app con el botón de emergencia.">
              <Input value={form.emergencyPhone} onChange={(e) => patch({ emergencyPhone: e.target.value })} placeholder="Ambulancia o emergencias de la clínica" autoComplete="off" inputMode="tel" />
            </Field>
          </div>

          <Toggle
            label="Dar acceso al registrar al paciente"
            text="Cada paciente nuevo sale del registro con su código de activación en pantalla, sin pasos extra. Si dejó un correo, también puede crear su cuenta él mismo desde la app."
            checked={form.autoInvite}
            onChange={(autoInvite) => patch({ autoInvite })}
          />
          <Toggle
            label="Atender solicitudes de ambulancia"
            text="El paciente envía su ubicación desde la app y aquí salta un aviso en todas las pantallas. Actívalo solo si siempre hay alguien frente al sistema que pueda responder; si no, la app solo ofrece llamar."
            checked={form.ambulance}
            onChange={(ambulance) => patch({ ambulance })}
          />

          <Toggle label="Ofrecer los planes de salud" text="El paciente ve los planes de la clínica, solicita uno y sigue en la app lo que tiene habilitado. El pago se hace en Caja." checked={form.plans} onChange={(plans) => patch({ plans })} />

          <div className="space-y-4 rounded-[20px] bg-field p-4">
            <Toggle label="Recibir citas por la app" text="El paciente elige entre los horarios libres de cada profesional." checked={form.booking.enabled} onChange={(enabled) => book({ enabled })} />
            {form.booking.enabled ? (
              <>
                <Toggle label="Ofrecer citas virtuales" text="El paciente puede pedir la cita como telemedicina." checked={form.booking.allowVirtual} onChange={(allowVirtual) => book({ allowVirtual })} />
                <div>
                  <p className="mb-2 text-sm font-medium">Días en que se ofrecen citas</p>
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS.map((day, index) => {
                      const on = form.booking.days.includes(index);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={on}
                          onClick={() => book({ days: on ? form.booking.days.filter((d) => d !== index) : [...form.booking.days, index].sort() })}
                          className={cn("h-10 min-w-12 rounded-full px-3 text-sm font-medium transition-colors", on ? "bg-invert text-on-invert" : "bg-surface text-ink-2")}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <Field label="Desde">
                    <Input type="time" value={form.booking.from} onChange={(e) => book({ from: e.target.value })} />
                  </Field>
                  <Field label="Hasta">
                    <Input type="time" value={form.booking.to} onChange={(e) => book({ to: e.target.value })} />
                  </Field>
                  <Field label="Minutos por cita">
                    <Input type="number" min={10} max={120} step={5} value={form.booking.slotMinutes} onChange={(e) => book({ slotMinutes: Number(e.target.value) })} />
                  </Field>
                  <Field label="Días por delante">
                    <Input type="number" min={1} max={60} value={form.booking.daysAhead} onChange={(e) => book({ daysAhead: Number(e.target.value) })} />
                  </Field>
                </div>
              </>
            ) : null}
          </div>

          {data?.enabled ? (
            <p className="text-sm text-ink-2">
              {data.lastError
                ? `Último intento de sincronización: ${data.lastError}`
                : data.lastSyncAt
                  ? `Última sincronización: ${formatDateTime(new Date(data.lastSyncAt))} · se repite sola cada minuto`
                  : "Todavía no se ha sincronizado."}
            </p>
          ) : null}
          {error || save.isError ? <Notice>{error ?? errorMessage(save.error)}</Notice> : null}
          {sync.data && !sync.data.ok ? <Notice>{sync.data.error}</Notice> : null}
          {sync.isError ? <Notice>{errorMessage(sync.error)}</Notice> : null}
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            {data?.enabled ? (
              <Button variant="secondary" onClick={() => sync.mutate()} loading={sync.isPending} icon={<RefreshCw className="size-4" />}>
                Sincronizar ahora
              </Button>
            ) : null}
            <Button type="submit" loading={save.isPending}>
              {save.isSuccess ? "Guardado" : "Guardar"}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

const APPROVAL_LABELS = { pendiente: "Esperando al paciente", aprobado: "Aprobado", rechazado: "No aceptado", cancelado: "Retirada" } as const;

/** Lo que se le pidió al paciente firmar o aprobar desde la app, y el botón para pedir algo nuevo. */
function Approvals({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const data = useQuery(trpc.portal.approvals.queryOptions({ patientId }, { refetchInterval: 30_000 }));
  const [asking, setAsking] = useState(false);
  const [pick, setPick] = useState("");
  const [viewing, setViewing] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries();
  const request = useMutation(trpc.portal.requestApproval.mutationOptions({ onSuccess: () => (setAsking(false), setPick(""), refresh()) }));
  const cancel = useMutation(trpc.portal.cancelApproval.mutationOptions({ onSuccess: refresh }));
  if (!data.data) return null;
  const { requests, consents, charges } = data.data;
  const options = [...consents.map((c) => ({ value: `c:${c.id}`, label: c.label })), ...charges.map((c) => ({ value: `p:${c.id}`, label: c.label }))];
  const shown = requests.filter((r) => r.status !== "cancelado").slice(0, 8);
  const open = requests.find((r) => r.id === viewing);

  return (
    <div className="mt-5 border-t border-line pt-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[15px] font-medium">Firmas y aprobaciones</p>
        <Button variant="secondary" size="sm" onClick={() => (request.reset(), setAsking(true))}>
          Pedir
        </Button>
      </div>
      {shown.length === 0 ? (
        <p className="mt-2 text-sm leading-relaxed text-ink-3">Pídele que firme un consentimiento o apruebe un cobro desde su teléfono.</p>
      ) : (
        <ul className="-mx-2 mt-2">
          {shown.map((r) => (
            <li key={r.id} className="flex items-center gap-1 border-b border-line last:border-0">
              <button type="button" onClick={() => setViewing(r.id)} className="flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">{r.kind === "consentimiento" ? <FileSignature className="size-[18px]" aria-hidden /> : <Receipt className="size-[18px]" aria-hidden />}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-medium">{r.detail ? `${r.title} · ${r.detail}` : r.title}</span>
                  <span className="tabular block truncate text-[13px] text-ink-3">{r.respondedAt ? `Respondido el ${formatDateTime(r.respondedAt)}` : `Pedido el ${formatDateTime(r.requestedAt)}`}</span>
                </span>
                <Badge solid={r.status === "aprobado"}>{r.status === "aprobado" && r.kind === "consentimiento" ? "Firmado" : APPROVAL_LABELS[r.status]}</Badge>
              </button>
              {r.status === "pendiente" ? (
                <IconButton label={`Retirar la solicitud de ${r.title}`} onClick={() => cancel.mutate({ id: r.id })} className="size-9 bg-transparent">
                  <X className="size-4" />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {cancel.isError ? <Notice>{errorMessage(cancel.error)}</Notice> : null}

      {asking ? (
        <Modal title="Pedir firma o aprobación" onClose={() => setAsking(false)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (pick) request.mutate(pick.startsWith("c:") ? { certificateId: pick.slice(2) } : { chargeId: pick.slice(2) });
            }}
          >
            {options.length === 0 ? (
              <p className="text-sm leading-relaxed text-ink-2">No hay nada por pedir. Emite primero el consentimiento en “Constancias y reposos”, o crea el cobro en Caja; después aparecen aquí.</p>
            ) : (
              <>
                <p className="text-sm leading-relaxed text-ink-2">El paciente lo recibe en su app en uno o dos minutos. Un consentimiento lo lee completo y lo firma con el dedo; un cobro lo aprueba viendo cada concepto y el total.</p>
                <Field label="Qué se le pide">
                  <Select label="Qué se le pide" value={pick} onChange={setPick} options={options} placeholder="Elegir consentimiento o cobro" />
                </Field>
              </>
            )}
            {request.isError ? <Notice>{errorMessage(request.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Cancelar
              </Button>
              {options.length ? (
                <Button type="submit" loading={request.isPending} disabled={!pick}>
                  Enviar a la app
                </Button>
              ) : null}
            </div>
          </form>
        </Modal>
      ) : null}

      {open ? (
        <Modal title={open.title} onClose={() => setViewing(null)}>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Badge solid={open.status === "aprobado"}>{open.status === "aprobado" && open.kind === "consentimiento" ? "Firmado" : APPROVAL_LABELS[open.status]}</Badge>
              {open.detail ? <Badge>{open.detail}</Badge> : null}
            </div>
            <p className="text-sm leading-relaxed text-ink-2">
              {open.status === "pendiente"
                ? `Enviado a la app el ${formatDateTime(open.requestedAt)}. Todavía no responde.`
                : open.status === "aprobado"
                  ? `${open.kind === "consentimiento" ? "Firmado" : "Aprobado"} por ${open.signerName ?? "el paciente"} el ${open.respondedAt ? formatDateTime(open.respondedAt) : ""}, desde su cuenta de la app.`
                  : `El paciente respondió que no el ${open.respondedAt ? formatDateTime(open.respondedAt) : ""}.${open.declineReason ? ` Motivo: “${open.declineReason}”.` : ""}`}
            </p>
            {open.signature ? (
              <div className="rounded-[20px] bg-white p-3">
                <img src={open.signature} alt={`Firma de ${open.signerName ?? "el paciente"}`} className="mx-auto h-28 w-auto" />
              </div>
            ) : null}
            {open.kind === "consentimiento" && open.status === "aprobado" ? <p className="text-[13px] leading-relaxed text-ink-3">La firma sale también en el PDF del documento, en “Constancias y reposos”.</p> : null}
            <div className="flex justify-end">
              <Button onClick={() => setViewing(null)}>Cerrar</Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

/** El código de activación, para dictarlo o mostrarlo al paciente. Se ve una sola vez. */
export function AppCodeModal({ code, expiresAt, byEmail, onClose }: { code: string; expiresAt: Date; byEmail: boolean; onClose: () => void }) {
  const trpc = useTRPC();
  const settings = useQuery(trpc.portal.address.queryOptions());
  return (
    <Modal title="Acceso a la app del paciente" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-ink-2">Entrégale este código al paciente. Se muestra una sola vez · vence el {formatDateTime(expiresAt)}</p>
        <p className="tabular rounded-[20px] bg-field py-6 text-center text-[34px] font-semibold tracking-[0.12em]">{code}</p>
        <ol className="list-decimal space-y-1 pl-5 text-sm leading-relaxed text-ink-2">
          <li>Abre {settings.data?.url ? <span className="font-medium text-ink">{settings.data.url.replace(/^https?:\/\//, "")}</span> : "la app"} en su teléfono.</li>
          <li>Toca “Tengo un código de activación”.</li>
          <li>Escribe su documento, este código y la contraseña que quiera.</li>
        </ol>
        {byEmail ? <p className="rounded-2xl bg-field px-4 py-3 text-sm leading-relaxed">Como dejó su correo, también puede crear la cuenta más tarde sin este código: en la app toca “Olvidé mi contraseña o no tengo código” y le llega uno a su correo.</p> : null}
        <div className="flex justify-end">
          <Button onClick={onClose}>Listo</Button>
        </div>
      </div>
    </Modal>
  );
}

/** Ficha del paciente: entregar o retirar el acceso a la app y comprobar su identidad. */
export function PatientAppAccess({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("portal.invite");
  const access = useQuery(trpc.portal.access.queryOptions({ patientId }, { enabled: allowed }));
  const [code, setCode] = useState<{ code: string; expiresAt: Date } | null>(null);
  const [checking, setChecking] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [typed, setTyped] = useState("");

  const refresh = () => queryClient.invalidateQueries();
  const invite = useMutation(trpc.portal.invite.mutationOptions({ onSuccess: (result) => (setCode({ code: result.code, expiresAt: new Date(result.expiresAt) }), refresh()) }));
  const revoke = useMutation(trpc.portal.revoke.mutationOptions({ onSuccess: () => (setRevoking(false), refresh()) }));
  const checkin = useMutation(trpc.portal.checkin.mutationOptions());

  if (!allowed || !access.data) return null;
  // Sin la app activada no hay nada que entregar; a quien puede activarla se le dice dónde.
  if (!access.data.available) {
    if (!can("clinic.manage")) return null;
    return (
      <Card>
        <CardTitle>App del paciente</CardTitle>
        <p className="text-sm leading-relaxed text-ink-2">Con la app, el paciente ve sus resultados y pide citas desde su teléfono. Todavía no está activada en esta clínica.</p>
        <Link to="/ajustes" className="mt-3 inline-flex h-10 items-center rounded-full bg-field px-4 text-sm font-medium">
          Activarla en Ajustes
        </Link>
      </Card>
    );
  }
  const status = access.data.status;
  const closeCheck = () => {
    setChecking(false);
    setTyped("");
    checkin.reset();
  };

  return (
    <Card>
      <CardTitle action={<Badge solid={status === "activo"}>{ACCESS_LABELS[status]}</Badge>}>App del paciente</CardTitle>
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">
          <Smartphone className="size-[18px]" aria-hidden />
        </span>
        <p className="text-sm leading-relaxed text-ink-2">
          {status === "activo"
            ? "Este paciente ve sus resultados validados y sus citas desde la app, y puede pedir citas."
            : status === "invitado"
              ? `Tiene un código de activación pendiente${access.data.codeExpiresAt ? `, válido hasta el ${formatDateTime(new Date(access.data.codeExpiresAt))}` : ""}. Si lo perdió, genera otro.`
              : status === "codigo_vencido"
                ? "El código de activación venció sin usarse. Genera uno nuevo."
                : "Entrégale un código de activación en persona, después de comprobar su documento. Con el código y su documento crea su cuenta en la app."}
        </p>
      </div>
      {invite.isError ? (
        <div className="mt-4">
          <Notice>{errorMessage(invite.error)}</Notice>
        </div>
      ) : null}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {status === "activo" ? (
          <Button onClick={() => setChecking(true)} icon={<ShieldCheck className="size-4" />}>
            Comprobar identidad
          </Button>
        ) : (
          <Button onClick={() => invite.mutate({ patientId })} loading={invite.isPending}>
            {status === "sin_acceso" || status === "revocado" ? "Dar acceso a la app" : "Generar otro código"}
          </Button>
        )}
        {status === "activo" || status === "invitado" ? (
          <Button variant="secondary" onClick={() => setRevoking(true)}>
            Retirar acceso
          </Button>
        ) : null}
      </div>

      {status === "activo" ? <Approvals patientId={patientId} /> : null}

      {code ? <AppCodeModal code={code.code} expiresAt={code.expiresAt} byEmail={false} onClose={() => setCode(null)} /> : null}

      {checking ? (
        <Modal title="Comprobar identidad" onClose={closeCheck}>
          {checkin.isSuccess ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-[20px] bg-invert px-4 py-4 text-on-invert">
                <ShieldCheck className="size-6 shrink-0" aria-hidden />
                <p className="text-[15px] font-medium">Identidad confirmada: el código viene de la app de este paciente.</p>
              </div>
              <div className="flex justify-end">
                <Button onClick={closeCheck}>Listo</Button>
              </div>
            </div>
          ) : (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                checkin.mutate({ patientId, code: typed });
              }}
            >
              <p className="text-sm leading-relaxed text-ink-2">Pídele que abra “Mi código” en la app y escribe los 6 números que aparecen. Cambian cada 30 segundos.</p>
              <Input
                value={typed}
                onChange={(e) => (checkin.reset(), setTyped(e.target.value.replace(/\D/g, "").slice(0, 6)))}
                inputMode="numeric"
                autoComplete="off"
                autoFocus
                placeholder="000000"
                className="tabular text-center text-[26px] tracking-[0.3em]"
              />
              {checkin.isError ? <Notice>{errorMessage(checkin.error)}</Notice> : null}
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button variant="secondary" onClick={closeCheck}>
                  Cancelar
                </Button>
                <Button type="submit" loading={checkin.isPending} disabled={typed.length !== 6}>
                  Comprobar
                </Button>
              </div>
            </form>
          )}
        </Modal>
      ) : null}

      {revoking ? (
        <Modal title="Retirar acceso a la app" onClose={() => setRevoking(false)}>
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-ink-2">Su cuenta y sus datos se borran del servicio de la app en la próxima sincronización. Su historia en la clínica no cambia, y se le puede volver a dar acceso.</p>
            {revoke.isError ? <Notice>{errorMessage(revoke.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setRevoking(false)}>
                Cancelar
              </Button>
              <Button onClick={() => revoke.mutate({ patientId })} loading={revoke.isPending}>
                Retirar acceso
              </Button>
            </div>
          </div>
        </Modal>
      ) : null}
    </Card>
  );
}

/** Un pitido corto mientras haya una solicitud sin atender. Si el navegador no deja sonar, no pasa nada. */
function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    for (const at of [0, 0.28]) {
      const tone = ctx.createOscillator();
      const gain = ctx.createGain();
      tone.frequency.value = 880;
      gain.gain.setValueAtTime(0.18, ctx.currentTime + at);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.22);
      tone.connect(gain).connect(ctx.destination);
      tone.start(ctx.currentTime + at);
      tone.stop(ctx.currentTime + at + 0.24);
    }
    setTimeout(() => void ctx.close(), 900);
  } catch {
    // Sin sonido: el aviso en pantalla sigue ahí.
  }
}

const mapUrl = (lat: number, lng: number) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;

/** Aviso en todas las pantallas cuando un paciente pide una ambulancia desde la app. */
export function EmergencyAlert() {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("portal.invite");
  const list = useQuery(trpc.portal.emergencies.queryOptions(undefined, { enabled: allowed, refetchInterval: 8_000, refetchIntervalInBackground: true }));
  const [attending, setAttending] = useState<string | null>(null);
  const [outcome, setOutcome] = useState("");
  const attend = useMutation(trpc.portal.attendEmergency.mutationOptions({ onSuccess: () => (setAttending(null), setOutcome(""), queryClient.invalidateQueries()) }));
  const open = (list.data ?? []).filter((e) => !e.attendedAt);
  const count = open.length;

  useEffect(() => {
    if (!count) return;
    beep();
    const timer = setInterval(beep, 6_000);
    return () => clearInterval(timer);
  }, [count]);

  if (!allowed || !count) return null;
  const current = open.find((e) => e.id === attending);
  return (
    <div role="alert" className="mb-6 space-y-3">
      {open.map((e) => (
        <div key={e.id} className="rounded-card bg-invert px-5 py-4 text-on-invert">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-on-invert text-invert">
              <Siren className="size-5" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-semibold tracking-wide uppercase opacity-70">Piden una ambulancia · {formatDateTime(e.requestedAt)}</p>
              <p className="mt-0.5 text-[20px] font-semibold leading-tight tracking-[-0.02em]">
                <Link to={`/pacientes/${e.patientId}`} className="underline-offset-4 hover:underline">
                  {e.firstName} {e.lastName}
                </Link>
              </p>
              {e.note ? <p className="mt-1 text-[15px]">“{e.note}”</p> : null}
              <div className="mt-3 flex flex-wrap gap-2 text-[14px] font-medium">
                {e.phone || e.patientPhone ? (
                  <a href={`tel:${(e.phone || e.patientPhone || "").replace(/[^+\d]/g, "")}`} className="inline-flex h-10 items-center gap-2 rounded-full bg-on-invert px-4 text-invert">
                    <Phone className="size-4" aria-hidden />
                    {e.phone || e.patientPhone}
                  </a>
                ) : null}
                {e.lat !== null && e.lng !== null ? (
                  <a href={mapUrl(e.lat, e.lng)} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-full border border-on-invert/40 px-4">
                    <MapPin className="size-4" aria-hidden />
                    Ver en el mapa
                  </a>
                ) : null}
              </div>
              <p className="tabular mt-3 text-[14px] opacity-80">
                {e.lat !== null && e.lng !== null ? `Ubicación: ${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}${e.accuracy ? ` (margen de ${Math.round(e.accuracy)} m)` : ""}` : "El teléfono no envió la ubicación."}
                {e.address ? ` · Dirección que escribió: ${e.address}` : ""}
              </p>
            </div>
            <Button variant="secondary" onClick={() => (attend.reset(), setOutcome(""), setAttending(e.id))}>
              Atender
            </Button>
          </div>
        </div>
      ))}
      {current ? (
        <Modal title="Atender la solicitud" onClose={() => setAttending(null)}>
          <form
            className="space-y-4"
            onSubmit={(ev) => {
              ev.preventDefault();
              attend.mutate({ id: current.id, outcome });
            }}
          >
            <p className="text-sm leading-relaxed text-ink-2">
              Llama primero a {current.firstName} {current.lastName} para confirmar dónde está y qué pasa. Al guardar, el paciente ve en su app que la clínica ya lo está atendiendo, y el aviso deja de sonar.
            </p>
            <Field label="Qué se hizo">
              <Input value={outcome} onChange={(ev) => setOutcome(ev.target.value)} placeholder="Ambulancia enviada, se llamó al paciente…" autoComplete="off" autoFocus maxLength={300} />
            </Field>
            {attend.isError ? <Notice>{errorMessage(attend.error)}</Notice> : null}
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setAttending(null)}>
                Cancelar
              </Button>
              <Button type="submit" loading={attend.isPending} disabled={outcome.trim().length < 3}>
                Marcar como atendida
              </Button>
            </div>
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
