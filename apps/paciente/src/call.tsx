import { Mic, MicOff, PhoneOff, Video, VideoOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { API_BASE } from "./api";
import { Button, Card, Notice, cn, fmt } from "./ui";

/**
 * Videollamada de una cita virtual. El video va directo de un equipo al otro, cifrado por el
 * navegador; el servicio solo ayuda a que los dos lados se encuentren. No se graba.
 */
export type CallAuth = { token: string } | { key: string };
interface RoomInfo {
  role: "paciente" | "medico";
  doctorName: string;
  patientName: string;
  startsAt: string;
  opensAt: string;
  closesAt: string;
  open: boolean;
  peerPresent: boolean;
  iceServers: RTCIceServer[];
}
/** `k` identifica cada intento de conexión: lo que llega de un intento anterior se descarta. */
type Signal = { t: "hola"; r?: boolean } | { t: "oferta"; k: string; sdp: string } | { t: "respuesta"; k: string; sdp: string } | { t: "ice"; k: string; c: RTCIceCandidateInit } | { t: "adios" };

const headers = (auth: CallAuth): Record<string, string> => ("token" in auth ? { authorization: `Bearer ${auth.token}` } : { "x-sala-clave": auth.key });

async function request<T>(path: string, auth: CallAuth, body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...headers(auth), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal,
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Algo falló. Intenta de nuevo.");
  return data as T;
}

function mediaProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "No hay permiso para usar la cámara y el micrófono. Actívalo en los ajustes del navegador para esta página y vuelve a entrar.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "No se encontró una cámara o un micrófono en este equipo.";
  if (name === "NotReadableError") return "Otra aplicación está usando la cámara o el micrófono. Ciérrala y vuelve a entrar.";
  return "No se pudo abrir la cámara y el micrófono.";
}

