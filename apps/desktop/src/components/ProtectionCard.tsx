import { useQuery } from "@tanstack/react-query";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { useTRPC } from "../lib/api";
import { Badge, Card, CardTitle, Notice, Spinner } from "./ui";

const DISK_LABELS = { protegido: "Cifrado", en_proceso: "Cifrando", sin_proteger: "Sin cifrar", desconocido: "Sin verificar" } as const;

function Row({ ok, title, text }: { ok: boolean; title: string; text: string }) {
  const Icon = ok ? ShieldCheck : ShieldAlert;
  return (
    <div className="flex items-start gap-3">
      <span className={ok ? "grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2" : "grid size-10 shrink-0 place-items-center rounded-full bg-invert text-on-invert"}>
        <Icon className="size-[18px]" aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-[15px] font-medium">{title}</p>
        <p className="mt-0.5 text-sm leading-relaxed text-ink-2">{text}</p>
      </div>
    </div>
  );
}

/** Protección de lo que está guardado en la computadora del servidor: disco cifrado y claves. */
export default function ProtectionCard() {
  const trpc = useTRPC();
  const protection = useQuery(trpc.system.protection.queryOptions(undefined, { staleTime: 5 * 60_000 }));
  const data = protection.data;
  const tool = data?.disk.tool ?? "el cifrado del sistema operativo";
  const volume = data?.disk.volume ? ` (unidad ${data.disk.volume})` : "";

  return (
    <Card>
      <CardTitle action={data ? <Badge solid={data.disk.state === "protegido"}>{DISK_LABELS[data.disk.state]}</Badge> : undefined}>Datos en este equipo</CardTitle>
      {protection.isPending ? (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      ) : !data ? (
        <Notice>No se pudo consultar la protección de los datos.</Notice>
      ) : (
        <div className="space-y-4">
          {data.disk.state === "sin_proteger" ? (
            <Notice>
              El disco del servidor{volume} no está cifrado. Si roban o se llevan esta computadora, las historias se pueden leer.{" "}
              {data.platform === "win32"
                ? "Activa BitLocker: Inicio → escribe “BitLocker” → Administrar BitLocker → Activar, y guarda la clave de recuperación fuera del equipo."
                : `Activa ${tool} antes de usar el sistema con pacientes.`}
            </Notice>
          ) : null}
          <Row
            ok={data.disk.state === "protegido"}
            title="Disco del servidor"
            text={
              data.disk.state === "protegido"
                ? `Cifrado con ${tool}${volume}. Sin la contraseña del equipo, el disco no se puede leer.`
                : data.disk.state === "en_proceso"
                  ? `${tool} todavía está cifrando el disco${volume}. Deja el equipo encendido hasta que termine.`
                  : data.disk.state === "sin_proteger"
                    ? "Sin cifrar: es lo que protege los datos si se pierde la computadora."
                    : "No se pudo comprobar en este sistema. Confirma con quien administra el equipo que el disco esté cifrado."
            }
          />
          <Row
            ok={data.secrets === "windows"}
            title="Claves del sistema"
            text={
              data.secrets === "windows"
                ? "La clave de los respaldos y las de la conexión cifrada están protegidas por Windows: copiadas a otro equipo no se pueden abrir."
                : "La clave de los respaldos y las de la conexión cifrada están en archivos que solo puede leer la cuenta del servidor. En Windows quedan además protegidas por el sistema."
            }
          />
        </div>
      )}
    </Card>
  );
}
