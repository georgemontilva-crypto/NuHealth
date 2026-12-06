import { useMutation, useQuery } from "@tanstack/react-query";
import { Check, CircleCheck, Copy } from "lucide-react";
import { type FormEvent, useState } from "react";
import { LICENSE_STATE_LABELS, PLAN_LABELS, type LicenseStatus } from "@nuhealth/shared";
import { errorMessage, queryClient, useTRPC } from "../lib/api";
import { copyText } from "../lib/format";
import { Badge, Button, Card, CardTitle, Field, IconButton, Notice, Spinner, Textarea } from "./ui";

/** Frase que explica el estado de la licencia en palabras simples. */
export function licenseSummary(status: LicenseStatus): string {
  const days = status.daysLeft ?? 0;
  const plural = days === 1 ? "día" : "días";
  switch (status.state) {
    case "desarrollo":
      return "Este servidor corre en modo desarrollo y no verifica licencias.";
    case "prueba":
      return `Periodo de prueba: ${days === 1 ? "queda" : "quedan"} ${days} ${plural}. Después el sistema pasa a solo lectura.`;
    case "activa":
      return `Licencia activa. Vence en ${days} ${plural}.`;
    case "gracia":
      return `La licencia venció. ${days === 1 ? "Queda" : "Quedan"} ${days} ${plural} antes de pasar a solo lectura.`;
    case "vencida":
      return "La licencia venció. El sistema está en solo lectura: se puede consultar, imprimir y respaldar.";
    case "sin_licencia":
      return "El periodo de prueba terminó. El sistema está en solo lectura: se puede consultar, imprimir y respaldar.";
    case "reloj":
      return "La fecha de este equipo fue atrasada. Corrige la fecha y la hora para volver a registrar datos.";
  }
}

export default function LicenseCard({ className }: { className?: string }) {
  const trpc = useTRPC();
  const status = useQuery(trpc.license.status.queryOptions());
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const install = useMutation(
    trpc.license.install.mutationOptions({
      onSuccess: () => {
        setCode("");
        void queryClient.invalidateQueries();
      },
    }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    install.mutate({ code });
  };

  const data = status.data;

  return (
    <Card className={className}>
      <CardTitle action={data ? <Badge solid={data.readOnly || data.state === "activa"}>{LICENSE_STATE_LABELS[data.state]}</Badge> : undefined}>
        Licencia
      </CardTitle>

      {status.isPending ? (
        <div className="grid place-items-center py-10">
          <Spinner />
        </div>
      ) : !data ? (
        <Notice>{errorMessage(status.error)}</Notice>
      ) : (
        <div className="space-y-5">
          <p className="text-[15px] text-ink-2">{licenseSummary(data)}</p>
          {data.problem ? <Notice>{data.problem}</Notice> : null}

          {data.plan ? (
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Clínica</dt>
                <dd className="truncate font-medium">{data.clinic}</dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="text-ink-2">Plan</dt>
                <dd>
                  <Badge>
                    {PLAN_LABELS[data.plan]} · {data.seats} {data.seats === 1 ? "equipo" : "equipos"}
                  </Badge>
                </dd>
              </div>
              {data.expiresAt ? (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-ink-2">Vence</dt>
                  <dd className="font-medium">{data.expiresAt.toLocaleDateString("es-VE", { day: "numeric", month: "long", year: "numeric" })}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}

          <div className="flex items-center justify-between gap-3 rounded-2xl bg-field py-2 pl-4 pr-2">
            <div className="min-w-0">
              <p className="text-xs text-ink-3">Código de este equipo</p>
              <p className="tabular select-all truncate font-mono text-[15px] font-semibold">{data.serverId}</p>
            </div>
            <IconButton label="Copiar el código de este equipo" surface onClick={async () => setCopied(await copyText(data.serverId))} className="size-10">
              {copied ? <Check className="size-[18px]" /> : <Copy className="size-[18px]" />}
            </IconButton>
          </div>

          {data.state !== "desarrollo" ? (
            <form onSubmit={submit} className="space-y-3 border-t border-line pt-5">
              <Field label="Instalar o renovar licencia" hint="Envía el código de este equipo a tu proveedor y pega aquí la licencia que recibas.">
                <Textarea
                  value={code}
                  onChange={(e) => {
                    install.reset();
                    setCode(e.target.value);
                  }}
                  rows={3}
                  placeholder="NH1.…"
                  spellCheck={false}
                  className="font-mono text-[13px]"
                />
              </Field>
              {install.isError ? <Notice>{errorMessage(install.error)}</Notice> : null}
              <div className="flex flex-wrap items-center gap-4">
                <Button type="submit" variant="secondary" loading={install.isPending} disabled={code.trim().length < 20}>
                  Instalar licencia
                </Button>
                {install.isSuccess ? (
                  <p role="status" className="flex items-center gap-2 text-sm font-medium">
                    <CircleCheck className="size-4" /> Licencia instalada
                  </p>
                ) : null}
              </div>
            </form>
          ) : null}
        </div>
      )}
    </Card>
  );
}