function Live({ id, auth, info, onLeave }: { id: string; auth: CallAuth; info: RoomInfo; onLeave: () => void }) {
  const localVideo = useRef<HTMLVideoElement>(null);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [status, setStatus] = useState<"esperando" | "conectando" | "en_llamada" | "sin_conexion">("esperando");
  const [mic, setMic] = useState(true);
  const [cam, setCam] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const other = info.role === "medico" ? info.patientName || "el paciente" : info.doctorName;

  useEffect(() => {
    let alive = true;
    let pc: RTCPeerConnection | null = null;
    let pendingIce: RTCIceCandidateInit[] = [];
    let attempt = "";
    const stop = new AbortController();
    const send = (data: Signal) => request(`/api/call/${id}/send`, auth, { data }).catch(() => undefined);

    const connect = (k: string) => {
      pc?.close();
      pendingIce = [];
      attempt = k;
      const next = new RTCPeerConnection({ iceServers: info.iceServers });
      stream.current?.getTracks().forEach((track) => next.addTrack(track, stream.current!));
      next.onicecandidate = (e) => e.candidate && void send({ t: "ice", k, c: e.candidate.toJSON() });
      next.ontrack = (e) => {
        if (remoteVideo.current && e.streams[0]) remoteVideo.current.srcObject = e.streams[0];
      };
      next.onconnectionstatechange = () => {
        if (!alive || pc !== next) return;
        if (next.connectionState === "connected") setStatus("en_llamada");
        else if (next.connectionState === "failed") setStatus("sin_conexion");
        else if (next.connectionState === "disconnected") setStatus("conectando");
      };
      pc = next;
      return next;
    };
    const flushIce = async () => {
      const list = pendingIce;
      pendingIce = [];
      for (const c of list) await pc?.addIceCandidate(c).catch(() => undefined);
    };
    const offer = async () => {
      const mine = connect(crypto.randomUUID());
      setStatus("conectando");
      await mine.setLocalDescription(await mine.createOffer());
      await send({ t: "oferta", k: attempt, sdp: mine.localDescription!.sdp });
    };

    const receive = async (message: Signal) => {
      if (message.t === "hola") {
        // El profesional es quien llama: cada vez que el paciente aparece, empieza de nuevo.
        if (info.role === "medico") await offer();
        else if (!message.r) await send({ t: "hola", r: true });
      } else if (message.t === "oferta" && info.role === "paciente") {
        const mine = connect(message.k);
        setStatus("conectando");
        await mine.setRemoteDescription({ type: "offer", sdp: message.sdp });
        await flushIce();
        await mine.setLocalDescription(await mine.createAnswer());
        await send({ t: "respuesta", k: message.k, sdp: mine.localDescription!.sdp });
      } else if (message.t === "respuesta" && info.role === "medico" && message.k === attempt && pc?.signalingState === "have-local-offer") {
        await pc.setRemoteDescription({ type: "answer", sdp: message.sdp });
        await flushIce();
      } else if (message.t === "ice") {
        if (message.k !== attempt) return;
        if (pc?.remoteDescription) await pc.addIceCandidate(message.c).catch(() => undefined);
        else pendingIce.push(message.c);
      } else if (message.t === "adios") {
        pc?.close();
        pc = null;
        attempt = "";
        if (remoteVideo.current) remoteVideo.current.srcObject = null;
        setStatus("esperando");
      }
    };

    const poll = async () => {
      let failures = 0;
      while (alive) {
        try {
          const { messages } = await request<{ messages: Signal[] }>(`/api/call/${id}/poll`, auth, undefined, stop.signal);
          failures = 0;
          for (const message of messages) await receive(message).catch(() => undefined);
        } catch (problem) {
          if (!alive) return;
          failures++;
          if (failures > 5) setError(problem instanceof Error && problem.message.includes("cerró") ? "La sala ya cerró." : "Se perdió la conexión con el servicio. Revisa tu internet.");
          await new Promise((resolve) => setTimeout(resolve, 2000));
        }
      }
    };

    (async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 540 } } });
        if (!alive) return media.getTracks().forEach((track) => track.stop());
        stream.current = media;
        if (localVideo.current) localVideo.current.srcObject = media;
      } catch (problem) {
        if (alive) setError(mediaProblem(problem));
        return;
      }
      void poll();
      await send({ t: "hola" });
    })();

    return () => {
      alive = false;
      stop.abort();
      void send({ t: "adios" });
      pc?.close();
      stream.current?.getTracks().forEach((track) => track.stop());
      stream.current = null;
    };
    // La sala se monta una sola vez por llamada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const toggle = (kind: "audio" | "video") => {
    const on = kind === "audio" ? !mic : !cam;
    stream.current?.getTracks().forEach((track) => track.kind === kind && (track.enabled = on));
    if (kind === "audio") setMic(on);
    else setCam(on);
  };
  const label = { esperando: `Esperando a ${other}…`, conectando: "Conectando…", en_llamada: other, sin_conexion: "No se pudo conectar" }[status];

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <video ref={remoteVideo} autoPlay playsInline className={cn("absolute inset-0 size-full object-cover", status !== "en_llamada" && "opacity-0")} />
      <div className="relative z-10 bg-gradient-to-b from-black/70 to-transparent px-5 pt-[calc(18px+env(safe-area-inset-top))] pb-8">
        <p className="text-[13px] opacity-70">{info.role === "medico" ? "Videollamada con el paciente" : "Videollamada con tu médico"}</p>
        <p className="text-[20px] font-semibold tracking-[-0.02em]" aria-live="polite">
          {label}
        </p>
      </div>
      <div className="relative z-10 flex flex-1 items-center justify-center px-6 text-center">
        {error ? (
          <p role="alert" className="max-w-sm rounded-2xl bg-white px-4 py-3 text-sm font-medium text-black">
            {error}
          </p>
        ) : status === "sin_conexion" ? (
          <p className="max-w-sm text-[15px] leading-relaxed opacity-80">La red de uno de los dos no deja pasar la videollamada. Prueba con otra conexión (wifi en vez de datos, o al revés) o sigan por teléfono.</p>
        ) : status === "esperando" ? (
          <p className="max-w-sm text-[15px] leading-relaxed opacity-70">Deja esta pantalla abierta. La llamada empieza sola cuando la otra persona entre.</p>
        ) : null}
      </div>
      <video ref={localVideo} autoPlay playsInline muted className={cn("absolute top-[calc(76px+env(safe-area-inset-top))] right-4 z-10 h-40 w-28 -scale-x-100 rounded-2xl bg-neutral-800 object-cover", !cam && "opacity-30")} />
      <div className="relative z-10 flex items-center justify-center gap-4 bg-gradient-to-t from-black/70 to-transparent pt-10 pb-[calc(28px+env(safe-area-inset-bottom))]">
        <button type="button" onClick={() => toggle("audio")} aria-pressed={!mic} aria-label={mic ? "Silenciar micrófono" : "Activar micrófono"} className={cn("grid size-14 place-items-center rounded-full", mic ? "bg-black/50 backdrop-blur" : "bg-white text-black")}>
          {mic ? <Mic className="size-6" aria-hidden /> : <MicOff className="size-6" aria-hidden />}
        </button>
        <button type="button" onClick={onLeave} aria-label="Salir de la videollamada" className="grid h-14 w-20 place-items-center rounded-full bg-white text-black">
          <PhoneOff className="size-6" aria-hidden />
        </button>
        <button type="button" onClick={() => toggle("video")} aria-pressed={!cam} aria-label={cam ? "Apagar cámara" : "Encender cámara"} className={cn("grid size-14 place-items-center rounded-full", cam ? "bg-black/50 backdrop-blur" : "bg-white text-black")}>
          {cam ? <Video className="size-6" aria-hidden /> : <VideoOff className="size-6" aria-hidden />}
        </button>
      </div>
    </div>
  );
}

