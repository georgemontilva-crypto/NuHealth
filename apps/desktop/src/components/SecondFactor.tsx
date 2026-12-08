import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, Copy, ShieldCheck, Smartphone } from "lucide-react";
import qrcode from "qrcode-generator";
import { type FormEvent, useMemo, useState } from "react";
import { errorMessage, queryClient, useTRPC } from "../lib/api";
import { copyText } from "../lib/format";
import { useSession } from "../lib/session";
import PasswordInput from "./PasswordInput";
import { Badge, Button, Card, CardTitle, Field, Input, Modal, Notice, Spinner } from "./ui";

/** Campo para el código de 6 dígitos de la app de autenticación. */
export function CodeInput({ value, onChange, autoFocus }: { value: string; onChange: (value: string) => void; autoFocus?: boolean }) {
  return (
    <Input
      value={value}
      onChange={(e) => onChange(e.target.value.toUpperCase().slice(0, 12))}
      inputMode="numeric"
      autoComplete="one-time-code"
      autoFocus={autoFocus}
      spellCheck={false}
      placeholder="000000"
      className="tabular text-center text-[20px] tracking-[0.3em]"
    />
  );
}

/**
 * Código que confirma una acción delicada. Solo aparece si quien la hace tiene segundo factor;
 * quien no lo tiene, sigue como antes.
 */
export function ConfirmCode({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const me = useSession();
  if (!me.secondFactor) return null;
  return (
    <Field label="Código de tu app de autenticación" hint="Los 6 dígitos que muestra la app en este momento.">
      <CodeInput value={value} onChange={onChange} />
    </Field>
  );
}

/** Dibuja el código QR como vector: se ve nítido en cualquier pantalla y no depende de internet. */
function QrCode({ text }: { text: string }) {
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    const count = qr.getModuleCount();
    let d = "";
    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) d += `M${col} ${row}h1v1h-1z`;
      }
    }
    return { path: d, size: count };
  }, [text]);
  return (
    // Siempre negro sobre blanco, también en modo oscuro: es lo que leen las cámaras.
    <div className="mx-auto w-fit rounded-3xl bg-white p-4">
      <svg viewBox={`-1 -1 ${size + 2} ${size + 2}`} className="size-48" role="img" aria-label="Código QR para la app de autenticación" shapeRendering="crispEdges">
        <path d={path} fill="#000" />
      </svg>
    </div>
  );
}

function EnableModal({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const begin = useMutation(trpc.twoFactor.begin.mutationOptions());
  const confirm = useMutation(trpc.twoFactor.confirm.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));

  if (confirm.isSuccess) {
    const codes = confirm.data.recoveryCodes;
    return (
      <Modal title="Guarda tus códigos de recuperación" subtitle="Es la única vez que se muestran." onClose={onClose} size="sm">
        <div className="space-y-4">
          <p className="text-[15px] leading-relaxed text-ink-2">
            Si pierdes el teléfono, cada uno de estos códigos te deja entrar una sola vez. Imprímelos o anótalos y guárdalos fuera de esta computadora.
          </p>
          <ul className="tabular grid grid-cols-2 gap-2 rounded-2xl bg-field p-4 text-[15px] font-semibold">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              variant="secondary"
              onClick={async () => {
                if (await copyText(codes.join("\n"))) setCopied(true);
              }}
              icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
            >
              {copied ? "Copiados" : "Copiar"}
            </Button>
            <Button onClick={onClose}>Ya los guardé</Button>
          </div>
        </div>
      </Modal>
    );
  }

  if (begin.isSuccess) {
    const submit = (e: FormEvent) => {
      e.preventDefault();
      confirm.mutate({ code });
    };
    return (
      <Modal title="Escanea el código" subtitle="Con Google Authenticator, Microsoft Authenticator, Authy u otra app de códigos." onClose={onClose} size="sm">
        <form onSubmit={submit} className="space-y-4">
          <QrCode text={begin.data.uri} />
          <div>
            <p className="mb-1 text-[13px] font-medium text-ink-2">¿No puedes escanear? Escribe esta clave en la app:</p>
            <p className="tabular break-all rounded-2xl bg-field px-4 py-3 text-[13px] font-semibold tracking-wider">{begin.data.secret.match(/.{1,4}/g)?.join(" ")}</p>
          </div>
          <Field label="Código que muestra la app" hint="Confirma que quedó bien agregada.">
            <CodeInput value={code} onChange={setCode} autoFocus />
          </Field>
          {confirm.isError ? <Notice>{errorMessage(confirm.error)}</Notice> : null}
          <Button type="submit" size="lg" className="w-full" loading={confirm.isPending} disabled={code.replace(/\D/g, "").length < 6}>
            Activar
          </Button>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title="Activar el segundo factor" subtitle="Además de la contraseña, para entrar hará falta un código que cambia cada 30 segundos en tu teléfono." onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          begin.mutate({ password });
        }}
        className="space-y-4"
      >
        <ol className="list-decimal space-y-1.5 pl-5 text-[15px] leading-relaxed text-ink-2">
          <li>Instala en tu teléfono una app de códigos (Google Authenticator, Microsoft Authenticator o Authy).</li>
          <li>Escribe tu contraseña aquí y escanea el código que aparece.</li>
          <li>Guarda los códigos de recuperación por si pierdes el teléfono.</li>
        </ol>
        <p className="text-[13px] text-ink-3">La app funciona sin internet. Solo necesita que la hora del teléfono y la del servidor estén correctas.</p>
        <Field label="Tu contraseña">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        {begin.isError ? <Notice>{errorMessage(begin.error)}</Notice> : null}
        <Button type="submit" size="lg" className="w-full" loading={begin.isPending}>
          Continuar
        </Button>
      </form>
    </Modal>
  );
}

