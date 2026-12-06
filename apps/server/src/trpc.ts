import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { can, type Permission } from "@nuhealth/shared";
import type { Config } from "./config";
import type { Db, Engine } from "./db/client";
import type { SessionUser } from "./lib/sessions";

export interface Context {
  db: Db;
  config: Config;
  engine: Engine;
  user: SessionUser | null;
  sessionId: string | null;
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
