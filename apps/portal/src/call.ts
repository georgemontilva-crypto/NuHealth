import type { Express, Request, Response } from "express";
import express from "express";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { PortalRoom } from "@nuhealth/shared";
import type { Store } from "./db";

/**
 * Videollamada de una cita virtual.
 *
 * El video y el audio van directo de un teléfono al otro (WebRTC), cifrados de punta a punta por
 * el navegador; por aquí solo pasan los mensajes cortos con los que los dos lados se encuentran.
 * No se graba ni se guarda nada. Las salas viven en memoria: si el servicio se reinicia, basta
 * con volver a entrar.
 */
type Role = "paciente" | "medico";
interface Message {
  n: number;
  data: unknown;
}
interface Side {
  queue: Message[];
  waiter: ((messages: Message[]) => void) | null;
  seenAt: number;
}
interface Live {
  next: number;
  sides: Record<Role, Side>;
  touchedAt: number;
}

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const other = (role: Role): Role => (role === "paciente" ? "medico" : "paciente");
const PRESENT_MS = 35_000;
const signal = z.object({ data: z.record(z.string(), z.unknown()) });

export function parseIceServers(raw: string | undefined): IceServer[] {
  const fallback: IceServer[] = [{ urls: "stun:stun.l.google.com:19302" }];
  if (!raw?.trim()) return fallback;
  try {
    const parsed = z.array(z.object({ urls: z.union([z.string(), z.array(z.string())]), username: z.string().optional(), credential: z.string().optional() })).parse(JSON.parse(raw));
    return parsed.length ? parsed : fallback;
  } catch {
    console.error("PORTAL_ICE_SERVERS no es un JSON válido: se usa el servidor por defecto.");
    return fallback;
  }
}