/** Estado de la sala y botón para entrar. Sirve al paciente (dentro de la app) y al profesional (por su enlace). */
export function CallEntry({ id, auth, compact }: { id: string; auth: CallAuth; compact?: boolean }) {
  const [info, setInfo] = useState<RoomInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inCall, setInCall] = useState(false);

  const load = useCallback(async () => {
    try {
      setInfo(await request<RoomInfo>(`/api/call/${id}`, auth));
      setError(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "No se pudo consultar la videollamada.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => !inCall && void load(), 15_000);
    return () => clearInterval(timer);
  }, [load, inCall]);

  if (inCall && info) return <Live id={id} auth={auth} info={info} onLeave={() => (setInCall(false), void load())} />;
  if (error) return <Notice>{error}</Notice>;
  if (!info) return <p className="text-sm text-ink-3">Consultando la videollamada…</p>;

  const closed = Date.now() > new Date(info.closesAt).getTime();
  const who = info.role === "medico" ? info.patientName || "El paciente" : info.doctorName;
  const body = (
    <>
      {info.open ? (
        <p className="text-sm leading-relaxed text-ink-2">{info.peerPresent ? `${who} ya está en la sala.` : "La sala está abierta. Puedes entrar y esperar."} Se te pedirá permiso para usar la cámara y el micrófono.</p>
      ) : closed ? (
        <p className="text-sm leading-relaxed text-ink-2">La sala de esta cita ya cerró.</p>
      ) : (
        <p className="text-sm leading-relaxed text-ink-2">
          La sala abre el {fmt.shortDay(info.opensAt)} a las {fmt.time(info.opensAt)}, 15 minutos antes de la cita.
        </p>
      )}
      <Button className="mt-3" disabled={!info.open} onClick={() => setInCall(true)} icon={<Video className="size-5" aria-hidden />}>
        Entrar a la videollamada
      </Button>
    </>
  );
  return compact ? <div>{body}</div> : <Card>{body}</Card>;
}

/** Página del profesional: llega por el enlace que le da NuHealth en la cita. */
export function DoctorRoom({ id, roomKey }: { id: string; roomKey: string }) {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-5 py-10">
      <img src="/favicon.svg" alt="" className="size-14 rounded-[16px]" />
      <h1 className="mt-6 text-[30px] font-semibold leading-[1.1] tracking-[-0.035em]">Videollamada de la cita</h1>
      <p className="mt-2 mb-6 text-[15px] leading-relaxed text-ink-2">Este enlace es solo para el profesional de la cita. No lo compartas: el paciente entra desde su app.</p>
      <CallEntry id={id} auth={{ key: roomKey }} />
      <p className="mt-6 text-[13px] leading-relaxed text-ink-3">La llamada va directo entre los dos equipos y no se graba. Lo que se converse se registra, como siempre, en la consulta de NuHealth.</p>
    </main>
  );
}
