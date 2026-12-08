import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, inArray, isNull, ne, or } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { z } from "zod";
import { can, formatMoney, portalSettingsInput } from "@nuhealth/shared";
import { appointments, certificates, chargeItems, charges, emergencyRequests, patients, portalAccess, portalApprovals } from "../db/schema";
import { audit } from "../lib/audit";
import { ROOM_EARLY_MINUTES, chargeHash, consentHash, describeApprovals, ensureVideoKey, getPortalSettings, kickPortalSync, readPortalKey, syncOnce, writePortalKey } from "../lib/portalSync";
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
    }).finally(kickPortalSync),
  ),

  /** Retira el acceso: la cuenta del paciente deja de funcionar en la siguiente sincronización. */
  revoke: invite.input(z.object({ patientId: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(portalAccess).where(eq(portalAccess.patientId, input.patientId)).limit(1);
      if (!row || row.status === "revocado") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene acceso a la app." });
      await tx.update(portalAccess).set({ status: "revocado", codeHash: null, codeExpiresAt: null, revokedAt: new Date() }).where(eq(portalAccess.patientId, input.patientId));
      await audit(tx, { user: ctx.user, action: "portal.revoked", entity: "patient", entityId: input.patientId });
      return { ok: true };
    }).finally(kickPortalSync),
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

  /* ───────────── Firmas y aprobaciones ───────────── */

  /**
   * Lo que se le ha pedido firmar o aprobar a un paciente, y lo que todavía se le puede pedir:
   * consentimientos emitidos y cobros pendientes que aún no tienen una solicitud viva.
   */
  approvals: see.input(z.object({ patientId: z.uuid() })).query(async ({ ctx, input }) => {
    const seesRecords = can(ctx.user.role, "records.view");
    const seesBilling = can(ctx.user.role, "billing.view");
    const rows = await ctx.db.select().from(portalApprovals).where(eq(portalApprovals.patientId, input.patientId)).orderBy(desc(portalApprovals.requestedAt)).limit(60);
    const visible = rows.filter((r) => (r.kind === "consentimiento" ? seesRecords : seesBilling));
    const described = await describeApprovals(ctx.db, visible);
    const live = (id: string | null) => rows.some((r) => (r.certificateId === id || r.chargeId === id) && (r.status === "pendiente" || r.status === "aprobado"));
    const consents = seesRecords
      ? await ctx.db
          .select({ id: certificates.id, number: certificates.number, title: certificates.title, createdAt: certificates.createdAt })
          .from(certificates)
          .where(and(eq(certificates.patientId, input.patientId), eq(certificates.kind, "consentimiento"), isNull(certificates.voidedAt)))
          .orderBy(desc(certificates.createdAt))
          .limit(30)
      : [];
    const bills = seesBilling
      ? await ctx.db
          .select({ id: charges.id, number: charges.number, currency: charges.currency, totalMinor: charges.totalMinor, createdAt: charges.createdAt })
          .from(charges)
          .where(and(eq(charges.patientId, input.patientId), eq(charges.status, "pendiente")))
          .orderBy(desc(charges.createdAt))
          .limit(30)
      : [];
    return {
      requests: visible.flatMap((r) => {
        const shown = described.get(r.id);
        const title = shown?.title ?? (r.kind === "consentimiento" ? "Consentimiento" : "Cobro");
        return [{ id: r.id, kind: r.kind, title, detail: shown?.charge?.total ?? "", status: r.status, requestedAt: r.requestedAt, respondedAt: r.respondedAt, signerName: r.signerName, declineReason: r.declineReason, signature: r.signature, certificateId: r.certificateId }];
      }),
      consents: consents.filter((c) => !live(c.id)).map((c) => ({ id: c.id, label: `${c.title} · N.º ${String(c.number).padStart(6, "0")}` })),
      charges: bills.filter((c) => !live(c.id)).map((c) => ({ id: c.id, label: `Cobro N.º ${String(c.number).padStart(6, "0")} · ${formatMoney(c.totalMinor, c.currency)}` })),
    };
  }),

  /** Le pide al paciente que firme un consentimiento o apruebe un cobro desde su app. */
  requestApproval: invite.input(z.union([z.object({ certificateId: z.uuid() }), z.object({ chargeId: z.uuid() })])).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const consent = "certificateId" in input;
      if (!can(ctx.user.role, consent ? "records.view" : "billing.view")) throw new TRPCError({ code: "FORBIDDEN", message: "No tienes permiso para pedir esto." });
      let patientId: string;
      let hash: string;
      let number: number;
      if (consent) {
        const [cert] = await tx.select().from(certificates).where(eq(certificates.id, input.certificateId)).limit(1);
        if (!cert || cert.kind !== "consentimiento") throw new TRPCError({ code: "NOT_FOUND", message: "El consentimiento no existe." });
        if (cert.voidedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Ese documento está anulado." });
        [patientId, hash, number] = [cert.patientId, consentHash(cert), cert.number];
      } else {
        const [bill] = await tx.select().from(charges).where(eq(charges.id, input.chargeId)).limit(1);
        if (!bill) throw new TRPCError({ code: "NOT_FOUND", message: "El cobro no existe." });
        if (bill.status !== "pendiente") throw new TRPCError({ code: "BAD_REQUEST", message: "Solo se pide aprobación de cobros pendientes." });
        const items = await tx.select().from(chargeItems).where(eq(chargeItems.chargeId, bill.id)).orderBy(asc(chargeItems.position));
        [patientId, hash, number] = [bill.patientId, chargeHash(bill, items), bill.number];
      }
      const [access] = await tx.select({ status: portalAccess.status, recordNumber: patients.recordNumber }).from(portalAccess).innerJoin(patients, eq(patients.id, portalAccess.patientId)).where(eq(portalAccess.patientId, patientId)).limit(1);
      if (!access || access.status !== "activo") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene la app activa." });
      const target = consent ? eq(portalApprovals.certificateId, input.certificateId) : eq(portalApprovals.chargeId, input.chargeId);
      const [existing] = await tx.select({ status: portalApprovals.status }).from(portalApprovals).where(and(target, inArray(portalApprovals.status, ["pendiente", "aprobado"]))).limit(1);
      if (existing) throw new TRPCError({ code: "BAD_REQUEST", message: existing.status === "aprobado" ? "El paciente ya lo aprobó desde la app." : "Ya se le pidió al paciente y está esperando su respuesta." });
      const [created] = await tx
        .insert(portalApprovals)
        .values({ patientId, kind: consent ? "consentimiento" : "cobro", certificateId: consent ? input.certificateId : null, chargeId: consent ? null : input.chargeId, hash, requestedBy: ctx.user.id })
        .returning({ id: portalApprovals.id });
      await audit(tx, { user: ctx.user, action: "portal.approval_requested", entity: consent ? "certificate" : "charge", entityId: consent ? input.certificateId : input.chargeId, detail: { recordNumber: access.recordNumber, number, kind: consent ? "consentimiento" : "cobro" } });
      return created!;
    }).finally(kickPortalSync),
  ),

  /** Retira una solicitud que el paciente todavía no respondió. */
  cancelApproval: invite.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(portalApprovals).where(and(eq(portalApprovals.id, input.id), ne(portalApprovals.status, "cancelado"))).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La solicitud no existe." });
      if (row.status !== "pendiente") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente ya respondió: la respuesta no se puede borrar." });
      await tx.update(portalApprovals).set({ status: "cancelado", cancelledBy: ctx.user.id, respondedAt: new Date() }).where(eq(portalApprovals.id, input.id));
      await audit(tx, { user: ctx.user, action: "portal.approval_cancelled", entity: row.kind === "consentimiento" ? "certificate" : "charge", entityId: row.certificateId ?? row.chargeId ?? row.id });
      return { ok: true };
    }).finally(kickPortalSync),
  ),

  /* ───────────── Videollamada ───────────── */

  /**
   * Enlace con el que el profesional entra a la videollamada de una cita virtual. Lleva una clave
   * propia de esa cita: quien tenga el enlace entra como el profesional, así que no se comparte.
   */
  videoLink: withPermission("agenda.view").input(z.object({ appointmentId: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const settings = await getPortalSettings(tx);
      if (!settings.enabled || !settings.url) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "La app del paciente no está activada en esta clínica." });
      const [a] = await tx.select().from(appointments).where(eq(appointments.id, input.appointmentId)).limit(1);
      if (!a) throw new TRPCError({ code: "NOT_FOUND", message: "La cita no existe." });
      if (a.modality !== "virtual") throw new TRPCError({ code: "BAD_REQUEST", message: "Esta cita es presencial." });
      if (a.doctorId !== ctx.user.id && !can(ctx.user.role, "clinic.manage")) throw new TRPCError({ code: "FORBIDDEN", message: "Solo el profesional de la cita entra a su videollamada." });
      const [access] = await tx.select({ status: portalAccess.status }).from(portalAccess).where(eq(portalAccess.patientId, a.patientId)).limit(1);
      if (access?.status !== "activo") throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene la app activa: no puede entrar a la videollamada." });
      const key = await ensureVideoKey(tx, a.id);
      return { url: `${settings.url}/#sala/${a.id}/${key}`, opensAt: new Date(a.startsAt.getTime() - ROOM_EARLY_MINUTES * 60_000) };
    }),
  ),

  /* ───────────── Ambulancia ───────────── */

  /** Solicitudes de ambulancia sin atender, y las atendidas en las últimas 24 horas. */
  emergencies: see.query(({ ctx }) =>
    ctx.db
      .select({
        id: emergencyRequests.id,
        patientId: emergencyRequests.patientId,
        firstName: patients.firstName,
        lastName: patients.lastName,
        recordNumber: patients.recordNumber,
        patientPhone: patients.phone,
        lat: emergencyRequests.lat,
        lng: emergencyRequests.lng,
        accuracy: emergencyRequests.accuracy,
        address: emergencyRequests.address,
        note: emergencyRequests.note,
        phone: emergencyRequests.phone,
        requestedAt: emergencyRequests.requestedAt,
        receivedAt: emergencyRequests.receivedAt,
        attendedAt: emergencyRequests.attendedAt,
        outcome: emergencyRequests.outcome,
      })
      .from(emergencyRequests)
      .innerJoin(patients, eq(patients.id, emergencyRequests.patientId))
      .where(or(isNull(emergencyRequests.attendedAt), gte(emergencyRequests.receivedAt, new Date(Date.now() - 86_400_000))))
      .orderBy(desc(emergencyRequests.receivedAt))
      .limit(30),
  ),

  /** Marca una solicitud como atendida, con lo que se hizo. Queda con quién y cuándo. */
  attendEmergency: invite.input(z.object({ id: z.uuid(), outcome: z.string().trim().min(3, "Escribe qué se hizo").max(300) })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(emergencyRequests).where(eq(emergencyRequests.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La solicitud no existe." });
      if (row.attendedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "Esta solicitud ya fue atendida." });
      await tx.update(emergencyRequests).set({ attendedBy: ctx.user.id, attendedAt: new Date(), outcome: input.outcome }).where(eq(emergencyRequests.id, input.id));
      await audit(tx, { user: ctx.user, action: "portal.ambulance_attended", entity: "patient", entityId: row.patientId, detail: { outcome: input.outcome } });
      return { ok: true };
    }).finally(kickPortalSync),
  ),
});
