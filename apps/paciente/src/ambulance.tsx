import { LoaderCircle, MapPin, MapPinOff, Phone } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { Me } from "./api";
import { Button, Field, Input, Notice, Sheet, fmt } from "./ui";

type Patient = NonNullable<Me["patient"]>;
type Place = { state: "buscando" } | { state: "lista"; lat: number; lng: number; accuracy: number } | { state: "sin_ubicacion"; why: string };

/** Pide una ambulancia enviando la ubicación del teléfono. El botón de llamar está siempre a la vista. */
export function Ambulance({ me, patient, send, refresh, onClose }: { me: Me; patient: Patient; send: (payload: Record<string, unknown>) => Promise<string>; refresh: () => Promise<void>; onClose: () => void }) {
  const [place, setPlace] = useState<Place>({ state: "buscando" });
  const [form, setForm] = useState({ note: "", phone: "", address: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentId, setSentId] = useState<string | null>(null);
  const phone = me.clinic.emergencyPhone || me.clinic.phone;

  useEffect(() => {
    if (!("geolocation" in navigator)) return setPlace({ state: "sin_ubicacion", why: "Este teléfono no entrega la ubicación." });
    let alive = true;
    navigator.geolocation.getCurrentPosition(
      (p) => alive && setPlace({ state: "lista", lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => alive && setPlace({ state: "sin_ubicacion", why: e.code === e.PERMISSION_DENIED ? "No diste permiso para usar la ubicación." : "No se pudo obtener la ubicación." }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 30_000 },
    );
    return () => {
      alive = false;
    };
  }, []);

  // Enviada la solicitud, se consulta cada pocos segundos hasta que la clínica responda.
  useEffect(() => {
    if (!sentId) return;
    const timer = setInterval(() => void refresh(), 4_000);
    return () => clearInterval(timer);
  }, [sentId, refresh]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (place.state !== "lista" && form.address.trim().length < 5) return setError("Escribe dónde estás: calle, edificio, piso, un punto de referencia.");
    setBusy(true);
    setError(null);
    try {
      setSentId(await send({ ...(place.state === "lista" ? { lat: place.lat, lng: place.lng, accuracy: place.accuracy } : {}), address: form.address, note: form.note, phone: form.phone }));
      await refresh();
    } catch (problem) {
      setError(`${problem instanceof Error ? problem.message : "No se pudo enviar."} Llama por teléfono.`);
    } finally {
      setBusy(false);
    }
  };

  const call = phone ? (
    <a href={`tel:${phone.replace(/[^+\d]/g, "")}`} className="inline-flex h-[56px] w-full items-center justify-center gap-2 rounded-full bg-invert text-[17px] font-semibold text-on-invert">
      <Phone className="size-5" aria-hidden />
      Llamar al {phone}
    </a>
  ) : null;

  if (sentId) {
    const request = me.requests.find((r) => r.id === sentId);
    const record = (patient.emergencies ?? []).find((x) => x.id === sentId);
    const attended = Boolean(record?.attendedAt);
    const received = request?.status === "aceptada" || Boolean(record);
    const rejected = request?.status === "rechazada";
    return (
      <Sheet title="Solicitud de ambulancia" onClose={onClose}>
        <div className="rounded-2xl bg-field px-4 py-4" aria-live="polite">
          <p className="flex items-center gap-2 text-[17px] font-semibold">
            {!received && !rejected ? <LoaderCircle className="size-5 animate-spin" aria-hidden /> : null}
            {rejected ? "La clínica no pudo recibirla" : attended ? "La clínica ya te está atendiendo" : received ? "La clínica recibió tu solicitud" : "Enviada. La clínica todavía no la recibe"}
          </p>
          <p className="mt-1.5 text-sm leading-relaxed text-ink-2">
            {rejected
              ? `${request?.message ?? ""} Llama ahora.`
              : attended
                ? `Respondieron a las ${fmt.time(record!.attendedAt!)} · mantén el teléfono a la mano`
                : received
                  ? "Están viendo tu ubicación. Si no te llaman en dos minutos, llama tú."
                  : "Si en un minuto sigue así, la clínica puede estar sin internet: llama por teléfono."}
          </p>
        </div>
        <div className="mt-4 space-y-2">
          {call}
          <Button variant="secondary" onClick={onClose}>
            Cerrar
          </Button>
        </div>
        <p className="mt-4 text-[13px] leading-relaxed text-ink-3">Si la vida de alguien corre peligro, llama también al número de emergencias de tu zona.</p>
      </Sheet>
    );
  }

  return (
    <Sheet title="Pedir ambulancia" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {call}
        <p className="text-sm leading-relaxed text-ink-2">Llamar es lo más rápido. Si no puedes hablar, envía la solicitud: {me.clinic.name || "la clínica"} recibe un aviso con tu ubicación.</p>
        <div className="flex items-start gap-3 rounded-2xl bg-field px-4 py-3">
          {place.state === "buscando" ? <LoaderCircle className="mt-0.5 size-5 shrink-0 animate-spin" aria-hidden /> : place.state === "lista" ? <MapPin className="mt-0.5 size-5 shrink-0" aria-hidden /> : <MapPinOff className="mt-0.5 size-5 shrink-0" aria-hidden />}
          <p className="text-sm leading-relaxed">
            {place.state === "buscando"
              ? "Buscando tu ubicación… Si el teléfono pregunta, permite usarla."
              : place.state === "lista"
                ? `Ubicación lista, con un margen de ${Math.max(1, Math.round(place.accuracy))} metros.`
                : `${place.why} Escribe abajo dónde estás.`}
          </p>
        </div>
        <Field label={place.state === "lista" ? "Dirección o referencia (opcional)" : "¿Dónde estás?"} hint="Calle, edificio, piso, un punto de referencia.">
          <Input value={form.address} onChange={(e) => (setError(null), setForm((f) => ({ ...f, address: e.target.value })))} maxLength={300} autoComplete="street-address" />
        </Field>
        <Field label="¿Qué pasa? (opcional)">
          <Input value={form.note} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} maxLength={300} autoComplete="off" placeholder="Dolor en el pecho, caída, no respira bien…" />
        </Field>
        <Field label="Teléfono para devolverte la llamada (opcional)">
          <Input value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} maxLength={40} inputMode="tel" autoComplete="tel" />
        </Field>
        {error ? <Notice>{error}</Notice> : null}
        <Button type="submit" variant="secondary" loading={busy} disabled={place.state === "buscando"}>
          Enviar solicitud de ambulancia
        </Button>
      </form>
    </Sheet>
  );
}
