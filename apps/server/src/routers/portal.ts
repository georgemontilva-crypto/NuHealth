import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { portalSettingsInput } from "@nuhealth/shared";
import { patients, portalAccess } from "../db/schema";
import { audit } from "../lib/audit";
import { getPortalSettings, readPortalKey, syncOnce, writePortalKey } from "../lib/portalSync";
import { sha256 } from "../lib/security";
import { setSetting } from "../lib/settings";
import { newTotpSecret, verifyTotp } from "../lib/totp";
import { requireLicense, router, withPermission } from "../trpc";

const manage = withPermission("clinic.manage").use(requireLicense);
const invite = withPermission("portal.invite").use(requireLicense);
const see = withPermission("portal.invite");

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_DAYS = 7;
const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

export const portalRouter = router({
  /** Configuración y estado del enlace con la app del paciente. La clave nunca se devuelve. */
  settings: withPermission("clinic.manage").query(async ({ ctx }) => ({ ...(await getPortalSettings(ctx.db)), hasKey: Boolean(readPortalKey(ctx.config.dataDir)) })),

  save: manage.input(portalSettingsInput).mutation(async ({ ctx, input }) => {
    const { key, ...rest } = input;
    if (rest.booking.from >= rest.booking.to) throw new TRPCError({ code: "BAD_REQUEST", message: "La hora de inicio debe ser anterior a la de cierre." });
    if (key) writePortalKey(ctx.config.dataDir, key);
    if (rest.enabled && (!rest.url || !readPortalKey(ctx.config.dataDir))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "Para activar la app hacen falta la dirección del servicio y la clave de enlace." });
    }
    await ctx.db.transaction(async (tx) => {
      const current = await getPortalSettings(tx);
      await setSetting(tx, "portal", { ...current, ...rest, url: rest.url.replace(/\/+$/, "") });
      await audit(tx, { user: ctx.user, action: "portal.configured", detail: { enabled: rest.enabled, url: rest.url, booking: rest.booking.enabled, keyChanged: Boolean(key) } });
    });
    return { ok: true };
  }),

  /** Sincroniza ahora, sin esperar al siguiente minuto. */
  syncNow: manage.mutation(({ ctx }) => syncOnce(ctx.database, ctx.config.dataDir)),

  /** Estado del acceso de un paciente a la app. */
  access: see.input(z.object({ patientId: z.uuid() })).query(async ({ ctx, input }) => {
    const settings = await getPortalSettings(ctx.db);
    const [row] = await ctx.db.select().from(portalAccess).where(eq(portalAccess.patientId, input.patientId)).limit(1);
    const now = new Date();
    return {
      available: settings.enabled,
      status: !row ? ("sin_acceso" as const) : row.status === "invitado" && (!row.codeExpiresAt || row.codeExpiresAt < now) ? ("codigo_vencido" as const) : row.status,
      codeExpiresAt: row?.status === "invitado" ? row.codeExpiresAt : null,
      activatedAt: row?.activatedAt ?? null,
    };
  }),

  /**
   * Entrega el acceso: genera un código de activación que se le da al paciente en persona.
   * Se muestra una sola vez. Con él y su documento, el paciente crea su cuenta en la app.
   */
  invite: invite.input(z.object({ patientId: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      if (!(await getPortalSettings(tx)).enabled) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "La app del paciente no está activada en esta clínica." });
      const [patient] = await tx
        .select({ recordNumber: patients.recordNumber, docNumber: patients.docNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "NOT_FOUND", message: "El paciente no existe." });
      if (!patient.docNumber) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente necesita un número de documento en su ficha: con él entra a la app." });
      const [current] = await tx.select().from(portalAccess).where(eq(portalAccess.patientId, input.patientId)).limit(1);
      if (current?.status === "activo") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente ya tiene su cuenta activa. Para darle un código nuevo, primero retira su acceso." });

      const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
      const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
      const expiresAt = new Date(Date.now() + CODE_DAYS * 86_400_000);
      const values = { status: "invitado" as const, codeHash: sha256(cleanCode(code)), codeExpiresAt: expiresAt, invitedBy: ctx.user.id, invitedAt: new Date(), activatedAt: null, revokedAt: null };
      await tx
        .insert(portalAccess)
        .values({ patientId: input.patientId, checkinSecret: newTotpSecret(), ...values })
        // Al volver a invitar se renueva también el secreto de identidad.
        .onConflictDoUpdate({ target: portalAccess.patientId, set: { ...values, checkinSecret: newTotpSecret(), checkinLastStep: null } });
      await audit(tx, { user: ctx.user, action: "portal.invited", entity: "patient", entityId: input.patientId, detail: { recordNumber: patient.recordNumber } });
      return { code, expiresAt };
    }),
  ),

  /** Retira el acceso: la cuenta del paciente deja de funcionar en la siguiente sincronización. */
  revoke: invite.input(z.object({ patientId: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(portalAccess).where(eq(portalAccess.patientId, input.patientId)).limit(1);
      if (!row || row.status === "revocado") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene acceso a la app." });
      await tx.update(portalAccess).set({ status: "revocado", codeHash: null, codeExpiresAt: null, revokedAt: new Date() }).where(eq(portalAccess.patientId, input.patientId));
      await audit(tx, { user: ctx.user, action: "portal.revoked", entity: "patient", entityId: input.patientId });
      return { ok: true };
    }),
  ),

  /**
   * Comprueba el código de identidad que el paciente muestra en su app. Funciona sin internet:
   * la clínica y la app comparten un secreto y calculan el mismo código de 30 segundos.
   */
  checkin: see.input(z.object({ patientId: z.uuid(), code: z.string().trim().max(12) })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(portalAccess).where(eq(portalAccess.patientId, input.patientId)).limit(1);
      if (!row || row.status !== "activo") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene la app activa." });
      const step = verifyTotp(row.checkinSecret, input.code, new Date(), row.checkinLastStep);
      if (step === null) throw new TRPCError({ code: "BAD_REQUEST", message: "El código no coincide o ya venció. Pide al paciente el que muestra la app ahora." });
      await tx.update(portalAccess).set({ checkinLastStep: step }).where(eq(portalAccess.patientId, input.patientId));
      const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, input.patientId)).limit(1);
      await audit(tx, { user: ctx.user, action: "portal.checkin", entity: "patient", entityId: input.patientId, detail: { recordNumber: patient?.recordNumber ?? null } });
      return { ok: true };
    }),
  ),
});
