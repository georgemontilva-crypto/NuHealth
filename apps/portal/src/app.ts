import { hash, verify } from "@node-rs/argon2";
import express, { type Express, type Request, type Response } from "express";
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  PORTAL_ACTION_TYPES,
  PORTAL_PROTOCOL,
  ambulanceRequestPayload,
  appointmentRefPayload,
  appointmentRequestPayload,
  approvalAcceptPayload,
  planRequestPayload,
  portalPlan,
  approvalDeclinePayload,
  passwordSchema,
  portalBooking,
  portalClinic,
  portalPatient,
  portalSyncRequest,
  type PortalSyncResponse,
} from "@nuhealth/shared";
import { type IceServer, mountCalls } from "./call";
import type { Sql, Store } from "./db";
import type { Mailer } from "./mail";

export interface PortalConfig {
  /** Clave de enlace: la misma que se escribe en NuHealth. Sin ella, la clínica no puede sincronizar. */
  syncKey: string | null;
  /** Carpeta con la app web compilada. */
  uiDir: string | null;
  sessionDays: number;
  /** Envío de correos. Sin él, la app no ofrece crear la cuenta ni recuperar la contraseña por correo. */
  mailer?: Mailer | null;
  /** Orígenes de la app instalada (Android e iPhone), que llama a este servicio desde fuera de la página. */
  appOrigins?: string[];
  /** Servidores con los que los dos teléfonos se encuentran para la videollamada (STUN y TURN). */
  iceServers?: IceServer[];
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const cleanDocument = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
const cleanCode = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashPassword = (password: string) => hash(password, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
const checkPassword = (stored: string, password: string) => verify(stored, password).catch(() => false);

type Patient = z.infer<typeof portalPatient>;
type Booking = z.infer<typeof portalBooking>;

/** Freno a quien adivina claves o códigos de activación: por dirección y por documento. */
class Throttle {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}
  private recent(key: string, now: number) {
    const list = (this.hits.get(key) ?? []).filter((at) => now - at < this.windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }
  blocked(key: string, now = Date.now()) {
    return this.recent(key, now).length >= this.limit;
  }
  fail(key: string, now = Date.now()) {
    this.hits.set(key, [...this.recent(key, now), now]);
    if (this.hits.size > 50_000) this.hits.clear();
  }
  clear(key: string) {
    this.hits.delete(key);
  }
}

const getMeta = async <T>(sql: Sql, key: string): Promise<T | null> => ((await sql.query<{ value: T }>("select value from meta where key = $1", [key])).rows[0]?.value ?? null);
const setMeta = (sql: Sql, key: string, value: unknown) =>
  sql.query("insert into meta (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value, updated_at = now()", [key, JSON.stringify(value)]);

export function createPortal(store: Store, config: PortalConfig): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  // Por documento el freno es estricto; por dirección es más amplio, porque en la sala de espera
  // muchos pacientes comparten la misma conexión.
  const byDocument = new Throttle(8, 15 * 60_000);
  const byAddress = new Throttle(40, 15 * 60_000);
  const attempts = {
    blocked: (req: Request, document: string) => byDocument.blocked(document) || byAddress.blocked(req.ip ?? ""),
    fail: (req: Request, document: string) => (byDocument.fail(document), byAddress.fail(req.ip ?? "")),
    clear: (document: string) => byDocument.clear(document),
  };

  // La clínica se queda escuchando aquí: en cuanto un paciente pide algo, se le avisa para que sincronice ya.
  const listeners = new Set<() => void>();
  const wake = () => {
    for (const listener of [...listeners]) listener();
  };

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=(self)");
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    next();
  });
  // La app instalada en el teléfono lleva la interfaz dentro y llama desde su propio origen.
  // No se usan cookies: cada llamada va con el token de la sesión, así que basta con admitir esos orígenes.
  const appOrigins = new Set(config.appOrigins ?? ["https://localhost", "capacitor://localhost"]);
  app.use("/api", (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && appOrigins.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "authorization, content-type, x-sala-clave");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });
  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  const fail = (res: Response, status: number, error: string) => {
    res.status(status).json({ error });
  };
  const handle = (work: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    work(req, res).catch((error: unknown) => {
      if (error instanceof z.ZodError) return fail(res, 400, error.issues[0]?.message ?? "Revisa los datos.");
      console.error("App del paciente:", error);
      fail(res, 500, "Algo falló. Intenta de nuevo en un momento.");
    });
  };

  /* ───────────── Enlace con la clínica ───────────── */

  app.post(
    "/api/sync",
    express.json({ limit: "25mb" }),
    handle(async (req, res) => {
      if (!config.syncKey) return fail(res, 503, "Este servicio no tiene configurada la clave de enlace (PORTAL_SYNC_KEY).");
      const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";
      const a = Buffer.from(sha256(given));
      const b = Buffer.from(sha256(config.syncKey));
      if (!given || !timingSafeEqual(a, b)) return fail(res, 401, "Clave de enlace incorrecta.");
      const body = portalSyncRequest.parse(req.body);

      const response = await store.tx<PortalSyncResponse>(async (sql) => {
        await setMeta(sql, "clinic", body.clinic);
        await setMeta(sql, "booking", body.booking);
        await setMeta(sql, "rooms", body.rooms);
        await setMeta(sql, "plans", body.plans);
        await setMeta(sql, "synced", { at: new Date().toISOString() });

        // Acceso retirado por la clínica: la cuenta y todo lo suyo desaparecen de aquí.
        for (const patientId of body.revoked) {
          await sql.query("delete from accounts where patient_id = $1", [patientId]);
          await sql.query("delete from patients where patient_id = $1", [patientId]);
          await sql.query("delete from invites where patient_id = $1", [patientId]);
          await sql.query("delete from email_codes where patient_id = $1", [patientId]);
          await sql.query("delete from actions where patient_id = $1", [patientId]);
        }

        // Invitaciones vigentes: se reemplazan por las que manda la clínica.
        await sql.query("delete from invites");
        for (const invite of body.invites) {
          await sql.query("insert into invites (patient_id, document, code_hash, expires_at, email) values ($1, $2, $3, $4, $5)", [invite.patientId, invite.document, invite.codeHash, invite.expiresAt, invite.email]);
        }

        // Lo que cada paciente puede ver. Lo que la clínica dejó de enviar se borra.
        const sent = body.patients.map((p) => p.patientId);
        for (const patient of body.patients) {
          await sql.query("insert into patients (patient_id, data) values ($1, $2::jsonb) on conflict (patient_id) do update set data = excluded.data, updated_at = now()", [patient.patientId, JSON.stringify(patient)]);
        }
        const stale = (await sql.query<{ patient_id: string }>("select patient_id from patients")).rows.map((r) => r.patient_id).filter((id) => !sent.includes(id));
        for (const patientId of stale) await sql.query("delete from patients where patient_id = $1", [patientId]);

        // Respuestas de la clínica a lo que pidieron los pacientes.
        for (const result of body.results) {
          await sql.query("update actions set ok = $2, message = $3, resolved_at = now() where id = $1 and resolved_at is null", [result.actionId, result.ok, result.message]);
        }

        const actions = await sql.query<{ id: string; patient_id: string; type: string; payload: Record<string, unknown>; created_at: Date }>(
          "select id, patient_id, type, payload, created_at from actions where resolved_at is null order by created_at asc limit 500",
        );
        // Cuentas ya creadas que la clínica todavía tiene como invitación pendiente.
        const accounts = (await sql.query<{ patient_id: string }>("select patient_id from accounts")).rows.map((r) => r.patient_id);
        return {
          protocol: PORTAL_PROTOCOL,
          actions: actions.rows.map((row) => ({ id: row.id, patientId: row.patient_id, type: row.type as never, payload: row.payload, createdAt: new Date(row.created_at).toISOString() })),
          activated: accounts.filter((id) => !sent.includes(id)),
        };
      });
      res.json(response);
    }),
  );

  /** Espera hasta 25 segundos a que haya algo pendiente para la clínica. */
  app.get(
    "/api/sync/wait",
    handle(async (req, res) => {
      const given = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim() ?? "";
      if (!config.syncKey || !given || !timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(config.syncKey)))) return fail(res, 401, "Clave de enlace incorrecta.");
      const pendingNow = async () => Boolean((await store.query("select 1 from actions where resolved_at is null limit 1")).rows[0]);
      if (await pendingNow()) {
        res.json({ pending: true });
        return;
      }
      const woke = await new Promise<boolean>((resolve) => {
        const done = (value: boolean) => {
          clearTimeout(timer);
          listeners.delete(listener);
          resolve(value);
        };
        const listener = () => done(true);
        const timer = setTimeout(() => done(false), 25_000);
        listeners.add(listener);
        req.on("close", () => done(false));
      });
      if (!res.writableEnded && !req.destroyed) res.json({ pending: woke });
    }),
  );

  /* ───────────── Cuenta del paciente ───────────── */

  /**
   * El documento tal como lo tiene la clínica. La gente escribe su número sin la letra del tipo
   * ("23858926" por "V-23.858.926"), así que también se busca por el número solo; si dos pacientes
   * comparten número con distinta letra, hace falta escribirla.
   */
  async function resolveDocument(sql: Sql, typed: string): Promise<string> {
    const clean = cleanDocument(typed);
    const bare = clean.replace(/^[A-Z]+/, "");
    if (!bare) return clean;
    const found = await sql.query<{ document: string }>(
      "select document from invites where document = $1 or regexp_replace(document, '^[A-Z]+', '') = $2 union select document from accounts where document = $1 or regexp_replace(document, '^[A-Z]+', '') = $2",
      [clean, bare],
    );
    const documents = found.rows.map((row) => row.document);
    if (documents.includes(clean)) return clean;
    return documents.length === 1 ? documents[0]! : clean;
  }

  const json = express.json({ limit: "64kb" });
  const BAD_LOGIN = "Documento o contraseña incorrectos.";

  async function startSession(sql: Sql, patientId: string): Promise<string> {
    const token = randomBytes(32).toString("base64url");
    await sql.query("insert into sessions (token_hash, patient_id, expires_at) values ($1, $2, now() + make_interval(days => $3))", [sha256(token), patientId, config.sessionDays]);
    await sql.query("update accounts set last_login_at = now() where patient_id = $1", [patientId]);
    return token;
  }

  app.post(
    "/api/activate",
    json,
    handle(async (req, res) => {
      const input = z.object({ document: z.string().trim().min(4, "Escribe tu documento").max(40), code: z.string().trim().min(6, "Escribe el código que te dieron en la clínica").max(20), password: passwordSchema }).parse(req.body);
      const document = await resolveDocument(store, input.document);
      if (attempts.blocked(req, document)) return fail(res, 429, "Demasiados intentos. Espera 15 minutos y vuelve a probar.");

      const token = await store.tx(async (sql) => {
        const invite = (await sql.query<{ patient_id: string; code_hash: string; expires_at: Date }>("select patient_id, code_hash, expires_at from invites where document = $1", [document])).rows[0];
        if (!invite || new Date(invite.expires_at) < new Date() || invite.code_hash !== sha256(cleanCode(input.code))) return null;
        await sql.query("delete from accounts where patient_id = $1 or document = $2", [invite.patient_id, document]);
        await sql.query("insert into accounts (patient_id, document, password_hash) values ($1, $2, $3)", [invite.patient_id, document, await hashPassword(input.password)]);
        await sql.query("delete from invites where patient_id = $1", [invite.patient_id]);
        return startSession(sql, invite.patient_id);
      });
      if (!token) {
        attempts.fail(req, document);
        return fail(res, 400, "El documento o el código no coinciden, o el código ya venció. Pide uno nuevo en la clínica.");
      }
      res.json({ token });
    }),
  );

  /* ───────────── Acceso por correo ───────────── */

  const byEmail = new Throttle(3, 15 * 60_000);
  const EMAIL_CODE_MINUTES = 15;

  /** Qué ofrece este servicio, para que la app muestre solo lo que funciona. */
  app.get("/api/config", (_req, res) => {
    res.json({ emailAccess: Boolean(config.mailer) });
  });

  /**
   * Envía un código al correo que el paciente dejó en la clínica. Sirve para crear la cuenta sin
   * pasar por recepción y para recuperar una contraseña olvidada. La respuesta es siempre la
   * misma, exista o no el documento, para no revelar quién es paciente.
   */
  app.post(
    "/api/email-code",
    json,
    handle(async (req, res) => {
      if (!config.mailer) return fail(res, 404, "Este servicio no envía correos.");
      const input = z.object({ document: z.string().trim().min(4, "Escribe tu documento").max(40) }).parse(req.body);
      const document = await resolveDocument(store, input.document);
      if (byEmail.blocked(document) || byAddress.blocked(req.ip ?? "")) return fail(res, 429, "Ya pediste varios códigos. Espera 15 minutos y vuelve a probar.");
      byEmail.fail(document);
      byAddress.fail(req.ip ?? "");

      // Quien tiene una invitación de la clínica o ya tiene cuenta, y dejó un correo.
      const invited = (await store.query<{ patient_id: string; email: string }>("select patient_id, email from invites where document = $1", [document])).rows[0];
      const account = (await store.query<{ patient_id: string; email: string | null }>("select a.patient_id, p.data->>'email' as email from accounts a left join patients p on p.patient_id = a.patient_id where a.document = $1", [document])).rows[0];
      const target = account?.email ? { patientId: account.patient_id, email: account.email } : invited?.email ? { patientId: invited.patient_id, email: invited.email } : null;
      if (target) {
        const code = String(randomInt(1_000_000)).padStart(6, "0");
        await store.query(
          "insert into email_codes (document, patient_id, code_hash, expires_at, attempts) values ($1, $2, $3, now() + make_interval(mins => $4), 0) on conflict (document) do update set patient_id = excluded.patient_id, code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0",
          [document, target.patientId, sha256(`${document}|${code}`), EMAIL_CODE_MINUTES],
        );
        const clinic = await getMeta<z.infer<typeof portalClinic>>(store, "clinic");
        const name = clinic?.name || "tu clínica";
        await config
          .mailer({
            to: target.email,
            subject: `${code} es tu código de ${name}`,
            text: `Tu código para entrar a la app de ${name} es:\n\n${code}\n\nVale ${EMAIL_CODE_MINUTES} minutos y sirve una sola vez. Escríbelo en la app junto con tu documento y la contraseña que quieras usar.\n\nSi no lo pediste tú, no hagas nada: sin este código nadie puede entrar a tu cuenta.${clinic?.phone ? ` Ante cualquier duda, llama a la clínica al ${clinic.phone}.` : ""}`,
          })
          .catch((error: unknown) => console.error("No se pudo enviar el correo:", error));
      }
      res.json({ ok: true });
    }),
  );

  /** Con el código del correo, crea la cuenta o cambia la contraseña, y entra. */
  app.post(
    "/api/email-activate",
    json,
    handle(async (req, res) => {
      const input = z.object({ document: z.string().trim().min(4).max(40), code: z.string().trim().min(6, "Escribe el código de 6 números").max(12), password: passwordSchema }).parse(req.body);
      const document = await resolveDocument(store, input.document);
      if (attempts.blocked(req, document)) return fail(res, 429, "Demasiados intentos. Espera 15 minutos y vuelve a probar.");
      const token = await store.tx(async (sql) => {
        const row = (await sql.query<{ patient_id: string; code_hash: string; expires_at: Date; attempts: number }>("select patient_id, code_hash, expires_at, attempts from email_codes where document = $1", [document])).rows[0];
        if (!row || new Date(row.expires_at) < new Date() || row.attempts >= 5) return null;
        if (row.code_hash !== sha256(`${document}|${input.code.replace(/\D/g, "")}`)) {
          await sql.query("update email_codes set attempts = attempts + 1 where document = $1", [document]);
          return null;
        }
        // Sigue teniendo derecho: una invitación viva o una cuenta que la clínica no ha retirado.
        const invited = (await sql.query("select 1 from invites where patient_id = $1", [row.patient_id])).rows[0];
        const existing = (await sql.query("select 1 from accounts where patient_id = $1", [row.patient_id])).rows[0];
        await sql.query("delete from email_codes where document = $1", [document]);
        if (!invited && !existing) return null;
        // La cuenta se rehace: las sesiones abiertas con la contraseña anterior dejan de valer.
        await sql.query("delete from accounts where patient_id = $1 or document = $2", [row.patient_id, document]);
        await sql.query("insert into accounts (patient_id, document, password_hash) values ($1, $2, $3)", [row.patient_id, document, await hashPassword(input.password)]);
        await sql.query("delete from invites where patient_id = $1", [row.patient_id]);
        return startSession(sql, row.patient_id);
      });
      if (!token) {
        attempts.fail(req, document);
        return fail(res, 400, "El código no coincide o ya venció. Pide uno nuevo.");
      }
      res.json({ token });
    }),
  );

  app.post(
    "/api/login",
    json,
    handle(async (req, res) => {
      const input = z.object({ document: z.string().trim().min(1).max(40), password: z.string().min(1).max(128) }).parse(req.body);
      const document = await resolveDocument(store, input.document);
      if (attempts.blocked(req, document)) return fail(res, 429, "Demasiados intentos. Espera 15 minutos y vuelve a probar.");
      const account = (await store.query<{ patient_id: string; password_hash: string }>("select patient_id, password_hash from accounts where document = $1", [document])).rows[0];
      // Se calcula un hash igualmente para que la respuesta tarde lo mismo exista o no la cuenta.
      const ok = account ? await checkPassword(account.password_hash, input.password) : (await hashPassword(input.password), false);
      if (!account || !ok) {
        attempts.fail(req, document);
        return fail(res, 401, BAD_LOGIN);
      }
      attempts.clear(document);
      res.json({ token: await startSession(store, account.patient_id) });
    }),
  );

  /** Paciente de la sesión, o null. Renueva la sesión mientras se use. */
  async function patientOf(req: Request): Promise<string | null> {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
    if (!token) return null;
    const row = (
      await store.query<{ patient_id: string }>(
        "update sessions set last_seen_at = now(), expires_at = now() + make_interval(days => $2) where token_hash = $1 and expires_at > now() returning patient_id",
        [sha256(token), config.sessionDays],
      )
    ).rows[0];
    return row?.patient_id ?? null;
  }
  const authed = (work: (req: Request, res: Response, patientId: string) => Promise<void>) =>
    handle(async (req, res) => {
      const patientId = await patientOf(req);
      if (!patientId) return fail(res, 401, "Tu sesión terminó. Entra de nuevo.");
      await work(req, res, patientId);
    });

  app.post(
    "/api/logout",
    handle(async (req, res) => {
      const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? "")?.[1]?.trim();
      if (token) await store.query("delete from sessions where token_hash = $1", [sha256(token)]);
      res.json({ ok: true });
    }),
  );

  /** Todo lo que la app muestra, en una sola llamada. */
  app.get(
    "/api/me",
    authed(async (_req, res, patientId) => {
      const clinic = (await getMeta<z.infer<typeof portalClinic>>(store, "clinic")) ?? { name: "", phone: "", address: "", emergencyPhone: "", ambulance: false, plans: false };
      const booking = (await getMeta<Booking>(store, "booking")) ?? { enabled: false, allowVirtual: false, doctors: [], slots: [] };
      const synced = await getMeta<{ at: string }>(store, "synced");
      const plans = clinic.plans ? ((await getMeta<z.infer<typeof portalPlan>[]>(store, "plans")) ?? []) : [];
      const patient = (await store.query<{ data: Patient }>("select data from patients where patient_id = $1", [patientId])).rows[0]?.data ?? null;
      const requests = (
        await store.query<{ id: string; type: string; payload: Record<string, unknown>; created_at: Date; ok: boolean | null; message: string }>(
          "select id, type, payload, created_at, ok, message from actions where patient_id = $1 order by created_at desc limit 30",
          [patientId],
        )
      ).rows;
      // Horarios ya pedidos por alguien y todavía sin respuesta: no se ofrecen dos veces.
      const taken = (await store.query<{ payload: { doctorId?: string; startsAt?: string } }>("select payload from actions where type = 'appointment.request' and resolved_at is null")).rows.map(
        (r) => `${r.payload.doctorId}|${r.payload.startsAt}`,
      );
      const soon = Date.now() + 60 * 60_000;
      res.setHeader("Cache-Control", "no-store");
      res.json({
        clinic,
        plans,
        syncedAt: synced?.at ?? null,
        // Mientras la clínica no haya sincronizado tras crear la cuenta, todavía no hay datos.
        patient,
        booking: { ...booking, slots: booking.slots.filter((s) => new Date(s.startsAt).getTime() > soon && !taken.includes(`${s.doctorId}|${s.startsAt}`)) },
        requests: requests.map((r) => ({ id: r.id, type: r.type, payload: "signature" in r.payload ? { ...r.payload, signature: null } : r.payload, createdAt: new Date(r.created_at).toISOString(), status: r.ok === null ? "pendiente" : r.ok ? "aceptada" : "rechazada", message: r.message })),
      });
    }),
  );

  /** El paciente pide algo: queda en cola hasta que la clínica sincronice y responda. */
  app.post(
    "/api/actions",
    // Una firma dibujada pesa más que el resto de las solicitudes.
    express.json({ limit: "320kb" }),
    authed(async (req, res, patientId) => {
      const input = z.object({ type: z.enum(PORTAL_ACTION_TYPES), payload: z.record(z.string(), z.unknown()) }).parse(req.body);
      const patient = (await store.query<{ data: Patient }>("select data from patients where patient_id = $1", [patientId])).rows[0]?.data;
      if (!patient) return fail(res, 409, "Tu cuenta todavía se está enlazando con la clínica. Intenta en unos minutos.");

      const result = await store.tx(async (sql) => {
const urgent = input.type === "ambulance.request";
                const open = Number((await sql.query<{ n: string }>("select count(*) as n from actions where patient_id = $1 and resolved_at is null", [patientId])).rows[0]?.n ?? 0);
        if (open >= 10 && !urgent) return { error: "Tienes varias solicitudes esperando respuesta de la clínica. Espera a que se procesen." };
        let payload: Record<string, unknown>;
        if (input.type === "plan.request") {
          const request = planRequestPayload.parse(input.payload);
          const clinic = await getMeta<z.infer<typeof portalClinic>>(sql, "clinic");
          const plans = (await getMeta<z.infer<typeof portalPlan>[]>(sql, "plans")) ?? [];
          if (!clinic?.plans || !plans.some((p) => p.id === request.planId)) return { error: "Ese plan no está disponible." };
          if (patient.membership) return { error: "Ya tienes un plan o una solicitud en curso. Para cambiarlo, comunícate con la clínica." };
          const repeated = (await sql.query("select 1 from actions where patient_id = $1 and type = 'plan.request' and resolved_at is null", [patientId])).rows[0];
          if (repeated) return { error: "Tu solicitud ya está en camino a la clínica." };
          payload = request;
        } else if (input.type === "ambulance.request") {
          const clinic = await getMeta<z.infer<typeof portalClinic>>(sql, "clinic");
          if (!clinic?.ambulance) return { error: "La clínica no atiende solicitudes de ambulancia por la app. Llama por teléfono." };
          // Un par de reintentos caben; más que eso en una hora es un error o un abuso.
          const recent = Number((await sql.query<{ n: string }>("select count(*) as n from actions where patient_id = $1 and type = 'ambulance.request' and created_at > now() - interval '1 hour'", [patientId])).rows[0]?.n ?? 0);
          if (recent >= 4) return { error: "Ya enviaste varias solicitudes. Llama por teléfono ahora." };
          payload = ambulanceRequestPayload.parse(input.payload);
        } else if (input.type === "appointment.request") {
          const request = appointmentRequestPayload.parse(input.payload);
          const booking = await getMeta<Booking>(sql, "booking");
          if (!booking?.enabled) return { error: "La clínica no está recibiendo citas por la app en este momento." };
          if (request.modality === "virtual" && !booking.allowVirtual) return { error: "La clínica no ofrece citas virtuales por la app." };
          if (request.coverage === "plan" && patient.membership?.status !== "activa") return { error: "Tu plan no está al día. Pide la cita como particular." };
          if (!booking.slots.some((s) => s.doctorId === request.doctorId && s.startsAt === request.startsAt && s.minutes === request.minutes)) return { error: "Ese horario ya no está disponible. Elige otro." };
          const clash = (await sql.query("select 1 from actions where type = 'appointment.request' and resolved_at is null and payload->>'doctorId' = $1 and payload->>'startsAt' = $2", [request.doctorId, request.startsAt])).rows[0];
          if (clash) return { error: "Alguien acaba de pedir ese horario. Elige otro." };
          payload = request;
        } else if (input.type === "approval.accept" || input.type === "approval.decline") {
          const answer = input.type === "approval.accept" ? approvalAcceptPayload.parse(input.payload) : approvalDeclinePayload.parse(input.payload);
          const approval = (patient.approvals ?? []).find((a) => a.id === answer.approvalId);
          if (!approval) return { error: "La solicitud no existe." };
          if (approval.status !== "pendiente") return { error: "Ya respondiste esta solicitud." };
          if ("hash" in answer) {
            if (answer.hash !== approval.hash) return { error: "El documento cambió. Ábrelo de nuevo y revísalo." };
            if (approval.kind === "consentimiento" && !answer.signature) return { error: "Falta tu firma." };
          }
          const repeated = (await sql.query("select 1 from actions where patient_id = $1 and resolved_at is null and payload->>'approvalId' = $2", [patientId, answer.approvalId])).rows[0];
          if (repeated) return { error: "Tu respuesta ya está en camino a la clínica." };
          payload = answer;
        } else {
          const ref = appointmentRefPayload.parse(input.payload);
          if (!patient.appointments.some((a) => a.id === ref.appointmentId)) return { error: "La cita no existe." };
          const repeated = (await sql.query("select 1 from actions where patient_id = $1 and resolved_at is null and payload->>'appointmentId' = $2", [patientId, ref.appointmentId])).rows[0];
          if (repeated) return { error: "Ya hay una solicitud en curso para esa cita." };
          payload = ref;
        }
        const id = randomUUID();
        await sql.query("insert into actions (id, patient_id, type, payload) values ($1, $2, $3, $4::jsonb)", [id, patientId, input.type, JSON.stringify(payload)]);
        return { id };
      });
      if ("error" in result) return fail(res, 409, result.error ?? "No se pudo registrar la solicitud.");
      wake();
      res.json({ id: result.id, status: "pendiente" });
    }),
  );

  app.post(
    "/api/password",
    json,
    authed(async (req, res, patientId) => {
      const input = z.object({ current: z.string().min(1).max(128), next: passwordSchema }).parse(req.body);
      const account = (await store.query<{ password_hash: string }>("select password_hash from accounts where patient_id = $1", [patientId])).rows[0];
      if (!account || !(await checkPassword(account.password_hash, input.current))) return fail(res, 400, "La contraseña actual no es correcta.");
      await store.query("update accounts set password_hash = $2 where patient_id = $1", [patientId, await hashPassword(input.next)]);
      res.json({ ok: true });
    }),
  );

  mountCalls(app, {
    store,
    iceServers: config.iceServers ?? [{ urls: "stun:stun.l.google.com:19302" }],
    patientOf,
    blocked: (req) => byAddress.blocked(req.ip ?? ""),
    failed: (req) => byAddress.fail(req.ip ?? ""),
  });

  app.use("/api", (_req, res) => fail(res, 404, "No existe."));

  /* ───────────── La app web ───────────── */
  if (config.uiDir && existsSync(path.join(config.uiDir, "index.html"))) {
    const uiDir = config.uiDir;
    app.use(express.static(uiDir, { index: false, maxAge: "1h" }));
    app.get(/.*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(uiDir, "index.html"));
    });
  }
  return app;
}
