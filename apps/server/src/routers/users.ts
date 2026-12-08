import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { secondFactorCode, userCreateInput, userResetPasswordInput, userUpdateInput } from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { sessions, users } from "../db/schema";
import { audit } from "../lib/audit";
import { confirmWithSecondFactor } from "../lib/secondFactor";
import { hashPassword } from "../lib/security";
import { requireLicense, router, withPermission } from "../trpc";

const manage = withPermission("users.manage");

async function otherActiveAdmins(tx: Executor, exceptId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, true), ne(users.id, exceptId)));
  return row?.n ?? 0;
}

export const usersRouter = router({
  list: manage.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        active: users.active,
        secondFactor: sql<boolean>`${users.totpEnabledAt} is not null and ${users.totpSecret} is not null`,
        attends: users.attends,
        specialty: users.specialty,
        professionalId: users.professionalId,
        lockedUntil: users.lockedUntil,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
      })
      .from(users)
      .orderBy(asc(users.fullName));
    const now = new Date();
    return rows.map(({ lockedUntil, ...u }) => ({ ...u, locked: Boolean(lockedUntil && lockedUntil > now) }));
  }),

  create: manage.use(requireLicense).input(userCreateInput).mutation(async ({ ctx, input }) => {
    const passwordHash = await hashPassword(input.password);
    return ctx.db.transaction(async (tx) => {
      const [taken] = await tx.select({ id: users.id }).from(users).where(eq(users.username, input.username)).limit(1);
      if (taken) throw new TRPCError({ code: "CONFLICT", message: "Ese nombre de usuario ya existe." });
      const [created] = await tx
        .insert(users)
        .values({
          username: input.username,
          fullName: input.fullName,
          role: input.role,
          passwordHash,
          attends: input.attends ?? input.role === "medico",
          specialty: input.specialty || null,
          professionalId: input.professionalId || null,
        })
        .returning({ id: users.id });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear el usuario." });
      await audit(tx, {
        user: ctx.user,
        action: "user.created",
        entity: "user",
        entityId: created.id,
        detail: { username: input.username, role: input.role },
      });
      return created;
    });
  }),

  update: manage.input(userUpdateInput).mutation(async ({ ctx, input }) => {
    const { id, ...changes } = input;
    return ctx.db.transaction(async (tx) => {
      const [current] = await tx.select().from(users).where(eq(users.id, id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "El usuario no existe." });

      if (id === ctx.user.id && changes.active === false) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No puedes desactivar tu propia cuenta." });
      }
      const losesAdmin =
        current.role === "admin" &&
        current.active &&
        (changes.active === false || (changes.role !== undefined && changes.role !== "admin"));
      if (losesAdmin && (await otherActiveAdmins(tx, id)) === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Debe quedar al menos un administrador activo." });
      }

      await tx
        .update(users)
        .set({
          ...changes,
          ...(changes.specialty !== undefined ? { specialty: changes.specialty || null } : {}),
          ...(changes.professionalId !== undefined ? { professionalId: changes.professionalId || null } : {}),
          // Al reactivar una cuenta se levanta también el bloqueo por intentos fallidos.
          ...(changes.active === true ? { failedAttempts: 0, lockedUntil: null } : {}),
        })
        .where(eq(users.id, id));
      if (changes.active === false || (changes.role !== undefined && changes.role !== current.role)) {
        await tx.delete(sessions).where(eq(sessions.userId, id));
      }
      await audit(tx, {
        user: ctx.user,
        action: "user.updated",
        entity: "user",
        entityId: id,
        detail: { username: current.username, ...changes },
      });
      return { ok: true };
    });
  }),

  resetPassword: manage.input(userResetPasswordInput.extend({ code: secondFactorCode })).mutation(async ({ ctx, input }) => {
    const passwordHash = await hashPassword(input.password);
    return ctx.db.transaction(async (tx) => {
      await confirmWithSecondFactor(tx, ctx.user.id, input.code);
      const [current] = await tx
        .select({ id: users.id, username: users.username })
        .from(users)
        .where(eq(users.id, input.id))
        .limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "El usuario no existe." });
      await tx
        .update(users)
        .set({ passwordHash, failedAttempts: 0, lockedUntil: null })
        .where(eq(users.id, input.id));
      await tx.delete(sessions).where(eq(sessions.userId, input.id));
      await audit(tx, {
        user: ctx.user,
        action: "user.password_reset",
        entity: "user",
        entityId: input.id,
        detail: { username: current.username },
      });
      return { ok: true };
    });
  }),

  /**
   * Quita el segundo factor de un usuario que perdió su teléfono, para que lo active de nuevo.
   * Lo hace administración, confirmando con su propio código. Cierra las sesiones de esa persona.
   */
  resetSecondFactor: manage.input(z.object({ id: z.uuid(), code: secondFactorCode })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      if (input.id === ctx.user.id) throw new TRPCError({ code: "BAD_REQUEST", message: "El tuyo se desactiva desde Ajustes, con tu contraseña y un código." });
      await confirmWithSecondFactor(tx, ctx.user.id, input.code);
      const [target] = await tx.select({ id: users.id, username: users.username }).from(users).where(eq(users.id, input.id)).limit(1);
      if (!target) throw new TRPCError({ code: "NOT_FOUND", message: "El usuario no existe." });
      await tx.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null }).where(eq(users.id, input.id));
      await tx.delete(sessions).where(eq(sessions.userId, input.id));
      await audit(tx, { user: ctx.user, action: "user.2fa_reset", entity: "user", entityId: input.id, detail: { username: target.username } });
      return { ok: true };
    }),
  ),
});
