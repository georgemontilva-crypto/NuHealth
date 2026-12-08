import { CalendarDays, FlaskConical, House, ShieldCheck, UserRound } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, type Me, api, session } from "./api";
import { Approvals } from "./approvals";
import { DoctorRoom } from "./call";
import { Plans } from "./plans";
import { Account, Appointments, Home, IdentityCode, Results } from "./screens";
import { Button, Card, Field, Input, Notice, cn } from "./ui";

type Tab = "inicio" | "resultados" | "citas" | "codigo" | "cuenta" | "firmas" | "plan";
const TABS: { id: Exclude<Tab, "firmas" | "plan">; label: string; icon: typeof House }[] = [
  { id: "inicio", label: "Inicio", icon: House },
  { id: "resultados", label: "Resultados", icon: FlaskConical },
  { id: "citas", label: "Citas", icon: CalendarDays },
  { id: "codigo", label: "Mi código", icon: ShieldCheck },
  { id: "cuenta", label: "Cuenta", icon: UserRound },
];

function Mark() {
  return <img src="/favicon.svg" alt="" className="size-14 rounded-[16px]" />;
}

/** Entrar, o crear la cuenta con el código que entrega la clínica. */
function Access({ onToken }: { onToken: (token: string) => void }) {
  const [mode, setMode] = useState<"entrar" | "crear">("entrar");
  const [form, setForm] = useState({ document: "", code: "", password: "", repeat: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setError(null);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!form.document.trim()) return setError("Escribe tu número de documento.");
    if (mode === "crear") {
      if (form.code.replace(/[^a-z0-9]/gi, "").length < 8) return setError("Escribe el código de 8 caracteres que te dieron en la clínica.");
      if (form.password.length < 10 || !/[A-Za-zÁÉÍÓÚáéíóúÑñ]/.test(form.password) || !/[0-9]/.test(form.password)) return setError("La contraseña necesita al menos 10 caracteres, con letras y números.");
      if (form.password !== form.repeat) return setError("Las dos contraseñas no coinciden.");
    } else if (!form.password) return setError("Escribe tu contraseña.");
    setBusy(true);
    try {
      const { token } = mode === "crear" ? await api.activate(form.document, form.code, form.password) : await api.login(form.document, form.password);
      onToken(token);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Algo falló. Intenta de nuevo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      <Mark />
      <h1 className="mt-6 text-[32px] font-semibold leading-[1.1] tracking-[-0.035em]">{mode === "entrar" ? "Entra a tu cuenta" : "Crea tu cuenta"}</h1>
      <p className="mt-2 text-[15px] leading-relaxed text-ink-2">
        {mode === "entrar" ? "Tus resultados, tus citas y tu código de identidad en la clínica." : "Necesitas el código de activación que te entregan en la recepción de la clínica."}
      </p>
      <form onSubmit={submit} noValidate className="mt-7 space-y-4 rounded-card bg-surface p-5">
        <Field label="Número de documento" hint={mode === "crear" ? "El mismo que está en tu ficha de la clínica." : undefined}>
          <Input value={form.document} onChange={set("document")} placeholder="V-12.345.678" autoComplete="username" autoCapitalize="characters" />
        </Field>
        {mode === "crear" ? (
          <Field label="Código de activación">
            <Input value={form.code} onChange={set("code")} placeholder="XXXX-XXXX" autoComplete="one-time-code" autoCapitalize="characters" className="tabular tracking-[0.12em]" />
          </Field>
        ) : null}
        <Field label={mode === "crear" ? "Elige una contraseña" : "Contraseña"} hint={mode === "crear" ? "Al menos 10 caracteres, con letras y números." : undefined}>
          <Input type="password" value={form.password} onChange={set("password")} autoComplete={mode === "crear" ? "new-password" : "current-password"} />
        </Field>
        {mode === "crear" ? (
          <Field label="Repite la contraseña">
            <Input type="password" value={form.repeat} onChange={set("repeat")} autoComplete="new-password" />
          </Field>
        ) : null}
        {error ? <Notice>{error}</Notice> : null}
        <Button type="submit" loading={busy}>
          {mode === "entrar" ? "Entrar" : "Crear mi cuenta"}
        </Button>
      </form>
      <Button
        variant="surface"
        className="mt-3"
        onClick={() => {
          setError(null);
          setMode(mode === "entrar" ? "crear" : "entrar");
        }}
      >
        {mode === "entrar" ? "Tengo un código de activación" : "Ya tengo cuenta"}
      </Button>
      <p className="mt-6 text-[13px] leading-relaxed text-ink-3">
        {mode === "entrar" ? "¿Olvidaste tu contraseña? Pide un código nuevo en la recepción de la clínica y crea tu cuenta otra vez." : "El código vence a los 7 días y sirve una sola vez."}
      </p>
    </main>
  );
}

/** El profesional entra por un enlace del tipo /#sala/<cita>/<clave>, sin cuenta de paciente. */
function doctorRoom(): { id: string; key: string } | null {
  const match = /^#sala\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{16,})$/.exec(window.location.hash);
  return match ? { id: match[1]!, key: match[2]! } : null;
}

export default function App() {
  const [sala] = useState(doctorRoom);
  return sala ? <DoctorRoom id={sala.id} roomKey={sala.key} /> : <PatientApp />;
}

function PatientApp() {
  const [token, setToken] = useState<string | null>(() => session.get());
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("inicio");

  const leave = useCallback(() => {
    session.set(null);
    setToken(null);
    setMe(null);
    setTab("inicio");
  }, []);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      setMe(await api.me(token));
      setError(null);
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 401) leave();
      else setError(problem instanceof Error ? problem.message : "No se pudo cargar.");
    }
  }, [token, leave]);

  // Se actualiza al abrir, al volver a la app y cada medio minuto mientras está a la vista.
  useEffect(() => {
    if (!token) return;
    void load();
    const timer = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token, load]);

  if (!token) {
    return (
      <Access
        onToken={(next) => {
          session.set(next);
          setToken(next);
        }}
      />
    );
  }

  const logout = () => {
    void api.logout(token).catch(() => undefined);
    leave();
  };
  const act = async (type: Parameters<typeof api.action>[1], payload: Record<string, unknown>) => {
    await api.action(token, type, payload);
    await load();
  };

  return (
    <div className="mx-auto min-h-dvh w-full max-w-md px-4 pt-[calc(18px+env(safe-area-inset-top))] pb-[calc(104px+env(safe-area-inset-bottom))]">
      {!me ? (
        <div className="space-y-3 pt-16">
          {error ? (
            <>
              <Notice>{error}</Notice>
              <Button onClick={() => void load()}>Reintentar</Button>
              <Button variant="surface" onClick={logout}>
                Salir
              </Button>
            </>
          ) : (
            <p className="text-center text-sm text-ink-3">Cargando…</p>
          )}
        </div>
      ) : !me.patient ? (
        <div className="space-y-4 pt-10">
          <Mark />
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.03em]">Tu cuenta está lista</h1>
          <Card>
            <p className="text-[15px] leading-relaxed text-ink-2">Estamos enlazándola con {me.clinic.name || "la clínica"}. En uno o dos minutos aparecen aquí tus resultados y tus citas; no hace falta que hagas nada.</p>
          </Card>
          <Button variant="surface" onClick={logout}>
            Salir
          </Button>
        </div>
      ) : (
        <>
          {error ? (
            <div className="mb-3">
              <Notice>{error} Lo que ves puede no estar al día.</Notice>
            </div>
          ) : null}
          {tab === "inicio" ? <Home me={me} patient={me.patient} go={setTab} ambulance={async (payload) => (await api.action(token, "ambulance.request", payload)).id} refresh={load} /> : null}
          {tab === "resultados" ? <Results orders={me.patient.labOrders} clinic={me.clinic.name} /> : null}
          {tab === "citas" ? <Appointments me={me} patient={me.patient} act={act} token={token} /> : null}
          {tab === "firmas" ? <Approvals me={me} patient={me.patient} act={act} back={() => setTab("inicio")} /> : null}
          {tab === "plan" ? <Plans me={me} patient={me.patient} act={act} back={() => setTab("inicio")} /> : null}
          {tab === "codigo" ? <IdentityCode secret={me.patient.checkinSecret} /> : null}
          {tab === "cuenta" ? <Account me={me} patient={me.patient} token={token} onLogout={logout} /> : null}
        </>
      )}

      {me?.patient ? (
        <>
          <nav aria-label="Secciones" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
            <ul className="mx-auto flex max-w-md">
              {TABS.map(({ id, label, icon: Icon }) => (
                <li key={id} className="flex-1">
                  <button type="button" onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} className={cn("flex h-[68px] w-full flex-col items-center justify-center gap-1 text-[11px] font-medium", tab === id ? "text-ink" : "text-ink-3")}>
                    <span className={cn("grid h-8 w-12 place-items-center rounded-full", tab === id && "bg-invert text-on-invert")}>
                      <Icon className="size-[19px]" aria-hidden />
                    </span>
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        </>
      ) : null}
    </div>
  );
}
