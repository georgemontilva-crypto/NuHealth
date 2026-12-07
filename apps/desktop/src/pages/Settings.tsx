import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, CircleCheck, FlaskConical, LogOut, Monitor, Moon, ShieldCheck, Sun, UserCog } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import Select from "../components/Select";
import { Link } from "react-router";
import { COUNTRIES, ROLE_LABELS, changePasswordInput, clinicInput, country as countryInfo, type CountryCode } from "@nuhealth/shared";
import BackupsCard from "../components/BackupsCard";
import LicenseCard from "../components/LicenseCard";
import PasswordInput from "../components/PasswordInput";
import { Avatar, Badge, Button, Card, CardTitle, Field, Input, Notice, PageHeader, Segmented } from "../components/ui";
import { endSession, errorMessage, getServerUrl, queryClient, useTRPC } from "../lib/api";
import { initials } from "../lib/format";
import { useCan, useSession } from "../lib/session";
import { setTheme, useTheme, type Theme } from "../lib/theme";

function Saved({ children }: { children: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm font-medium">
      <CircleCheck className="size-4" /> {children}
    </p>
  );
}

function ClinicCard() {
  const trpc = useTRPC();
  const can = useCan();
  const editable = can("clinic.manage");
  const clinic = useQuery(trpc.clinic.get.queryOptions());
  const [form, setForm] = useState({ name: "", taxId: "", phone: "", address: "", country: "VE" as CountryCode });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (clinic.data) {
      setForm({
        name: clinic.data.name,
        taxId: clinic.data.taxId ?? "",
        phone: clinic.data.phone ?? "",
        address: clinic.data.address ?? "",
        country: countryInfo(clinic.data.country).code as CountryCode,
      });
    }
  }, [clinic.data]);

  const save = useMutation(trpc.clinic.update.mutationOptions({ onSuccess: () => queryClient.invalidateQueries() }));
  const set = (key: "name" | "taxId" | "phone" | "address") => (e: { target: { value: string } }) => {
    save.reset();
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = clinicInput.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
      return;
    }
    setError(null);
    save.mutate(parsed.data);
  };

  return (
    <Card>
      <CardTitle>Clínica</CardTitle>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Nombre" className="sm:col-span-2">
          <Input value={form.name} onChange={set("name")} disabled={!editable} />
        </Field>
        <Field label="País" className="sm:col-span-2" hint="Define el nombre de la identificación fiscal y los métodos de pago que ofrece la caja.">
          <Select
            label="País"
            value={form.country}
            onChange={(code) => {
              save.reset();
              setForm((f) => ({ ...f, country: code }));
            }}
            options={COUNTRIES.map((c) => ({ value: c.code, label: c.name }))}
            disabled={!editable}
          />
        </Field>
        <Field label={countryInfo(form.country).taxIdLabel}>
          <Input value={form.taxId} onChange={set("taxId")} disabled={!editable} placeholder={form.country === "VE" ? "J-00000000-0" : undefined} />
        </Field>
        <Field label="Teléfono">
          <Input value={form.phone} onChange={set("phone")} disabled={!editable} inputMode="tel" />
        </Field>
        <Field label="Dirección" className="sm:col-span-2">
          <Input value={form.address} onChange={set("address")} disabled={!editable} />
        </Field>
        {editable ? (
          <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
            <Button type="submit" loading={save.isPending}>
              Guardar
            </Button>
            {save.isSuccess ? <Saved>Datos guardados</Saved> : null}
            {error || save.isError ? <p className="text-sm font-medium">{error ?? errorMessage(save.error)}</p> : null}
          </div>
        ) : (
          <p className="text-[13px] text-ink-3 sm:col-span-2">Solo el administrador puede cambiar estos datos.</p>
        )}
      </form>
    </Card>
  );
}

function PasswordCard() {
  const trpc = useTRPC();
  const [form, setForm] = useState({ current: "", next: "", confirm: "" });
  const [error, setError] = useState<string | null>(null);
  const change = useMutation(
    trpc.auth.changePassword.mutationOptions({ onSuccess: () => setForm({ current: "", next: "", confirm: "" }) }),
  );
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    change.reset();
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = changePasswordInput.safeParse(form);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Revisa los datos");
      return;
    }
    if (form.next !== form.confirm) {
      setError("Las contraseñas nuevas no coinciden");
      return;
    }
    setError(null);
    change.mutate(parsed.data);
  };

  return (
    <Card>
      <CardTitle>Contraseña</CardTitle>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        <Field label="Contraseña actual" className="sm:col-span-2">
          <PasswordInput value={form.current} onChange={set("current")} autoComplete="current-password" />
        </Field>
        <Field label="Nueva contraseña" hint="Mínimo 10 caracteres, con letras y números.">
          <PasswordInput value={form.next} onChange={set("next")} autoComplete="new-password" />
        </Field>
        <Field label="Repite la nueva contraseña">
          <PasswordInput value={form.confirm} onChange={set("confirm")} autoComplete="new-password" />
        </Field>
        <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
          <Button type="submit" variant="secondary" loading={change.isPending}>
            Cambiar contraseña
          </Button>
          {change.isSuccess ? <Saved>Contraseña actualizada</Saved> : null}
        </div>
        {error || change.isError ? (
          <div className="sm:col-span-2">
            <Notice>{error ?? errorMessage(change.error)}</Notice>
          </div>
        ) : null}
      </form>
    </Card>
  );
}