function DisableModal({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const disable = useMutation(
    trpc.twoFactor.disable.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  return (
    <Modal title="Desactivar el segundo factor" subtitle="Tu cuenta volverá a depender solo de la contraseña." onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          disable.mutate({ password, code });
        }}
        className="space-y-4"
      >
        <Field label="Tu contraseña">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        <Field label="Código de la app" hint="También sirve un código de recuperación.">
          <CodeInput value={code} onChange={setCode} />
        </Field>
        {disable.isError ? <Notice>{errorMessage(disable.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={disable.isPending}>
            Desactivar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** Segundo factor de la cuenta propia: activarlo, ver cómo está y desactivarlo. */
export default function SecondFactorCard() {
  const trpc = useTRPC();
  const status = useQuery(trpc.twoFactor.status.queryOptions());
  const [modal, setModal] = useState<"activar" | "desactivar" | null>(null);
  const data = status.data;

  return (
    <Card>
      <CardTitle action={data ? <Badge solid={data.enabled}>{data.enabled ? "Activado" : "Sin activar"}</Badge> : undefined}>Segundo factor</CardTitle>
      {status.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : !data ? (
        <Notice>No se pudo consultar el segundo factor.</Notice>
      ) : data.enabled ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">
              <ShieldCheck className="size-[18px]" aria-hidden />
            </span>
            <p className="text-sm leading-relaxed text-ink-2">
              Para entrar hace falta tu contraseña y el código de tu teléfono. Te {data.recoveryCodesLeft === 1 ? "queda 1 código" : `quedan ${data.recoveryCodesLeft} códigos`} de recuperación.
            </p>
          </div>
          {data.recoveryCodesLeft <= 2 ? <Notice>Te quedan pocos códigos de recuperación. Desactiva y vuelve a activar el segundo factor para generar otros.</Notice> : null}
          <Button variant="secondary" size="sm" onClick={() => setModal("desactivar")}>
            Desactivar
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">
              <Smartphone className="size-[18px]" aria-hidden />
            </span>
            <p className="text-sm leading-relaxed text-ink-2">Con el segundo factor, una contraseña robada no alcanza para entrar: hace falta además tu teléfono. Funciona sin internet.</p>
          </div>
          <Button onClick={() => setModal("activar")} icon={<ShieldCheck className="size-[18px]" />}>
            Activar
          </Button>
        </div>
      )}
      {modal === "activar" ? <EnableModal onClose={() => setModal(null)} /> : null}
      {modal === "desactivar" ? <DisableModal onClose={() => setModal(null)} /> : null}
    </Card>
  );
}
