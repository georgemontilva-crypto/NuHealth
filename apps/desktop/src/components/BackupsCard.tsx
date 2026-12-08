import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, CircleCheck, Copy, Download, HardDriveDownload, KeyRound } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { backupConfigInput } from "@nuhealth/shared";
import { downloadBackup, errorMessage, queryClient, useTRPC } from "../lib/api";
import { copyText, formatBytes, formatDateTime, timeAgo } from "../lib/format";
import PasswordInput from "./PasswordInput";
import { ConfirmCode } from "./SecondFactor";
import Select from "./Select";
import { Badge, Button, Card, CardTitle, Field, IconButton, Input, Modal, Notice, Spinner, Switch } from "./ui";

/** Muestra la clave de recuperación y obliga a confirmar que se guardó antes de cerrar. */
function RecoveryKeyModal({ recoveryKey, first, onClose }: { recoveryKey: string; first: boolean; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [confirmed, setConfirmed] = useState(!first);

  return (
    <Modal
      title="Clave de recuperación"
      subtitle="Con esta clave se abren los respaldos. Sin ella nadie puede restaurarlos, ni siquiera el proveedor."
      onClose={confirmed ? onClose : () => undefined}
      size="sm"
    >
      <div className="space-y-5">
        <p className="tabular select-all break-all rounded-2xl bg-field px-4 py-5 text-center font-mono text-[19px] font-semibold leading-relaxed tracking-wide">
          {recoveryKey}
        </p>
        <Button
          variant="secondary"
          className="w-full"
          onClick={async () => setCopied(await copyText(recoveryKey))}
          icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        >
          {copied ? "Copiada" : "Copiar"}
        </Button>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-2">
          <li>Escríbela o imprímela y guárdala fuera de esta computadora.</li>
          <li>Si el equipo se daña o lo roban, la necesitas para recuperar los datos en otro.</li>
        </ul>
        {first ? (
          <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-line p-4 text-sm font-medium">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 size-5 accent-[var(--nh-ink)]" />
            Ya guardé la clave en un lugar seguro.
          </label>
        ) : null}
        <Button className="w-full" disabled={!confirmed} onClick={onClose}>
          Listo
        </Button>
      </div>
    </Modal>
  );
}

/** Pide la contraseña antes de volver a mostrar la clave. */
function RevealKeyModal({ onClose, onKey }: { onClose: () => void; onKey: (key: string) => void }) {
  const trpc = useTRPC();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const reveal = useMutation(trpc.backups.revealKey.mutationOptions({ onSuccess: ({ recoveryKey }) => onKey(recoveryKey) }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    reveal.mutate({ password, ...(code.trim() ? { code } : {}) });
  };
  return (
    <Modal title="Ver la clave de recuperación" subtitle="Escribe tu contraseña para confirmar que eres tú." onClose={onClose} size="sm">
      <form onSubmit={submit} className="space-y-4">
        <Field label="Tu contraseña">
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoFocus autoComplete="current-password" required />
        </Field>
        <ConfirmCode value={code} onChange={setCode} />
        {reveal.isError ? <Notice>{errorMessage(reveal.error)}</Notice> : null}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" loading={reveal.isPending}>
            Mostrar clave
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function BackupsCard({ className }: { className?: string }) {
  const trpc = useTRPC();
  const status = useQuery(trpc.backups.status.queryOptions());
  const [shownKey, setShownKey] = useState<{ key: string; first: boolean } | null>(null);
  const [revealing, setRevealing] = useState(false);
  const [form, setForm] = useState({ dir: "", auto: true, hour: 12, keep: 30 });
  const [formError, setFormError] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (status.data) {
      setForm({ dir: status.data.customDir ?? "", auto: status.data.auto, hour: status.data.hour, keep: status.data.keep });
    }
  }, [status.data]);

  const refresh = () => queryClient.invalidateQueries();
  const enable = useMutation(
    trpc.backups.enable.mutationOptions({
      onSuccess: ({ recoveryKey }) => {
        setShownKey({ key: recoveryKey, first: true });
        void refresh();
      },
    }),
  );
  const runNow = useMutation(trpc.backups.runNow.mutationOptions({ onSettled: refresh }));
  const testRestore = useMutation(trpc.backups.testRestore.mutationOptions({ onSettled: refresh }));
  const configure = useMutation(trpc.backups.configure.mutationOptions({ onSuccess: refresh }));

  const saveConfig = (e: FormEvent) => {
    e.preventDefault();
    const parsed = backupConfigInput.safeParse(form);
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? "Revisa los datos");
      return;
    }
    setFormError(null);
    configure.mutate(parsed.data);
  };

  const download = async (name: string) => {
    setDownloadError(null);
    try {
      await downloadBackup(name);
    } catch (error) {
      setDownloadError(error instanceof Error ? error.message : "No se pudo descargar el respaldo.");
    }
  };

  const data = status.data;

  return (
    <Card className={className}>
      <CardTitle
        action={data ? <Badge solid={data.enabled && !data.overdue}>{!data.enabled ? "Sin activar" : data.overdue ? "Atrasado" : "Al día"}</Badge> : undefined}
      >
        Respaldos
      </CardTitle>

      {status.isPending ? (
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      ) : !data ? (
        <Notice>{errorMessage(status.error)}</Notice>
      ) : !data.enabled ? (
        <div className="space-y-4">
          <p className="text-[15px] text-ink-2">
            Cada día se guarda una copia cifrada de todos los datos. Al activarlos recibirás una clave de recuperación: es lo único que abre los
            respaldos.
          </p>
          {enable.isError ? <Notice>{errorMessage(enable.error)}</Notice> : null}
          <Button onClick={() => enable.mutate()} loading={enable.isPending} icon={<HardDriveDownload className="size-[18px]" />}>
            Activar respaldos
          </Button>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-3">
            <p className="text-[15px]">
              {data.lastAt ? (
                <>
                  Último respaldo <span className="font-semibold">{timeAgo(data.lastAt)}</span>.
                </>
              ) : (
                "Todavía no hay ningún respaldo."
              )}
            </p>
            {data.overdue ? <Notice>Han pasado más de {data.overdueDays} días sin respaldo. Revisa que el disco de destino esté conectado.</Notice> : null}
            {data.lastError ? <Notice>El último intento falló: {data.lastError}</Notice> : null}
            {runNow.isError ? <Notice>{errorMessage(runNow.error)}</Notice> : null}
            {data.restoreTest?.error ? (
              <Notice>
                La prueba de restauración falló: {data.restoreTest.error}. Haz un respaldo nuevo y vuelve a probar; si sigue fallando, revisa el disco de destino.
              </Notice>
            ) : (
              <p className="text-sm text-ink-2">
                {data.restoreTest
                  ? `Restauración probada ${timeAgo(data.restoreTest.at)}: el respaldo se abrió completo en una base de prueba.`
                  : "La restauración todavía no se ha probado. Se prueba sola cada semana, o ahora con el botón."}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => runNow.mutate()} loading={runNow.isPending} icon={<HardDriveDownload className="size-[18px]" />}>
                Respaldar ahora
              </Button>
              <Button variant="secondary" onClick={() => testRestore.mutate()} loading={testRestore.isPending} disabled={!data.lastAt}>
                Probar restauración
              </Button>
              <Button variant="secondary" onClick={() => setRevealing(true)} icon={<KeyRound className="size-[18px]" />}>
                Ver clave
              </Button>
            </div>
          </div>

          <form onSubmit={saveConfig} noValidate className="grid gap-4 border-t border-line pt-5 sm:grid-cols-2">
            <Field label="Carpeta de destino" className="sm:col-span-2" hint={`Un disco externo es lo más seguro. Si se deja vacío: ${data.defaultDir}`}>
              <Input
                value={form.dir}
                onChange={(e) => {
                  configure.reset();
                  setForm((f) => ({ ...f, dir: e.target.value }));
                }}
                placeholder="E:\RespaldosNuHealth"
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
            <Field label="Hora del respaldo diario">
              <Select
                label="Hora del respaldo diario"
                value={String(form.hour)}
                onChange={(hour) => setForm((f) => ({ ...f, hour: Number(hour) }))}
                disabled={!form.auto}
                options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }))}
              />
            </Field>
            <Field label="Respaldos que se conservan">
              <Input
                type="number"
                min={3}
                max={365}
                value={form.keep}
                onChange={(e) => setForm((f) => ({ ...f, keep: Number(e.target.value) }))}
              />
            </Field>
            <div className="flex items-center justify-between gap-4 rounded-2xl bg-field px-4 py-3 sm:col-span-2">
              <span className="text-[15px] font-medium">Respaldo automático diario</span>
              <Switch checked={form.auto} onChange={(auto) => setForm((f) => ({ ...f, auto }))} label="Respaldo automático diario" />
            </div>
            <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
              <Button type="submit" variant="secondary" loading={configure.isPending}>
                Guardar ajustes
              </Button>
              {configure.isSuccess ? (
                <p role="status" className="flex items-center gap-2 text-sm font-medium">
                  <CircleCheck className="size-4" /> Ajustes guardados
                </p>
              ) : null}
            </div>
            {formError || configure.isError ? (
              <div className="sm:col-span-2">
                <Notice>{formError ?? errorMessage(configure.error)}</Notice>
              </div>
            ) : null}
          </form>

          {data.files.length > 0 ? (
            <div className="border-t border-line pt-5">
              <p className="mb-2 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">Últimos respaldos</p>
              {downloadError ? <Notice>{downloadError}</Notice> : null}
              <ul>
                {data.files.slice(0, 5).map((file) => (
                  <li key={file.name} className="flex items-center gap-3 border-b border-line py-2.5 last:border-0">
                    <div className="min-w-0 flex-1">
                      <p className="tabular truncate text-sm font-medium">{formatDateTime(file.createdAt)}</p>
                      <p className="truncate text-xs text-ink-3">
                        {file.name} · {formatBytes(file.size)}
                      </p>
                    </div>
                    <IconButton label={`Descargar ${file.name}`} onClick={() => download(file.name)} className="size-10">
                      <Download className="size-[18px]" />
                    </IconButton>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}

      {revealing ? (
        <RevealKeyModal
          onClose={() => setRevealing(false)}
          onKey={(key) => {
            setRevealing(false);
            setShownKey({ key, first: false });
          }}
        />
      ) : null}
      {shownKey ? <RecoveryKeyModal recoveryKey={shownKey.key} first={shownKey.first} onClose={() => setShownKey(null)} /> : null}
    </Card>
  );
}
