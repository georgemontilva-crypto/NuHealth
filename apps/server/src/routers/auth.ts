import { TRPCError } from "@trpc/server";
import { and, eq, ne } from "drizzle-orm";
import { ROLE_PERMISSIONS, changePasswordInput, loginInput } from "@nuhealth/shared";
import { sessions, users } from "../db/schema";
import { audit, auditNow } from "../lib/audit";
import { hashPassword, verifyPassword } from "../lib/security";
import { createSession } from "../lib/sessions";
import { authedProcedure, publicProcedure, router } from "../trpc";

const BAD_CREDENTIALS = "Usuario o contraseña incorrectos.";

export const authRouter = router({
  login: publicProcedure.input(loginInput).mutation(async ({ ctx, input }) => {
    const { db, config } = ctx;
    const [user] = await db.select().from(users).where(eq(users.username, input.username)).limit(1);

    if (!user || !user.active) {
      // Se calcula un hash igualmente para que la respuesta tarde lo mismo exista o no el usuario.
      await hashPassword(input.password);
      await auditNow(db, { username: input.username, action: "auth.login_failed", detail: { reason: "unknown_user" } });
      throw new TRPCError({ code: "UNAUTHORIZED", message: BAD_CREDENTIALS });
    }

    const now = new Date();
    if (user.lockedUntil && user.lockedUntil > now) {
      const minutes = Math.max(1, Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60_000));
      throw new TRPCError({
        code: "TOO_MANY_REQUESTS",
        message: `Cuenta bloqueada por intentos fallidos. Intenta de nuevo en ${minutes} min.`,
      });
    }

    if (!(await verifyPassword(user.passwordHash, input.password))) {
      const attempts = user.failedAttempts + 1;
      const lock = attempts >= config.maxFailedLogins;
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({
            failedAttempts: lock ? 0 : attempts,
            lockedUntil: lock ? new Date(now.getTime() + config.lockMinutes * 60_000) : null,
          })
          .where(eq(users.id, user.id));
        await audit(tx, {
          username: user.username,
          action: lock ? "auth.locked" : "auth.login_failed",
          entity: "user",
          entityId: user.id,
          detail: lock ? { minutes: config.lockMinutes } : { attempts },
        });
      });
      throw new TRPCError({ code: "UNAUTHORIZED", message: BAD_CREDENTIALS });
    }

    return db.transaction(async (tx) => {
      await tx.update(users).set({ failedAttempts: 0, lockedUntil: null, lastLoginAt: now }).where(eq(users.id, user.id));
      await audit(tx, { user, action: "auth.login", entity: "user", entityId: user.id });
      const token = await createSession(tx, config, user.id);
      return { token };
    });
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
      .select({ attends: users.attends, specialty: users.specialty, professionalId: users.professionalId })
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
