import { useMutation } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { ArrowRight } from "lucide-react";
import { type FormEvent, useState } from "react";
import AuthLayout from "../components/AuthLayout";
import PasswordInput from "../components/PasswordInput";
import { CodeInput } from "../components/SecondFactor";
import { Button, Field, Input, Notice, autoFocusOnDesktop } from "../components/ui";
import { errorMessage, tokenStore, useTRPC } from "../lib/api";

export default function Login({ clinicName }: { clinicName: string | null }) {
  const trpc = useTRPC();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  /** La contraseña fue correcta y la cuenta tiene segundo factor: falta el código. */
  const [needsCode, setNeedsCode] = useState(false);
  const login = useMutation(
    trpc.auth.login.mutationOptions({
      onSuccess: ({ token }) => tokenStore.set(token),
      onError: (error) => {
        if (error instanceof TRPCClientError && error.data?.code === "PRECONDITION_FAILED") setNeedsCode(true);
      },
    }),
  );
  const askingCode = needsCode && login.error instanceof TRPCClientError && login.error.data?.code === "PRECONDITION_FAILED";

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ username, password, ...(needsCode && code.trim() ? { code } : {}) });
  };

  return (
    <AuthLayout title="Inicia sesión" subtitle={clinicName ?? undefined}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Usuario">
          <Input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoFocus={autoFocusOnDesktop}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        </Field>
        <Field label="Contraseña">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </Field>
        {needsCode ? (
          <Field label="Código de tu app de autenticación" hint="Los 6 dígitos que muestra la app. Si perdiste el teléfono, escribe un código de recuperación.">
            <CodeInput value={code} onChange={setCode} autoFocus />
          </Field>
        ) : null}
        {login.isError && !askingCode ? <Notice>{errorMessage(login.error)}</Notice> : null}
        <Button type="submit" size="lg" className="w-full" loading={login.isPending} icon={<ArrowRight className="size-[18px]" />}>
          Entrar
        </Button>
      </form>
    </AuthLayout>
  );
}
