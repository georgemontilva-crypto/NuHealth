import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  ADMISSION_STATUSES,
  DISCHARGE_KIND_LABELS,
  MEDICAL_NOTE_KINDS,
  admissionChargeInput,
  admissionInput,
  bedInput,
  can,
  dischargeInput,
  formatMoney,
  inpatientNoteInput,
  moveBedInput,
  type CurrencyConfig,
} from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { admissionNotes, admissions, beds, chargeItems, charges, patients, services, users } from "../db/schema";
import { audit } from "../lib/audit";
import { getSetting } from "../lib/settings";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("inpatient.view");
const note = withPermission("inpatient.note").use(requireLicense);
const admit = withPermission("inpatient.admit").use(requireLicense);
const manage = withPermission("inpatient.manage").use(requireLicense);

const doctors = alias(users, "doctors");

const bedLabel = (bed: { name: string; area: string }) => (bed.area ? `${bed.name} (${bed.area})` : bed.name);

/** Hospitalización activa, bloqueada para que dos acciones a la vez (egreso y nota, dos cambios de cama) no se pisen. */
async function activeAdmission(tx: Executor, id: string) {
  await tx.execute(sql`select 1 from admissions where id = ${id} for update`);
  const [row] = await tx
    .select({ admission: admissions, recordNumber: patients.recordNumber })
    .from(admissions)
    .innerJoin(patients, eq(patients.id, admissions.patientId))
    .where(eq(admissions.id, id))
    .limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La hospitalización no existe." });
  if (row.admission.status !== "activa") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente ya egresó: la hospitalización no admite cambios." });
  }
  return row;
}

/** Cama activa y libre, bloqueada mientras dura la transacción. */
async function freeBed(tx: Executor, bedId: string) {
  await tx.execute(sql`select 1 from beds where id = ${bedId} for update`);
  const [bed] = await tx.select().from(beds).where(eq(beds.id, bedId)).limit(1);
  if (!bed || !bed.active) throw new TRPCError({ code: "BAD_REQUEST", message: "La cama no existe o está desactivada." });
  const [taken] = await tx
    .select({ id: admissions.id })
    .from(admissions)
    .where(and(eq(admissions.bedId, bedId), eq(admissions.status, "activa")))
    .limit(1);
  if (taken) throw new TRPCError({ code: "CONFLICT", message: `La cama ${bedLabel(bed)} ya está ocupada.` });
  return bed;
}

