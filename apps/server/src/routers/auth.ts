import { TRPCError } from "@trpc/server";
import { and, eq, ne } from "drizzle-orm";
import { ROLE_PERMISSIONS, changePasswordInput, loginInput } from "@nuhealth/shared";
import { sessions, users } from "../db/schema";
import { audit, auditNow } from "../lib/audit";
import { hashPassword, verifyPassword } from "../lib/security";
import { hasSecondFactor, useSecondFactor } from "../lib/secondFactor";
import { createSession } from "../lib/sessions";
import { throttleFor } from "../lib/throttle";
import { authedProcedure, publicProcedure, router } from "../trpc";

const BAD_CREDENTIALS = "Usuario o contraseña incorrectos.";

export const authRouter = router({
  login: publicProcedure.input(loginInput).mutation(async ({ ctx, input }) => {
    const { db, config } = ctx;
    const throttle = throttleFor(ctx.database);
    const device = ctx.connection?.ip ?? "desconocido";
    // Desde la propia computadora del servidor siempre se puede intentar: es la puerta de emergencia.
    const local = ctx.connection?.local ?? false;

    const blocked = throttle.blockedMinutes(device, input.username);
    if (blocked > 0) {
      throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: `Demasiados intentos fallidos desde este equipo. Intenta de nuevo en ${blocked} min.` });
    }

    const [user] = await db.select().from(users).where(eq(users.username, input.username)).limit(1);

    /** Anota el fallo: cuenta para este equipo y, como respaldo ante un ataque desde muchos equipos, para la cuenta. */
    const fail = async (reason: "password" | "code") => {
      const deviceBlocked = throttle.fail(device, input.username);
      if (!user) return;
      const attempts = user.failedAttempts + 1;
      const lock = attempts >= config.accountLockAttempts;
      const now = new Date();
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ failedAttempts: lock ? 0 : attempts, lockedUntil: lock ? new Date(now.getTime() + config.lockMinutes * 60_000) : user.lockedUntil })
          .where(eq(users.id, user.id));
        await audit(tx, {
          username: user.username,
          action: lock ? "auth.locked" : deviceBlocked ? "auth.device_blocked" : reason === "code" ? "auth.2fa_failed" : "auth.login_failed",
          entity: "user",
          entityId: user.id,
          detail: { device, ...(lock || deviceBlocked ? { minutes: config.lockMinutes } : { attempts }) },
        });
      });
    };

    if (!user || !user.active) {
      // Se calcula un hash igualmente para que la respuesta tarde lo mismo exista o no el usuario.
      await hashPassword(input.password);
      throttle.fail(device, input.username);
      await auditNow(db, { username: input.username, action: "auth.login_failed", detail: { reason: "unknown_user", device } });
      throw new TRPCError({ code: "UNAUTHORIZED", message: BAD_CREDENTIALS });
    }

    const now = new Date();
    if (!local && user.lockedUntil && user.lockedUntil > now) {
      const minutes = Math.max(1, Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60_000));
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `Cuenta bloqueada por intentos fallidos desde varios equipos. Intenta de nuevo en ${minutes} min, o entra desde la computadora del servidor.`,
      });
    }

    if (!(await verifyPassword(user.passwordHash, input.password))) {
      await fail("password");
      throw new TRPCError({ code: "UNAUTHORIZED", message: BAD_CREDENTIALS });
    }

    // Segundo factor: con la contraseña correcta, falta el código de la app.
    const secondFactor = hasSecondFactor(user);
    if (secondFactor && !input.code) {
      throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Escribe el código de 6 dígitos de tu app de autenticación." });
    }

    const result = await db.transaction(async (tx) => {
      let method: Awaited<ReturnType<typeof useSecondFactor>> = null;
      if (secondFactor) {
        method = await useSecondFactor(tx, user, input.code);
        if (!method) return null;
      }
      await tx.update(users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: now }).where(eq(users.id, user.id));
      await audit(tx, { user, action: "auth.login", entity: "user", entityId: user.id, detail: { device, ...(secondFactor ? { secondFactor: method } : {}) } });
      if (method === "recuperacion") {
        await audit(tx, { user, action: "auth.2fa_recovery_used", entity: "user", entityId: user.id, detail: { left: (user.recoveryCodes?.length ?? 1) - 1 } });
      }
      const token = await createSession(tx, config, user.id);
      return { token };
    });
    if (!result) {
      await fail("code");
      throw new TRPCError({ code: "UNAUTHORIZED", message: "El código no es correcto o ya venció. Espera al siguiente y vuelve a intentarlo." });
    }
    throttle.succeed(device, input.username);
    return result;
  }),

  logout: authedProcedure.mutation(async ({ ctx }) => {
    await ctx.db.transaction(async (tx) => {
      await tx.delete(sessions).where(eq(sessions.id, ctx.sessionId));
      await audit(tx, { user: ctx.user, action: "auth.logout", entity: "user", entityId: ctx.user.id });
    });
    return { ok: true };
  }),

  /** Usuario de la sesión actual con sus permisos. */
  me: authedProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db
      .select({ attends: users.attends, specialty: users.specialty, professionalId: users.professionalId, totpSecret: users.totpSecret, totpEnabledAt: users.totpEnabledAt })
      .from(users)
      .where(eq(users.id, ctx.user.id))
      .limit(1);
    return {
      ...ctx.user,
      /** Atiende pacientes: puede iniciar consultas y recibir citas. */
      attends: row?.attends ?? false,
      specialty: row?.specialty ?? null,
      professionalId: row?.professionalId ?? null,
      permissions: [...ROLE_PERMISSIONS[ctx.user.role]],
      idleMinutes: ctx.config.sessionIdleMinutes,
      /** Tiene activado el segundo factor (códigos de la app de autenticación). */
      secondFactor: row ? hasSecondFactor(row) : false,
    };
  }),

  changePassword: authedProcedure.input(changePasswordInput).mutation(async ({ ctx, input }) => {
    const [user] = await ctx.db.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
    if (!user || !(await verifyPassword(user.passwordHash, input.current))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "La contraseña actual no es correcta." });
    }
    const passwordHash = await hashPassword(input.next);
    await ctx.db.transaction(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, user.id));
      // Cierra las demás sesiones abiertas de este usuario.
      await tx.delete(sessions).where(and(eq(sessions.userId, user.id), ne(sessions.id, ctx.sessionId)));
      await audit(tx, { user: ctx.user, action: "auth.password_changed", entity: "user", entityId: user.id });
    });
    return { ok: true };
  }),
});
