import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { formatMoney, planInput } from "@nuhealth/shared";
import { chargeItems, charges, membershipPayments, memberships, patients, plans } from "../db/schema";
import { audit } from "../lib/audit";
import { localToday, membershipStates } from "../lib/plans";
import { kickPortalSync } from "../lib/portalSync";
import { requireLicense, router, withPermission } from "../trpc";
import { requireConfig } from "./billing";

const see = withPermission("patients.view");
const manage = withPermission("clinic.manage").use(requireLicense);
const charge = withPermission("billing.charge").use(requireLicense);

/** Planes de salud de la clínica y afiliación de los pacientes. */
export const plansRouter = router({
  list: see.query(({ ctx }) => ctx.db.select().from(plans).orderBy(desc(plans.active), asc(plans.monthlyPriceMinor))),

  save: manage.input(planInput).mutation(({ ctx, input }) =>
    ctx.db
      .transaction(async (tx) => {
        const { id, ...data } = input;
        let planId = id;
        if (id) {
          const [updated] = await tx.update(plans).set({ ...data, updatedAt: new Date() }).where(eq(plans.id, id)).returning({ id: plans.id });
          if (!updated) throw new TRPCError({ code: "NOT_FOUND", message: "El plan no existe." });
        } else {
          const [created] = await tx.insert(plans).values(data).returning({ id: plans.id });
          planId = created!.id;
        }
        await audit(tx, { user: ctx.user, action: "plan.saved", entity: "plan", entityId: planId, detail: { name: input.name, active: input.active, benefits: input.benefits.length } });
        return { id: planId! };
      })
      .finally(kickPortalSync),
  ),

  /** Pacientes que pidieron un plan (en la app o en la clínica) y todavía no pagan la primera mensualidad. */
  requests: see.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({ patientId: patients.id, firstName: patients.firstName, lastName: patients.lastName, recordNumber: patients.recordNumber, planName: plans.name, requestedAt: memberships.requestedAt, origin: memberships.origin })
      .from(memberships)
      .innerJoin(patients, eq(patients.id, memberships.patientId))
      .innerJoin(plans, eq(plans.id, memberships.planId))
      .where(eq(memberships.status, "solicitada"))
      .orderBy(desc(memberships.requestedAt))
      .limit(50);
    const states = await membershipStates(ctx.db, rows.map((r) => r.patientId));
    return rows.filter((r) => states.get(r.patientId)?.status === "solicitada");
  }),

  /** El plan de un paciente, con lo pagado y lo que tiene habilitado hoy. */
  membership: see.input(z.object({ patientId: z.uuid() })).query(async ({ ctx, input }) => {
    const state = (await membershipStates(ctx.db, [input.patientId])).get(input.patientId) ?? null;
    const config = state ? await requireConfig(ctx.db).catch(() => null) : null;
    return state ? { ...state, monthlyPrice: config ? formatMoney(state.monthlyPriceMinor, config.base) : "" } : null;
  }),

  /** Afilia al paciente a un plan. Empieza a contar cuando paga la primera mensualidad. */
  enroll: charge.input(z.object({ patientId: z.uuid(), planId: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db
      .transaction(async (tx) => {
        const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(and(eq(patients.id, input.patientId), eq(patients.active, true))).limit(1);
        if (!patient) throw new TRPCError({ code: "NOT_FOUND", message: "El paciente no existe." });
        const [plan] = await tx.select().from(plans).where(and(eq(plans.id, input.planId), eq(plans.active, true))).limit(1);
        if (!plan) throw new TRPCError({ code: "BAD_REQUEST", message: "Ese plan no está disponible." });
        const [live] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.patientId, input.patientId), ne(memberships.status, "cancelada"))).limit(1);
        if (live) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente ya tiene un plan. Cancélalo antes de afiliarlo a otro." });
        const [created] = await tx.insert(memberships).values({ patientId: input.patientId, planId: plan.id, status: "solicitada", createdBy: ctx.user.id }).returning({ id: memberships.id });
        await audit(tx, { user: ctx.user, action: "plan.enrolled", entity: "patient", entityId: input.patientId, detail: { recordNumber: patient.recordNumber, plan: plan.name } });
        return created!;
      })
      .finally(kickPortalSync),
  ),

  /**
   * Carga mensualidades a Caja. Se cobran allí como cualquier cobro; cuando quedan pagadas,
   * cuentan para el plan y para los plazos de espera.
   */
  charge: charge.input(z.object({ patientId: z.uuid(), months: z.number().int().min(1, "Mínimo 1 mes").max(12, "Máximo 12 meses a la vez") })).mutation(({ ctx, input }) =>
    ctx.db
      .transaction(async (tx) => {
        const config = await requireConfig(tx);
        const state = (await membershipStates(tx, [input.patientId])).get(input.patientId);
        if (!state) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene un plan." });
        if (state.monthsPending > 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Ya hay mensualidades cargadas en Caja sin pagar. Cóbralas o anula ese cobro primero." });
        const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, input.patientId)).limit(1);
        const totalMinor = state.monthlyPriceMinor * input.months;
        const [created] = await tx.insert(charges).values({ patientId: input.patientId, currency: config.base, totalMinor, notes: "", createdBy: ctx.user.id }).returning({ id: charges.id, number: charges.number });
        if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear el cobro." });
        await tx.insert(chargeItems).values({ chargeId: created.id, description: `${/^plan\b/i.test(state.planName) ? "" : "Plan "}${state.planName} · mensualidad`, quantity: input.months, unitPriceMinor: state.monthlyPriceMinor, totalMinor, position: 0 });
        await tx.insert(membershipPayments).values({ membershipId: state.id, chargeId: created.id, months: input.months, createdBy: ctx.user.id });
        // El plan cuenta desde el primer cobro; si estaba vencido, lo pagado se sigue sumando a la antigüedad.
        const [row] = await tx.select({ startedOn: memberships.startedOn }).from(memberships).where(eq(memberships.id, state.id)).limit(1);
        await tx.update(memberships).set({ status: "activa", ...(row?.startedOn ? {} : { startedOn: localToday() }) }).where(eq(memberships.id, state.id));
        await audit(tx, { user: ctx.user, action: "plan.charged", entity: "charge", entityId: created.id, detail: { number: created.number, recordNumber: patient?.recordNumber ?? null, plan: state.planName, months: input.months, total: formatMoney(totalMinor, config.base) } });
        return created;
      })
      .finally(kickPortalSync),
  ),

  cancel: charge.input(z.object({ patientId: z.uuid(), reason: z.string().trim().min(3, "Escribe el motivo").max(200) })).mutation(({ ctx, input }) =>
    ctx.db
      .transaction(async (tx) => {
        const [live] = await tx.select().from(memberships).where(and(eq(memberships.patientId, input.patientId), ne(memberships.status, "cancelada"))).limit(1);
        if (!live) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no tiene un plan." });
        await tx.update(memberships).set({ status: "cancelada", cancelledBy: ctx.user.id, cancelledAt: new Date(), cancelReason: input.reason }).where(eq(memberships.id, live.id));
        await audit(tx, { user: ctx.user, action: "plan.cancelled", entity: "patient", entityId: input.patientId, detail: { reason: input.reason } });
        return { ok: true };
      })
      .finally(kickPortalSync),
  ),
});