export function mountCalls(
  app: Express,
  deps: {
    store: Store;
    iceServers: IceServer[];
    patientOf: (req: Request) => Promise<string | null>;
    blocked: (req: Request) => boolean;
    failed: (req: Request) => void;
  },
) {
  const live = new Map<string, Live>();
  const room = (id: string): Live => {
    let entry = live.get(id);
    if (!entry) {
      const side = (): Side => ({ queue: [], waiter: null, seenAt: 0 });
      entry = { next: 1, sides: { paciente: side(), medico: side() }, touchedAt: Date.now() };
      live.set(id, entry);
    }
    entry.touchedAt = Date.now();
    return entry;
  };
  // Salas sin uso desde hace rato se sueltan.
  setInterval(() => {
    const limit = Date.now() - 3 * 3_600_000;
    for (const [id, entry] of live) if (entry.touchedAt < limit) live.delete(id);
  }, 10 * 60_000).unref();

  const fail = (res: Response, status: number, error: string) => {
    res.status(status).json({ error });
  };

  /** Quién llama y a qué sala: el paciente de la cita (por su sesión) o el profesional (por la clave de la sala). */
  async function enter(req: Request, res: Response): Promise<{ room: PortalRoom; role: Role } | null> {
    const id = z.uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 404, "La videollamada no existe."), null;
    const rooms = (await deps.store.query<{ value: PortalRoom[] }>("select value from meta where key = 'rooms'")).rows[0]?.value ?? [];
    const found = rooms.find((r) => r.appointmentId === id.data);
    const key = String(req.headers["x-sala-clave"] ?? "");
    let role: Role | null = null;
    if (key) {
      if (deps.blocked(req)) return fail(res, 429, "Demasiados intentos. Espera unos minutos."), null;
      if (found && timingSafeEqual(Buffer.from(sha256(key)), Buffer.from(found.keyHash))) role = "medico";
      else deps.failed(req);
    } else {
      const patientId = await deps.patientOf(req);
      if (!patientId) return fail(res, 401, "Tu sesión terminó. Entra de nuevo."), null;
      if (found && found.patientId === patientId) role = "paciente";
    }
    if (!found || !role) return fail(res, 404, key ? "El enlace de la videollamada no es válido o la cita ya no está vigente." : "La videollamada no existe."), null;
    return { room: found, role };
  }
  const isOpen = (r: PortalRoom, now = Date.now()) => now >= new Date(r.opensAt).getTime() && now <= new Date(r.closesAt).getTime();
  const handle = (work: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    work(req, res).catch((error: unknown) => {
      if (error instanceof z.ZodError) return fail(res, 400, "Mensaje inválido.");
      console.error("Videollamada:", error);
      fail(res, 500, "Algo falló. Intenta de nuevo.");
    });
  };

  /** Datos de la sala y si ya se puede entrar. */
  app.get(
    "/api/call/:id",
    handle(async (req, res) => {
      const entered = await enter(req, res);
      if (!entered) return;
      const { room: r, role } = entered;
      let patientName = "";
      if (role === "medico") {
        const data = (await deps.store.query<{ data: { firstName: string; lastName: string } }>("select data from patients where patient_id = $1", [r.patientId])).rows[0]?.data;
        patientName = data ? `${data.firstName} ${data.lastName}` : "";
      }
      const peer = live.get(r.appointmentId)?.sides[other(role)];
      res.setHeader("Cache-Control", "no-store");
      res.json({
        role,
        doctorName: r.doctorName,
        patientName,
        startsAt: r.startsAt,
        opensAt: r.opensAt,
        closesAt: r.closesAt,
        open: isOpen(r),
        peerPresent: Boolean(peer && Date.now() - peer.seenAt < PRESENT_MS),
        iceServers: deps.iceServers,
      });
    }),
  );

  /** Envía un mensaje al otro lado de la sala. */
  app.post(
    "/api/call/:id/send",
    express.json({ limit: "64kb" }),
    handle(async (req, res) => {
      const entered = await enter(req, res);
      if (!entered) return;
      if (!isOpen(entered.room)) return fail(res, 409, "La sala todavía no está abierta o ya cerró.");
      const { data } = signal.parse(req.body);
      const entry = room(entered.room.appointmentId);
      const target = entry.sides[other(entered.role)];
      target.queue.push({ n: entry.next++, data });
      if (target.queue.length > 400) target.queue.splice(0, target.queue.length - 400);
      if (target.waiter) {
        const deliver = target.waiter;
        target.waiter = null;
        deliver(target.queue.splice(0));
      }
      res.json({ ok: true });
    }),
  );

  /** Espera mensajes del otro lado (hasta 25 segundos). Mientras se consulta, el otro lado ve a este presente. */
  app.get(
    "/api/call/:id/poll",
    handle(async (req, res) => {
      const entered = await enter(req, res);
      if (!entered) return;
      if (!isOpen(entered.room)) return fail(res, 409, "La sala todavía no está abierta o ya cerró.");
      const entry = room(entered.room.appointmentId);
      const mine = entry.sides[entered.role];
      mine.seenAt = Date.now();
      res.setHeader("Cache-Control", "no-store");
      if (mine.queue.length) {
        res.json({ messages: mine.queue.splice(0).map((m) => m.data) });
        return;
      }
      // Si la misma persona abre la sala dos veces, la consulta anterior se suelta.
      mine.waiter?.([]);
      const messages = await new Promise<Message[]>((resolve) => {
        const timer = setTimeout(() => {
          if (mine.waiter === done) mine.waiter = null;
          resolve([]);
        }, 25_000);
        const done = (list: Message[]) => {
          clearTimeout(timer);
          resolve(list);
        };
        mine.waiter = done;
        req.on("close", () => {
          if (mine.waiter === done) mine.waiter = null;
          clearTimeout(timer);
          resolve([]);
        });
      });
      mine.seenAt = Date.now();
      if (!res.writableEnded && !req.destroyed) res.json({ messages: messages.map((m) => m.data) });
    }),
  );
}