export default function Settings() {
  const trpc = useTRPC();
  const me = useSession();
  const can = useCan();
  const { theme } = useTheme();
  const status = useQuery(trpc.system.status.queryOptions());

  const logout = useMutation(trpc.auth.logout.mutationOptions({ onSettled: endSession }));

  // Con agenda, pacientes y caja la barra del teléfono ya está llena: el laboratorio se abre desde aquí.
  const labInSettings = can("lab.view") && can("agenda.view") && can("patients.view") && can("billing.view");

  return (
    <>
      <PageHeader title="Ajustes" />
      <div className="grid items-start gap-4 lg:grid-cols-12">
        <div className="grid gap-4 lg:col-span-5">
          <Card>
            <div className="flex items-center gap-4">
              <Avatar text={initials(me.fullName)} size="lg" solid />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[19px] font-semibold tracking-[-0.02em]">{me.fullName}</p>
                <p className="truncate text-sm text-ink-3">
                  @{me.username}
                  <span className="sm:hidden"> · {ROLE_LABELS[me.role]}</span>
                </p>
              </div>
              <span className="hidden sm:block">
                <Badge>{ROLE_LABELS[me.role]}</Badge>
              </span>
            </div>
            <p className="mt-5 text-[13px] text-ink-3">La sesión se cierra sola tras {me.idleMinutes} minutos sin actividad.</p>
            <Button variant="secondary" className="mt-4 w-full" onClick={() => logout.mutate()} loading={logout.isPending} icon={<LogOut className="size-[18px]" />}>
              Cerrar sesión
            </Button>
          </Card>
          {can("users.manage") || can("audit.view") || labInSettings ? (
            <Card className="!p-2 lg:hidden">
              {labInSettings ? (
                <Link to="/laboratorio" className="flex items-center gap-3 rounded-2xl p-3 transition hover:bg-field">
                  <span className="grid size-10 place-items-center rounded-full bg-field text-ink-2">
                    <FlaskConical className="size-[18px]" />
                  </span>
                  <span className="flex-1 text-[15px] font-medium">Laboratorio</span>
                  <ChevronRight className="size-[18px] text-ink-3" />
                </Link>
              ) : null}
              {can("users.manage") ? (
                <Link to="/usuarios" className="flex items-center gap-3 rounded-2xl p-3 transition hover:bg-field">
                  <span className="grid size-10 place-items-center rounded-full bg-field text-ink-2">
                    <UserCog className="size-[18px]" />
                  </span>
                  <span className="flex-1 text-[15px] font-medium">Usuarios</span>
                  <ChevronRight className="size-[18px] text-ink-3" />
                </Link>
              ) : null}
              {can("audit.view") ? (
                <Link to="/auditoria" className="flex items-center gap-3 rounded-2xl p-3 transition hover:bg-field">
                  <span className="grid size-10 place-items-center rounded-full bg-field text-ink-2">
                    <ShieldCheck className="size-[18px]" />
                  </span>
                  <span className="flex-1 text-[15px] font-medium">Auditoría</span>
                  <ChevronRight className="size-[18px] text-ink-3" />
                </Link>
              ) : null}
            </Card>
          ) : null}
          <Card>
            <CardTitle>Apariencia</CardTitle>
            <Segmented<Theme>
              value={theme}
              onChange={setTheme}
              options={[
                { value: "light", label: "Claro", icon: <Sun className="size-4" /> },
                { value: "dark", label: "Oscuro", icon: <Moon className="size-4" /> },
                { value: "system", label: "Sistema", icon: <Monitor className="size-4" /> },
              ]}
            />
          </Card>
          <Card>
            <CardTitle>Servidor local</CardTitle>
            <dl className="space-y-3.5 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Dirección</dt>
                <dd className="truncate font-medium">{getServerUrl() || window.location.origin}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Base de datos</dt>
                <dd>
                  <Badge>{status.data?.engine === "postgres" ? "PostgreSQL" : "PostgreSQL embebido"}</Badge>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Versión</dt>
                <dd>
                  <Badge>{status.data?.version ?? "…"}</Badge>
                </dd>
              </div>
            </dl>
          </Card>
          {can("license.manage") ? <LicenseCard /> : null}
        </div>

        <div className="grid gap-4 lg:col-span-7">
          <ClinicCard />
          <PasswordCard />
          {can("backups.manage") ? <BackupsCard /> : null}
        </div>
      </div>
    </>
  );
}
