import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { clinic, users } from "../db/schema";
import { audit } from "../lib/audit";
import { hasSecondFactor, useSecondFactor } from "../lib/secondFactor";
import { verifyPassword } from "../lib/security";
import { newRecoveryCodes, newTotpSecret, otpauthUri, verifyTotp } from "../lib/totp";
import { authedProcedure, router } from "../trpc";

const password = z.string().min(1, "Escribe tu contraseña").max(128);
const code = z.string().trim().min(6, "Escribe el código de 6 dígitos").max(20);

export const twoFactorRouter = router({
  /** Estado del segundo factor de quien pregunta. */
  status: authedProcedure.query(async ({ ctx }) => {
    const [user] = await ctx.db.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
    return { enabled: user ? hasSecondFactor(user) : false, enabledAt: user?.totpEnabledAt ?? null, recoveryCodesLeft: user?.recoveryCodes?.length ?? 0 };
  }),

  /**
   * Empieza la activación: genera el secreto y lo entrega para escanearlo con la app del teléfono.
   * Pide la contraseña: una sesión dejada abierta no basta para cambiar cómo se entra.
   * No queda activo hasta confirmar con un código.
   */
  begin: authedProcedure.input(z.object({ password })).mutation(async ({ ctx, input }) => {
    const [user] = await ctx.db.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
    if (!user || !(await verifyPassword(user.passwordHash, input.password))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "La contraseña no es correcta." });
    }
    if (hasSecondFactor(user)) throw new TRPCError({ code: "BAD_REQUEST", message: "El segundo factor ya está activado." });
    const secret = newTotpSecret();
    await ctx.db.update(users).set({ totpSecret: secret, totpEnabledAt: null, totpLastStep: null }).where(eq(users.id, user.id));
    const [c] = await ctx.db.select({ name: clinic.name }).from(clinic).limit(1);
    return { secret, uri: otpauthUri(secret, user.username, c?.name ?? "") };
  }),

  /** Termina la activación con un código de la app. Entrega los códigos de recuperación, que se muestran una sola vez. */
  confirm: authedProcedure.input(z.object({ code })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
      if (!user?.totpSecret) throw new TRPCError({ code: "BAD_REQUEST", message: "Primero hay que empezar la activación." });
      if (hasSecondFactor(user)) throw new TRPCError({ code: "BAD_REQUEST", message: "El segundo factor ya está activado." });
      const step = verifyTotp(user.totpSecret, input.code);
      if (step === null) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "El código no coincide. Revisa que la fecha y la hora del teléfono y del servidor estén correctas, y prueba con el siguiente código.",
        });
      }
      const recovery = newRecoveryCodes();
      await tx.update(users).set({ totpEnabledAt: new Date(), totpLastStep: step, recoveryCodes: recovery.hashes }).where(eq(users.id, user.id));
      await audit(tx, { user: ctx.user, action: "auth.2fa_enabled", entity: "user", entityId: user.id });
      return { recoveryCodes: recovery.codes };
    }),
  ),

  /** Desactiva el segundo factor propio. Pide la contraseña y un código vigente. */
  disable: authedProcedure.input(z.object({ password, code })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.id, ctx.user.id)).limit(1);
      if (!user || !(await verifyPassword(user.passwordHash, input.password))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "La contraseña no es correcta." });
      }
      if (!hasSecondFactor(user)) throw new TRPCError({ code: "BAD_REQUEST", message: "El segundo factor no está activado." });
      if (!(await useSecondFactor(tx, user, input.code))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "El código no es correcto o ya venció." });
      }
      await tx.update(users).set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, recoveryCodes: null }).where(eq(users.id, user.id));
      await audit(tx, { user: ctx.user, action: "auth.2fa_disabled", entity: "user", entityId: user.id });
      return { ok: true };
    }),
  ),
});
