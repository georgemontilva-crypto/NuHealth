import { TRPCError } from "@trpc/server";
import { and, asc, count, eq, ilike, ne, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { can, patientInput, type PatientInput, type Role } from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { patients } from "../db/schema";
import { audit } from "../lib/audit";
import { getPortalSettings, issueInvite, kickPortalSync } from "../lib/portalSync";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("patients.view");
const edit = withPermission("patients.edit").use(requireLicense);

const orNull = (value: string) => (value.length > 0 ? value : null);

/**
 * Qué parte clínica de la ficha ve cada rol:
 *   - antecedentes: solo quien ve la historia clínica (médico, enfermería, administración);
 *   - alergias: además, quien registra pacientes y quien despacha o procesa muestras, porque las necesita para no hacer daño.
 * Caja y auditoría no reciben ninguna de las dos.
 */
export const seesBackground = (role: Role) => can(role, "records.view");
export const seesAllergies = (role: Role) => can(role, "records.view") || can(role, "patients.edit") || can(role, "pharmacy.dispense") || can(role, "lab.result");

/** Quita puntos y espacios de un documento: "12.345.678" → "12345678". */
const normalizeDoc = (value: string) => value.replace(/[.\s]/g, "").toUpperCase();

function toRow(input: PatientInput) {
  return {
    docType: input.docType,
    docNumber: input.docType === "SD" ? null : normalizeDoc(input.docNumber),
    firstName: input.firstName,
    lastName: input.lastName,
    birthDate: orNull(input.birthDate),
    sex: input.sex,
    phone: orNull(input.phone),
    email: orNull(input.email),
    address: orNull(input.address),
    allergies: orNull(input.allergies),
    background: orNull(input.background),
    guardianName: orNull(input.guardianName),
    guardianDoc: orNull(input.guardianDoc),
  };
}

async function assertUniqueDocument(tx: Executor, row: ReturnType<typeof toRow>, exceptId?: string) {
  if (!row.docNumber) return;
  const [dup] = await tx
    .select({ recordNumber: patients.recordNumber })
    .from(patients)
    .where(
      and(
        eq(patients.docType, row.docType),
        eq(patients.docNumber, row.docNumber),
        exceptId ? ne(patients.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  if (dup) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Ya existe un paciente con ese documento (historia N.º ${dup.recordNumber}).`,
    });
  }
}

export const patientsRouter = router({
  list: view
    .input(
      z.object({
        q: z.string().trim().max(80).default(""),
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(100).default(20),
      }),
    )
    .query(async ({ ctx, input }) => {
      const conditions: (SQL | undefined)[] = [eq(patients.active, true)];
      const terms = input.q.split(/\s+/).filter(Boolean).slice(0, 5);
      for (const term of terms) {
        const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
        const options: (SQL | undefined)[] = [
          ilike(patients.firstName, like),
          ilike(patients.lastName, like),
          ilike(patients.docNumber, `%${normalizeDoc(term).replace(/[\\%_]/g, "\\$&")}%`),
        ];
        if (/^\d{1,9}$/.test(term)) options.push(eq(patients.recordNumber, Number(term)));
        conditions.push(or(...options));
      }
      const where = and(...conditions);

      const [totalRow] = await ctx.db.select({ n: count() }).from(patients).where(where);
      const items = await ctx.db
        .select({
          id: patients.id,
          recordNumber: patients.recordNumber,
          docType: patients.docType,
          docNumber: patients.docNumber,
          firstName: patients.firstName,
          lastName: patients.lastName,
          birthDate: patients.birthDate,
          sex: patients.sex,
          phone: patients.phone,
        })
        .from(patients)
        .where(where)
        .orderBy(asc(patients.lastName), asc(patients.firstName))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize);

      return { items, total: totalRow?.n ?? 0, page: input.page, pageSize: input.pageSize };
    }),

  /** Ficha completa. Cada consulta queda en el registro de auditoría. */
  get: view.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    return ctx.db.transaction(async (tx) => {
      const [patient] = await tx.select().from(patients).where(eq(patients.id, input.id)).limit(1);
      if (!patient) throw new TRPCError({ code: "NOT_FOUND", message: "El paciente no existe." });
      await audit(tx, {
        user: ctx.user,
        action: "patient.viewed",
        entity: "patient",
        entityId: patient.id,
        detail: { recordNumber: patient.recordNumber },
      });
      const background = seesBackground(ctx.user.role);
      const allergies = seesAllergies(ctx.user.role);
      return {
        ...patient,
        allergies: allergies ? patient.allergies : null,
        background: background ? patient.background : null,
        /** Lo que este rol no recibe: la interfaz no debe mostrarlo como "sin registrar". */
        hidden: { allergies: !allergies, background: !background },
      };
    });
  }),

  create: edit.input(patientInput).mutation(async ({ ctx, input }) => {
    // Los antecedentes los escribe quien ve la historia: de otro rol no se aceptan.
    const row = { ...toRow(input), ...(seesBackground(ctx.user.role) ? {} : { background: null }) };
    return ctx.db.transaction(async (tx) => {
      await assertUniqueDocument(tx, row);
      const [created] = await tx
        .insert(patients)
        .values({ ...row, createdBy: ctx.user.id })
        .returning({ id: patients.id, recordNumber: patients.recordNumber });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo registrar el paciente." });
      await audit(tx, {
        user: ctx.user,
        action: "patient.created",
        entity: "patient",
        entityId: created.id,
        detail: { recordNumber: created.recordNumber },
      });
      // Con la app activada, el paciente sale del registro con su acceso: el código se entrega ahí mismo.
      const portal = await getPortalSettings(tx);
      if (portal.enabled && portal.autoInvite && row.docNumber) {
        const invite = await issueInvite(tx, created.id, ctx.user.id);
        await audit(tx, { user: ctx.user, action: "portal.invited", entity: "patient", entityId: created.id, detail: { recordNumber: created.recordNumber, alRegistrar: true } });
        return { ...created, app: { code: invite.code, expiresAt: invite.expiresAt, byEmail: Boolean(row.email) } };
      }
      return { ...created, app: null };
    }).finally(kickPortalSync);
  }),

  update: edit.input(z.object({ id: z.uuid(), data: patientInput })).mutation(async ({ ctx, input }) => {
    const sent = toRow(input.data);
    return ctx.db.transaction(async (tx) => {
      const [current] = await tx.select().from(patients).where(eq(patients.id, input.id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "El paciente no existe." });
      // Quien no ve los antecedentes tampoco los pisa al guardar la ficha: se conservan los que había.
      const row = seesBackground(ctx.user.role) ? sent : { ...sent, background: current.background };
      await assertUniqueDocument(tx, row, input.id);
      await tx
        .update(patients)
        .set({ ...row, updatedAt: new Date() })
        .where(eq(patients.id, input.id));
      const changed = (Object.keys(row) as (keyof typeof row)[]).filter((key) => current[key] !== row[key]);
      await audit(tx, {
        user: ctx.user,
        action: "patient.updated",
        entity: "patient",
        entityId: input.id,
        detail: { recordNumber: current.recordNumber, fields: changed },
      });
      return { ok: true };
    });
  }),
});
