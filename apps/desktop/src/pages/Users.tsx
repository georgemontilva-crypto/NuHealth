import { useMutation, useQuery } from "@tanstack/react-query";
import { KeyRound, Lock, Pencil, Plus, Stethoscope, UserCog, SmartphoneNfc } from "lucide-react";
import { type FormEvent, useState } from "react";
import { ROLES, ROLE_LABELS, fullNameSchema, passwordSchema, userCreateInput, type Role } from "@nuhealth/shared";
import PasswordInput from "../components/PasswordInput";
import { ConfirmCode } from "../components/SecondFactor";
import Select from "../components/Select";
import { Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, Modal, Notice, PageHeader, Spinner, Switch, autoFocusOnDesktop } from "../components/ui";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { initials, timeAgo } from "../lib/format";
import { useSession } from "../lib/session";

type User = Outputs["users"]["list"][number];

const ROLE_OPTIONS = ROLES.map((role) => ({ value: role, label: ROLE_LABELS[role] }));

function NewUser({ onClose }: { onClose: () => void }) {
  const trpc = useTRPC();
  const [form, setForm] = useState({ fullName: "", username: "", role: "recepcion" as Role, password: "", specialty: "", professionalId: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const create = useMutation(
    trpc.users.create.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = userCreateInput.safeParse(form);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[String(issue.path[0])] ??= issue.message;
      setErrors(next);
      return;
    }
    setErrors({});
    create.mutate(parsed.data);
  };

  return (
    <Modal title="Nuevo usuario" subtitle="Cada persona entra con su propia cuenta." onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nombre completo" error={errors.fullName}>
          <Input value={form.fullName} onChange={set("fullName")} autoFocus={autoFocusOnDesktop} autoComplete="off" />
        </Field>
        <Field label="Usuario" error={errors.username}>
          <Input value={form.username} onChange={set("username")} autoCapitalize="none" spellCheck={false} autoComplete="off" />
        </Field>
        <Field label="Rol">
          <Select label="Rol" value={form.role} onChange={(role) => setForm((f) => ({ ...f, role }))} options={ROLE_OPTIONS} />
        </Field>
        {form.role === "medico" ? (
          <>
            <Field label="Especialidad" hint="Opcional. Los médicos aparecen en la agenda para asignarles citas.">
              <Input value={form.specialty} onChange={set("specialty")} autoComplete="off" />
            </Field>
            <Field label="Matrícula profesional" hint="Opcional. Sale en el récipe, por ejemplo: MPPS 123456 · CMZ 7890.">
              <Input value={form.professionalId} onChange={set("professionalId")} autoComplete="off" />
            </Field>
          </>
        ) : null}
        <Field label="Contraseña inicial" error={errors.password} hint="Mínimo 10 caracteres, con letras y números.">
          <PasswordInput value={form.password} onChange={set("password")} autoComplete="new-password" />
        </Field>
        {create.isError ? <Notice>{errorMessage(create.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={create.isPending}>
            Crear usuario
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function EditUser({ user, onClose }: { user: User; onClose: () => void }) {
  const trpc = useTRPC();
  const [form, setForm] = useState({ fullName: user.fullName, specialty: user.specialty ?? "", professionalId: user.professionalId ?? "" });
  const [error, setError] = useState<string | null>(null);
  const update = useMutation(
    trpc.users.update.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = fullNameSchema.safeParse(form.fullName);
    if (!name.success) {
      setError(name.error.issues[0]?.message ?? "Nombre inválido");
      return;
    }
    setError(null);
    update.mutate({ id: user.id, fullName: name.data, specialty: form.specialty, professionalId: form.professionalId });
  };

  return (
    <Modal title="Datos del usuario" subtitle={`@${user.username}`} onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nombre completo" error={error ?? undefined}>
          <Input value={form.fullName} onChange={set("fullName")} autoComplete="off" />
        </Field>
        <Field label="Especialidad" hint="Sale en la agenda y en el récipe.">
          <Input value={form.specialty} onChange={set("specialty")} autoComplete="off" />
        </Field>
        <Field label="Matrícula profesional" hint="Sale en el récipe, por ejemplo: MPPS 123456 · CMZ 7890.">
          <Input value={form.professionalId} onChange={set("professionalId")} autoComplete="off" />
        </Field>
        {update.isError ? <Notice>{errorMessage(update.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={update.isPending}>
            Guardar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ResetSecondFactor({ user, onClose }: { user: User; onClose: () => void }) {
  const trpc = useTRPC();
  const [code, setCode] = useState("");
  const reset = useMutation(
    trpc.users.resetSecondFactor.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        onClose();
      },
    }),
  );
  return (
    <Modal title="Quitar el segundo factor" subtitle={`${user.fullName} volverá a entrar solo con su contraseña y tendrá que activarlo de nuevo. Sus sesiones abiertas se cierran.`} onClose={onClose} size="sm">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          reset.mutate({ id: user.id, ...(code.trim() ? { code } : {}) });
        }}
        className="space-y-4"
      >
        <p className="text-[15px] text-ink-2">Hazlo solo si confirmaste en persona que perdió o cambió su teléfono.</p>
        <ConfirmCode value={code} onChange={setCode} />
        {reset.isError ? <Notice>{errorMessage(reset.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={reset.isPending}>
            Quitar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function ResetPassword({ user, onClose }: { user: User; onClose: () => void }) {
  const trpc = useTRPC();
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const reset = useMutation(trpc.users.resetPassword.mutationOptions({ onSuccess: onClose }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = passwordSchema.safeParse(password);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Contraseña inválida");
      return;
    }
    setError(null);
    reset.mutate({ id: user.id, password, ...(code.trim() ? { code } : {}) });
  };

  return (
    <Modal title="Restablecer contraseña" subtitle={`${user.fullName} tendrá que entrar con la nueva contraseña.`} onClose={onClose} size="sm">
      <form onSubmit={submit} noValidate className="space-y-4">
        <Field label="Nueva contraseña" error={error ?? undefined} hint="Mínimo 10 caracteres, con letras y números.">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="new-password" />
        </Field>
        <ConfirmCode value={code} onChange={setCode} />
        {reset.isError ? <Notice>{errorMessage(reset.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={reset.isPending}>
            Guardar
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function Users() {
  const trpc = useTRPC();
  const me = useSession();
  const [creating, setCreating] = useState(false);
  const [resetting, setResetting] = useState<User | null>(null);
  const [unlinking, setUnlinking] = useState<User | null>(null);
  const [editing, setEditing] = useState<User | null>(null);

  const list = useQuery(trpc.users.list.queryOptions());
  const update = useMutation(trpc.users.update.mutationOptions({ onSettled: () => queryClient.invalidateQueries() }));

  return (
    <>
      <PageHeader
        title="Usuarios"
        subtitle="Cada rol ve solo los módulos que necesita. El estetoscopio marca a quién se le pueden asignar citas."
        actions={
          <Button onClick={() => setCreating(true)} icon={<Plus className="size-[18px]" />}>
            Nuevo usuario
          </Button>
        }
      />

      {update.isError ? (
        <div className="mb-4">
          <Notice>{errorMessage(update.error)}</Notice>
        </div>
      ) : null}

      <Card className="!p-3 sm:!p-4">
        {list.isPending ? (
          <div className="grid place-items-center py-20">
            <Spinner className="size-7" />
          </div>
        ) : list.isError ? (
          <EmptyState icon={<UserCog className="size-6" />} title="No se pudo cargar la lista" text={errorMessage(list.error)} />
        ) : (
          <ul>
            {list.data.map((user) => {
              const isMe = user.id === me.id;
              return (
                <li key={user.id} className="flex flex-wrap items-center gap-3 border-b border-line px-2 py-3.5 last:border-0 sm:flex-nowrap sm:gap-4 sm:px-3">
                  <Avatar text={initials(user.fullName)} solid={user.active} />
                  <button
                    type="button"
                    onClick={() => setEditing(user)}
                    title="Editar nombre, especialidad y matrícula"
                    className="group min-w-0 flex-1 basis-40 rounded-2xl text-left"
                  >
                    <p className="flex items-center gap-2 truncate text-[15px] font-medium sm:text-base">
                      <span className={user.active ? "truncate" : "truncate text-ink-3 line-through"}>{user.fullName}</span>
                      <Pencil className="size-3.5 shrink-0 text-ink-3 transition group-hover:text-ink" aria-hidden />
                      {isMe ? <Badge>Tú</Badge> : null}
                      {user.secondFactor ? <Badge>2 pasos</Badge> : null}
                      {user.locked ? (
                        <Badge solid>
                          <Lock className="size-3" /> Bloqueado
                        </Badge>
                      ) : null}
                    </p>
                    <p className="truncate text-[13px] text-ink-3">
                      @{user.username}
                      {user.attends ? ` · ${user.specialty || "atiende pacientes"}` : ""} · {user.lastLoginAt ? `último ingreso ${timeAgo(user.lastLoginAt)}` : "nunca ha ingresado"}
                    </p>
                  </button>
                  <div className="flex w-full items-center gap-2 sm:w-auto">
                    <Select
                      label={`Rol de ${user.fullName}`}
                      value={user.role}
                      onChange={(role) => update.mutate({ id: user.id, role })}
                      options={ROLE_OPTIONS}
                      className="!h-11 min-w-0 flex-1 sm:w-44 sm:flex-none"
                    />
                    <IconButton
                      label={user.attends ? `${user.fullName} atiende pacientes. Tocar para quitarlo de la agenda` : `Marcar que ${user.fullName} atiende pacientes`}
                      active={user.attends}
                      onClick={() => update.mutate({ id: user.id, attends: !user.attends })}
                    >
                      <Stethoscope className="size-[18px]" />
                    </IconButton>
                    <IconButton label={`Restablecer contraseña de ${user.fullName}`} onClick={() => setResetting(user)}>
                      <KeyRound className="size-[18px]" />
                    </IconButton>
                    {user.secondFactor && !isMe ? (
                      <IconButton label={`Quitar el segundo factor de ${user.fullName} (perdió su teléfono)`} onClick={() => setUnlinking(user)}>
                        <SmartphoneNfc className="size-[18px]" />
                      </IconButton>
                    ) : null}
                    <Switch
                      checked={user.active}
                      disabled={isMe}
                      onChange={(active) => update.mutate({ id: user.id, active })}
                      label={user.active ? `Desactivar a ${user.fullName}` : `Activar a ${user.fullName}`}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {creating ? <NewUser onClose={() => setCreating(false)} /> : null}
      {editing ? <EditUser user={editing} onClose={() => setEditing(null)} /> : null}
      {resetting ? <ResetPassword user={resetting} onClose={() => setResetting(null)} /> : null}
      {unlinking ? <ResetSecondFactor user={unlinking} onClose={() => setUnlinking(null)} /> : null}
    </>
  );
}
