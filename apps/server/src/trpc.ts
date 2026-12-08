import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { can, type Permission } from "@nuhealth/shared";
import type { Config } from "./config";
import type { Database, Db, Engine } from "./db/client";
import { licenseStatus, readOnlyMessage, type LicenseDeps } from "./lib/license";
import type { SessionUser } from "./lib/sessions";

export interface Context {
  database: Database;
  db: Db;
  config: Config;
  engine: Engine;
  /** Código de este equipo, al que se atan las licencias. */
  serverId: string;
  user: SessionUser | null;
  sessionId: string | null;
  /** Conexión cifrada de este servidor, si está activa, y si esta petición llegó cifrada. */
  connection?: ConnectionInfo;
}

export interface ConnectionInfo {
  /** La petición llegó por HTTPS (directo o a través de un proxy que lo pone). */
  secure: boolean;
  /** La petición viene de la misma computadora del servidor. */
  local: boolean;
  /** Dirección de red del equipo que hace la petición. */
  ip: string;
  tls: { httpsPort: number; fingerprint: string; hosts: string[]; expiresAt: Date } | null;
}

export function licenseDeps(ctx: Pick<Context, "config" | "serverId">): LicenseDeps {
  return {
    publicKey: ctx.config.licensePublicKey,
    serverId: ctx.serverId,
    trialDays: ctx.config.trialDays,
    graceDays: ctx.config.graceDays,
  };
}

const t = initTRPC.context<Context>().create({ transformer: superjson });

export const router = t.router;
export const createCallerFactory = t.createCallerFactory;
export const publicProcedure = t.procedure;

/** Requiere una sesión válida. */
export const authedProcedure = t.procedure.use(({ ctx, next }) => {
  if (!ctx.user || !ctx.sessionId) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Tu sesión terminó. Inicia sesión de nuevo." });
  }
  return next({ ctx: { ...ctx, user: ctx.user, sessionId: ctx.sessionId } });
});

/** Requiere una sesión válida y que el rol tenga el permiso indicado. */
export const withPermission = (permission: Permission) =>
  authedProcedure.use(({ ctx, next }) => {
    if (!can(ctx.user.role, permission)) {
      throw new TRPCError({ code: "FORBIDDEN", message: "Tu rol no tiene permiso para esta acción." });
    }
    return next();
  });

/**
 * Bloquea la operación cuando el sistema está en solo lectura (licencia vencida, prueba
 * terminada o reloj atrasado). Se aplica a lo que crea o cambia registros; consultar,
 * respaldar e instalar una licencia siguen funcionando siempre.
 */
export const requireLicense = t.middleware(async ({ ctx, next }) => {
  const status = await licenseStatus(ctx.db, licenseDeps(ctx));
  if (status.readOnly) throw new TRPCError({ code: "FORBIDDEN", message: readOnlyMessage(status) });
  return next();
});
