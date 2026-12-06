import { useMutation } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { setupInput } from "@nuhealth/shared";
import AuthLayout from "../components/AuthLayout";
import PasswordInput from "../components/PasswordInput";
import { Button, Field, Input, Notice } from "../components/ui";
import { errorMessage, queryClient, tokenStore, useTRPC } from "../lib/api";

/** Primera vez que se abre el sistema: nombre de la clínica y cuenta del administrador. */
export default function Setup() {
  const trpc = useTRPC();
  const [form, setForm] = useState({ clinicName: "", fullName: "", username: "", password: "", confirm: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});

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
    if (parsed.success && Object.keys(next).length === 0) setup.mutate(parsed.data);
  };

  return (
    <AuthLayout title="Configura tu clínica" subtitle="Solo se hace una vez. Crea la cuenta del administrador principal.">
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <Field label="Nombre de la clínica" error={errors.clinicName}>
          <Input value={form.clinicName} onChange={set("clinicName")} autoFocus placeholder="Centro Médico…" />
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
        {setup.isError ? <Notice>{errorMessage(setup.error)}</Notice> : null}
        <Button type="submit" size="lg" className="w-full" loading={setup.isPending}>
          Crear y entrar
        </Button>
      </form>
    </AuthLayout>
  );
}
