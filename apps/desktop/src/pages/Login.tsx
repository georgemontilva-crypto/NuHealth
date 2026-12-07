import { useMutation } from "@tanstack/react-query";
import { ArrowRight } from "lucide-react";
import { type FormEvent, useState } from "react";
import AuthLayout from "../components/AuthLayout";
import PasswordInput from "../components/PasswordInput";
import { Button, Field, Input, Notice, autoFocusOnDesktop } from "../components/ui";
import { errorMessage, tokenStore, useTRPC } from "../lib/api";

export default function Login({ clinicName }: { clinicName: string | null }) {
  const trpc = useTRPC();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const login = useMutation(trpc.auth.login.mutationOptions({ onSuccess: ({ token }) => tokenStore.set(token) }));

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate({ username, password });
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
        {login.isError ? <Notice>{errorMessage(login.error)}</Notice> : null}
        <Button type="submit" size="lg" className="w-full" loading={login.isPending} icon={<ArrowRight className="size-[18px]" />}>
          Entrar
        </Button>
      </form>
    </AuthLayout>
  );
}
