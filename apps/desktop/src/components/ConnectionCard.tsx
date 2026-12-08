import { useQuery } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, LockKeyhole, LockKeyholeOpen } from "lucide-react";
import { useState } from "react";
import { getServerUrl, useTRPC } from "../lib/api";
import { copyText, formatDay } from "../lib/format";
import { Badge, Card, CardTitle, IconButton, Notice, Spinner } from "./ui";

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Direcciones IPv4 de la red (ni la propia computadora ni nombres): son las que se escriben en otros equipos. */
const networkHosts = (hosts: string[]) => hosts.filter((h) => /^\d+\.\d+\.\d+\.\d+$/.test(h) && !h.startsWith("127."));

/** Conexión cifrada: desde qué direcciones se entra seguro y cómo preparar otros equipos. */
export default function ConnectionCard() {
  const trpc = useTRPC();
  const connection = useQuery(trpc.system.connection.queryOptions());
  const [copied, setCopied] = useState<string | null>(null);
  const data = connection.data;

  const copy = async (text: string) => {
    if (await copyText(text)) {
      setCopied(text);
      setTimeout(() => setCopied(null), 1800);
    }
  };

  return (
    <Card>
      <CardTitle
        action={
          data ? (
            <Badge solid={data.secure}>
              {data.secure ? <LockKeyhole className="size-3" aria-hidden /> : <LockKeyholeOpen className="size-3" aria-hidden />}
              {data.secure ? "Cifrada" : data.local ? "En este equipo" : "Sin cifrar"}
            </Badge>
          ) : undefined
        }
      >
        Conexión segura
      </CardTitle>

      {connection.isPending ? (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      ) : !data ? (
        <Notice>No se pudo consultar el estado de la conexión.</Notice>
      ) : !data.tls ? (
        <Notice>La conexión cifrada está apagada en este servidor: lo que viaja por la red de la clínica se puede leer. Actívala antes de usar el sistema con pacientes.</Notice>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-ink-2">
            Todo lo que viaja por la red de la clínica va cifrado. En cada computadora o teléfono se instala una sola vez el certificado de la clínica y se entra por una de estas direcciones.
          </p>
          <ul className="space-y-2">
            {networkHosts(data.tls.hosts).map((host) => {
              const url = `https://${host}:${data.tls?.httpsPort}`;
              return (
                <li key={host} className="flex items-center gap-2 rounded-2xl bg-field py-1.5 pl-4 pr-1.5">
                  <span className="tabular min-w-0 flex-1 truncate text-[15px] font-medium">{url}</span>
                  <IconButton label={`Copiar ${url}`} surface onClick={() => copy(url)} className="size-9">
                    {copied === url ? <Check className="size-4" /> : <Copy className="size-4" />}
                  </IconButton>
                </li>
              );
            })}
            {networkHosts(data.tls.hosts).length === 0 ? <li className="text-sm text-ink-3">Este equipo no está conectado a una red.</li> : null}
          </ul>
          <a
            href={`${getServerUrl()}/certificado`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-2 rounded-full bg-field px-4 text-[13px] font-medium transition hover:bg-line"
          >
            <ExternalLink className="size-4" aria-hidden />
            Preparar otro equipo
          </a>
          <dl className="space-y-3 border-t border-line pt-4 text-sm">
            <div>
              <dt className="text-ink-2">Huella del certificado de la clínica</dt>
              <dd className="tabular mt-1 break-all text-[13px] font-medium leading-relaxed">{data.tls.fingerprint}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-ink-2">El certificado del servidor se renueva solo</dt>
              <dd>
                <Badge>vence {formatDay(isoDay(data.tls.expiresAt))}</Badge>
              </dd>
            </div>
          </dl>
        </div>
      )}
    </Card>
  );
}