export const inpatientRouter = router({
  /** Censo: todas las camas con el paciente que las ocupa, si lo hay. */
  beds: view.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: beds.id,
        name: beds.name,
        area: beds.area,
        active: beds.active,
        admissionId: admissions.id,
        admittedAt: admissions.admittedAt,
        reason: admissions.reason,
        patientId: patients.id,
        patientFirstName: patients.firstName,
        patientLastName: patients.lastName,
        recordNumber: patients.recordNumber,
        doctorName: doctors.fullName,
      })
      .from(beds)
      .leftJoin(admissions, and(eq(admissions.bedId, beds.id), eq(admissions.status, "activa")))
      .leftJoin(patients, eq(patients.id, admissions.patientId))
      .leftJoin(doctors, eq(doctors.id, admissions.doctorId))
      .orderBy(asc(beds.area), asc(beds.name));
    return rows.map(({ admissionId, admittedAt, reason, patientId, patientFirstName, patientLastName, recordNumber, doctorName, ...bed }) => ({
      ...bed,
      occupant:
        admissionId && admittedAt && patientId
          ? { admissionId, admittedAt, reason: reason ?? "", patientId, firstName: patientFirstName ?? "", lastName: patientLastName ?? "", recordNumber: recordNumber ?? 0, doctorName: doctorName ?? "" }
          : null,
    }));
  }),

  saveBed: manage.input(bedInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const { id, ...data } = input;
      let bedId = id;
      if (id) {
        if (!data.active) {
          const [taken] = await tx
            .select({ id: admissions.id })
            .from(admissions)
            .where(and(eq(admissions.bedId, id), eq(admissions.status, "activa")))
            .limit(1);
          if (taken) throw new TRPCError({ code: "CONFLICT", message: "La cama está ocupada: no se puede desactivar hasta el egreso o el cambio de cama." });
        }
        const updated = await tx.update(beds).set({ ...data, updatedAt: new Date() }).where(eq(beds.id, id)).returning({ id: beds.id });
        if (updated.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "La cama no existe." });
      } else {
        const [created] = await tx.insert(beds).values(data).returning({ id: beds.id });
        bedId = created?.id;
      }
      await audit(tx, { user: ctx.user, action: "inpatient.bed_saved", entity: "bed", entityId: bedId, detail: data });
      return { id: bedId };
    }),
  ),

  /** Hospitalizaciones por estado (las egresadas, las 60 más recientes), o todas las de un paciente. */
  list: view
    .input(z.union([z.object({ status: z.enum(ADMISSION_STATUSES) }), z.object({ patientId: z.uuid() })]))
    .query(({ ctx, input }) =>
      ctx.db
        .select({
          id: admissions.id,
          number: admissions.number,
          status: admissions.status,
          reason: admissions.reason,
          diagnosis: admissions.diagnosis,
          admittedAt: admissions.admittedAt,
          dischargedAt: admissions.dischargedAt,
          dischargeKind: admissions.dischargeKind,
          patientId: patients.id,
          patientFirstName: patients.firstName,
          patientLastName: patients.lastName,
          recordNumber: patients.recordNumber,
          bedName: beds.name,
          bedArea: beds.area,
          doctorName: doctors.fullName,
        })
        .from(admissions)
        .innerJoin(patients, eq(patients.id, admissions.patientId))
        .innerJoin(beds, eq(beds.id, admissions.bedId))
        .innerJoin(doctors, eq(doctors.id, admissions.doctorId))
        .where("patientId" in input ? eq(admissions.patientId, input.patientId) : eq(admissions.status, input.status))
        .orderBy("status" in input && input.status === "activa" ? asc(admissions.admittedAt) : desc(admissions.admittedAt))
        .limit(60),
    ),

  /**
   * Una hospitalización con sus notas y sus cobros. Las notas son historia clínica: solo las recibe
   * quien puede ver la historia (recepción ve la cama y el paciente, no lo clínico). Queda en la auditoría.
   */
  get: view.input(z.object({ id: z.uuid() })).query(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          admission: admissions,
          patient: {
            id: patients.id,
            firstName: patients.firstName,
            lastName: patients.lastName,
            recordNumber: patients.recordNumber,
            docType: patients.docType,
            docNumber: patients.docNumber,
            birthDate: patients.birthDate,
            sex: patients.sex,
            allergies: patients.allergies,
          },
          bed: { id: beds.id, name: beds.name, area: beds.area },
          doctorName: doctors.fullName,
        })
        .from(admissions)
        .innerJoin(patients, eq(patients.id, admissions.patientId))
        .innerJoin(beds, eq(beds.id, admissions.bedId))
        .innerJoin(doctors, eq(doctors.id, admissions.doctorId))
        .where(eq(admissions.id, input.id))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La hospitalización no existe." });

      const clinical = can(ctx.user.role, "records.view");
      const notes = clinical
        ? await tx
            .select({
              id: admissionNotes.id,
              kind: admissionNotes.kind,
              text: admissionNotes.text,
              vitals: admissionNotes.vitals,
              createdAt: admissionNotes.createdAt,
              authorName: users.fullName,
            })
            .from(admissionNotes)
            .innerJoin(users, eq(users.id, admissionNotes.authorId))
            .where(eq(admissionNotes.admissionId, input.id))
            .orderBy(desc(admissionNotes.createdAt))
        : null;
      const billed = await tx
        .select({ id: charges.id, number: charges.number, status: charges.status, currency: charges.currency, totalMinor: charges.totalMinor, paidMinor: charges.paidMinor, createdAt: charges.createdAt })
        .from(charges)
        .where(eq(charges.admissionId, input.id))
        .orderBy(desc(charges.createdAt));
      const [dischargedBy] = row.admission.dischargedBy
        ? await tx.select({ fullName: users.fullName }).from(users).where(eq(users.id, row.admission.dischargedBy)).limit(1)
        : [];

      await audit(tx, {
        user: ctx.user,
        action: "inpatient.viewed",
        entity: "admission",
        entityId: input.id,
        detail: { number: row.admission.number, recordNumber: row.patient.recordNumber },
      });
      return {
        ...row.admission,
        // Sin acceso a la historia no viajan el diagnóstico ni el resumen de egreso.
        diagnosis: clinical ? row.admission.diagnosis : null,
        dischargeSummary: clinical ? row.admission.dischargeSummary : null,
        patient: { ...row.patient, allergies: clinical ? row.patient.allergies : null },
        bed: row.bed,
        doctorName: row.doctorName,
        dischargedByName: dischargedBy?.fullName ?? null,
        notes,
        charges: billed,
      };
    }),
  ),

  /** Ingreso: ocupa una cama libre. Un paciente no puede tener dos hospitalizaciones activas. */
  admit: admit.input(admissionInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [patient] = await tx
        .select({ id: patients.id, recordNumber: patients.recordNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });
      const [doctor] = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, input.doctorId), eq(users.active, true), eq(users.attends, true)))
        .limit(1);
      if (!doctor) throw new TRPCError({ code: "BAD_REQUEST", message: "El médico tratante no existe o no atiende pacientes." });
      const bed = await freeBed(tx, input.bedId);
      const [already] = await tx
        .select({ number: admissions.number })
        .from(admissions)
        .where(and(eq(admissions.patientId, input.patientId), eq(admissions.status, "activa")))
        .limit(1);
      if (already) throw new TRPCError({ code: "CONFLICT", message: "El paciente ya está hospitalizado." });

      const [created] = await tx
        .insert(admissions)
        .values({ ...input, admittedBy: ctx.user.id })
        .returning({ id: admissions.id, number: admissions.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo registrar el ingreso." });
      await audit(tx, {
        user: ctx.user,
        action: "inpatient.admitted",
        entity: "admission",
        entityId: created.id,
        detail: { number: created.number, recordNumber: patient.recordNumber, bed: bedLabel(bed) },
      });
      return created;
    }),
  ),

  /** Evolución, indicaciones o nota de enfermería. Las dos primeras son del médico. */
  addNote: note.input(inpatientNoteInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      if (MEDICAL_NOTE_KINDS.includes(input.kind) && !can(ctx.user.role, "inpatient.admit")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Las evoluciones y las indicaciones las escribe el médico." });
      }
      const { admission, recordNumber } = await activeAdmission(tx, input.admissionId);
      const hasVitals = input.vitals && Object.values(input.vitals).some((v) => v !== null);
      const [created] = await tx
        .insert(admissionNotes)
        .values({ admissionId: admission.id, authorId: ctx.user.id, kind: input.kind, text: input.text, vitals: hasVitals ? input.vitals : null })
        .returning({ id: admissionNotes.id });
      await audit(tx, {
        user: ctx.user,
        action: "inpatient.note",
        entity: "admission",
        entityId: admission.id,
        detail: { number: admission.number, recordNumber, kind: input.kind },
      });
      return { id: created!.id };
    }),
  ),

  /** Cambio de cama. Queda como una nota en la hospitalización. */
  move: admit.input(moveBedInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const { admission, recordNumber } = await activeAdmission(tx, input.admissionId);
      if (admission.bedId === input.bedId) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente ya está en esa cama." });
      const [from] = await tx.select().from(beds).where(eq(beds.id, admission.bedId)).limit(1);
      const to = await freeBed(tx, input.bedId);
      await tx.update(admissions).set({ bedId: to.id }).where(eq(admissions.id, admission.id));
      const text = `De ${from ? bedLabel(from) : "otra cama"} a ${bedLabel(to)}.`;
      await tx.insert(admissionNotes).values({ admissionId: admission.id, authorId: ctx.user.id, kind: "movimiento", text });
      await audit(tx, {
        user: ctx.user,
        action: "inpatient.moved",
        entity: "admission",
        entityId: admission.id,
        detail: { number: admission.number, recordNumber, from: from ? bedLabel(from) : null, to: bedLabel(to) },
      });
      return { ok: true };
    }),
  ),

  /** Egreso: libera la cama y deja la hospitalización fija. */
  discharge: admit.input(dischargeInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const { admission, recordNumber } = await activeAdmission(tx, input.admissionId);
      await tx
        .update(admissions)
        .set({ status: "egresada", dischargeKind: input.kind, dischargeSummary: input.summary, dischargedBy: ctx.user.id, dischargedAt: new Date() })
        .where(eq(admissions.id, admission.id));
      await audit(tx, {
        user: ctx.user,
        action: "inpatient.discharged",
        entity: "admission",
        entityId: admission.id,
        detail: { number: admission.number, recordNumber, kind: DISCHARGE_KIND_LABELS[input.kind] },
      });
      return { ok: true };
    }),
  ),

  /** Servicios con precio que se pueden cargar a una hospitalización, o null si la caja no está configurada. */
  chargeOptions: admit.query(async ({ ctx }) => {
    const config = await getSetting<CurrencyConfig>(ctx.db, "currencies");
    if (!config) return null;
    const list = await ctx.db
      .select({ id: services.id, name: services.name, priceMinor: services.priceMinor })
      .from(services)
      .where(eq(services.active, true))
      .orderBy(asc(services.name));
    return { currency: config.base, services: list };
  }),

  /**
   * Deja un cobro pendiente en Caja con servicios de la hospitalización (estancia, procedimientos).
   * Lo crea quien atiende al paciente y lo cobra quien atiende la caja. Se puede hacer también después del egreso.
   */
  charge: admit.input(admissionChargeInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await getSetting<CurrencyConfig>(tx, "currencies");
      if (!config) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "La caja no está configurada: no se puede dejar el cobro." });
      const [row] = await tx
        .select({ id: admissions.id, number: admissions.number, patientId: admissions.patientId, recordNumber: patients.recordNumber })
        .from(admissions)
        .innerJoin(patients, eq(patients.id, admissions.patientId))
        .where(eq(admissions.id, input.admissionId))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La hospitalización no existe." });

      const catalog = await tx.select().from(services).where(inArray(services.id, input.items.map((i) => i.serviceId)));
      const lines = input.items.map((item, position) => {
        const service = catalog.find((s) => s.id === item.serviceId);
        if (!service || !service.active) throw new TRPCError({ code: "BAD_REQUEST", message: "Uno de los servicios no existe o está desactivado." });
        return { serviceId: service.id, description: service.name, quantity: item.quantity, unitPriceMinor: service.priceMinor, totalMinor: service.priceMinor * item.quantity, position };
      });
      const totalMinor = lines.reduce((sum, line) => sum + line.totalMinor, 0);
      if (totalMinor <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "El total del cobro debe ser mayor que cero." });

      const [created] = await tx
        .insert(charges)
        .values({
          patientId: row.patientId,
          currency: config.base,
          totalMinor,
          notes: `Hospitalización N.º ${String(row.number).padStart(6, "0")}`,
          createdBy: ctx.user.id,
          admissionId: row.id,
        })
        .returning({ id: charges.id, number: charges.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear el cobro." });
      await tx.insert(chargeItems).values(lines.map((line) => ({ ...line, chargeId: created.id })));
      await audit(tx, {
        user: ctx.user,
        action: "billing.charge_created",
        entity: "charge",
        entityId: created.id,
        detail: { number: created.number, recordNumber: row.recordNumber, total: formatMoney(totalMinor, config.base), origin: "hospitalización" },
      });
      return created;
    }),
  ),

  /** Cuántos pacientes están hospitalizados. */
  count: view.query(async ({ ctx }) => {
    const [row] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(admissions).where(eq(admissions.status, "activa"));
    return row?.n ?? 0;
  }),
});
