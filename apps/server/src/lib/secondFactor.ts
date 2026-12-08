import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import type { Executor } from "../db/client";
import { users } from "../db/schema";
import { looksLikeRecoveryCode, spendRecoveryCode, verifyTotp } from "./totp";

type UserRow = typeof users.$inferSelect;

export const hasSecondFactor = (user: Pick<UserRow, "totpSecret" | "totpEnabledAt">) => Boolean(user.totpSecret && user.totpEnabledAt);

/**
 * Comprueba el código del segundo factor de un usuario y lo deja gastado: el mismo código de la
 * app no vale dos veces y un código de recuperación se borra al usarlo.
 * Devuelve cómo se validó, o null si el código no sirve.
 */
export async function useSecondFactor(tx: Executor, user: UserRow, code: string | undefined, allowRecovery = true): Promise<"app" | "recuperacion" | null> {
  if (!hasSecondFactor(user) || !code) return null;
  const step = verifyTotp(user.totpSecret!, code, new Date(), user.totpLastStep);
  if (step !== null) {
    await tx.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
    return "app";
  }
  if (allowRecovery && looksLikeRecoveryCode(code)) {
    const left = spendRecoveryCode(user.recoveryCodes ?? [], code);
    if (left) {
      await tx.update(users).set({ recoveryCodes: left }).where(eq(users.id, user.id));
      return "recuperacion";
    }
  }
  return null;
}

/**
 * Confirmación adicional para acciones delicadas (ver la clave de respaldo, cambiar la contraseña
 * de otra persona). Si quien la hace tiene segundo factor, debe escribir un código vigente de su app.
 * Quien no lo tiene activado pasa: para eso está el aviso que le pide activarlo.
 */
export async function confirmWithSecondFactor(tx: Executor, userId: string, code: string | undefined): Promise<void> {
  const [user] = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || !hasSecondFactor(user)) return;
  if (!code) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Esta acción pide el código de 6 dígitos de tu app de autenticación." });
  }
  // En una acción delicada solo vale el código de la app, no los de recuperación.
  if (!(await useSecondFactor(tx, user, code, false))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "El código no es correcto o ya venció. Espera al siguiente y vuelve a intentarlo." });
  }
}
