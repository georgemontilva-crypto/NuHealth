import { RefreshCw, WifiOff } from "lucide-react";
import { type FormEvent, useState } from "react";
import AuthLayout from "../components/AuthLayout";
import { Button, Field, Input } from "../components/ui";
import { getServerUrl, isDesktopApp, setServerUrl } from "../lib/api";

/** Se muestra cuando la interfaz no logra hablar con el servidor local de la clínica. */
export default function Connect({ onRetry }: { onRetry: () => void }) {
  const [url, setUrl] = useState(getServerUrl());

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setServerUrl(url);
    // La dirección se lee al arrancar, así que se recarga la interfaz.
    window.location.reload();
  };

  return (
    <AuthLayout
      title="Sin conexión con el servidor"
      subtitle="No se pudo contactar el servidor local de la clínica. Revisa que el equipo servidor esté encendido y en la misma red."
    >
      <div className="mb-6 grid size-14 place-items-center rounded-full bg-field text-ink-2">
        <WifiOff className="size-6" />
      </div>
      {isDesktopApp ? (
        <form onSubmit={onSubmit} className="space-y-4">
          <Field label="Dirección del servidor" hint="En el equipo del servidor: http://localhost:4400. Desde otro equipo: https://192.168.1.10:4443">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} inputMode="url" spellCheck={false} autoCapitalize="none" />
          </Field>
          <Button type="submit" size="lg" className="w-full">
            Guardar y reintentar
          </Button>
        </form>
      ) : (
        <Button size="lg" className="w-full" onClick={onRetry} icon={<RefreshCw className="size-[18px]" />}>
          Reintentar
        </Button>
      )}
    </AuthLayout>
  );
}
