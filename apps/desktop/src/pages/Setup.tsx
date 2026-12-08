import { useMutation, useQuery } from "@tanstack/react-query";
import { CircleCheck, Upload } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { setupInput } from "@nuhealth/shared";
import AuthLayout from "../components/AuthLayout";
import PasswordInput from "../components/PasswordInput";
import { Button, Field, Input, Notice, Segmented, autoFocusOnDesktop, focusFirstError } from "../components/ui";
import { errorMessage, queryClient, restoreFromFile, tokenStore, useTRPC } from "../lib/api";
import { formatBytes } from "../lib/format";

type Mode = "nueva" | "restaurar";

/** Clínica nueva: nombre de la clínica y cuenta del administrador. */
function NewClinic({ code }: { code: string }) {
  const trpc = useTRPC();
  const [form, setForm] = useState({ clinicName: "", fullName: "", username: "", password: "", confirm: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attempt, setAttempt] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);

  // Tras un intento fallido, lleva a la persona al primer campo con error.
  useEffect(() => {
    if (attempt > 0) focusFirstError(formRef.current);
  }, [attempt]);

  const setup = useMutation(
    trpc.system.setup.mutationOptions({
      onSuccess: ({ token }) => {
        tokenStore.set(token);
        void queryClient.invalidateQueries();
      },
    }),
  );

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = setupInput.safeParse(form);
    const next: Record<string, string> = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]);
        next[key] ??= issue.message;
      }
    }
    if (form.password !== form.confirm) next.confirm = "Las contraseñas no coinciden";
    setErrors(next);
    if (parsed.success && Object.keys(next).length === 0) setup.mutate({ ...parsed.data, setupCode: code });
    else setAttempt((n) => n + 1);
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-4" noValidate>
      <Field label="Nombre de la clínica" error={errors.clinicName}>
        <Input value={form.clinicName} onChange={set("clinicName")} autoFocus={autoFocusOnDesktop} placeholder="Centro Médico…" />
      </Field>
      <Field label="Tu nombre completo" error={errors.fullName}>
        <Input value={form.fullName} onChange={set("fullName")} autoComplete="name" />
      </Field>
      <Field label="Usuario" error={errors.username} hint="Con este nombre entrarás al sistema.">
        <Input value={form.username} onChange={set("username")} autoComplete="username" autoCapitalize="none" spellCheck={false} />
      </Field>
      <Field label="Contraseña" error={errors.password} hint="Mínimo 10 caracteres, con letras y números.">
        <PasswordInput value={form.password} onChange={set("password")} autoComplete="new-password" />
      </Field>
      <Field label="Repite la contraseña" error={errors.confirm}>
        <PasswordInput value={form.confirm} onChange={set("confirm")} autoComplete="new-password" />
      </Field>
      {Object.keys(errors).length > 0 ? <Notice>Falta corregir los campos marcados arriba.</Notice> : null}
      {setup.isError ? <Notice>{errorMessage(setup.error)}</Notice> : null}
      <Button type="submit" size="lg" className="w-full" loading={setup.isPending}>
        Crear y entrar
      </Button>
    </form>
  );
}

/** Equipo nuevo con datos anteriores: archivo de respaldo y clave de recuperación. */
function Restore({ code }: { code: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [key, setKey] = useState("");
  const restore = useMutation({
    mutationFn: () => {
      if (!file) throw new Error("Elige el archivo de respaldo (.nhbak).");
      return restoreFromFile(file, key, code);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    restore.mutate();
  };

  if (restore.isSuccess) {
    return (
      <div className="space-y-5">
        <p role="status" className="flex items-start gap-3 rounded-2xl bg-invert px-4 py-4 text-[15px] font-medium text-on-invert">
          <CircleCheck className="mt-0.5 size-5 shrink-0" />
          <span>
            Respaldo restaurado{restore.data.clinic ? `: ${restore.data.clinic}` : ""}. Entra con el mismo usuario y contraseña de antes.
          </span>
        </p>
        <Button size="lg" className="w-full" onClick={() => queryClient.invalidateQueries()}>
          Ir a iniciar sesión
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <input
        ref={input}
        type="file"
        accept=".nhbak"
        className="sr-only"
        aria-label="Archivo de respaldo"
        onChange={(e) => {
          restore.reset();
          setFile(e.target.files?.[0] ?? null);
        }}
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="flex w-full items-center gap-4 rounded-2xl border-2 border-dashed border-line p-4 text-left transition hover:border-ink"
      >
        <span className="grid size-12 shrink-0 place-items-center rounded-full bg-field text-ink-2">
          <Upload className="size-5" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-medium">{file ? file.name : "Elegir archivo de respaldo"}</span>
          <span className="block text-[13px] text-ink-3">{file ? formatBytes(file.size) : "Archivo .nhbak"}</span>
        </span>
      </button>
      <Field label="Clave de recuperación" hint="La clave de 24 caracteres que se guardó al activar los respaldos.">
        <Input
          value={key}
          onChange={(e) => {
            restore.reset();
            setKey(e.target.value);
          }}
          placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          spellCheck={false}
          autoCapitalize="characters"
          autoComplete="off"
          className="font-mono uppercase placeholder:normal-case"
        />
      </Field>
      {restore.isError ? <Notice>{restore.error.message}</Notice> : null}
      <Button type="submit" size="lg" className="w-full" loading={restore.isPending} disabled={!file || key.trim().length < 24}>
        Restaurar
      </Button>
    </form>
  );
}

/** Primera vez que se abre el sistema. */
export default function Setup() {
  const trpc = useTRPC();
  const [mode, setMode] = useState<Mode>("nueva");
  const [code, setCode] = useState("");
  const status = useQuery(trpc.system.status.queryOptions());
  return (
    <AuthLayout
      title={mode === "nueva" ? "Configura tu clínica" : "Restaurar un respaldo"}
      subtitle={
        mode === "nueva"
          ? "Solo se hace una vez. Crea la cuenta del administrador principal."
          : "Recupera los datos de la clínica en este equipo a partir de un respaldo."
      }
    >
      <div className="mb-6">
        <Segmented<Mode>
          value={mode}
          onChange={setMode}
          options={[
            { value: "nueva", label: "Clínica nueva" },
            { value: "restaurar", label: "Tengo un respaldo" },
          ]}
        />
      </div>
      {status.data?.needsSetupCode ? (
        <div className="mb-4">
          <Field label="Código de instalación" hint="Estás configurando desde otro equipo. El código aparece en la ventana o el registro del servidor (servidor.log).">
            <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="XXXX-XXXX" maxLength={12} autoComplete="off" autoCapitalize="characters" spellCheck={false} className="tabular" />
          </Field>
        </div>
      ) : null}
      {mode === "nueva" ? <NewClinic code={code} /> : <Restore code={code} />}
    </AuthLayout>
  );
}
