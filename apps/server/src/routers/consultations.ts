import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { BUSY_APPOINTMENT_STATUSES, EMPTY_VITALS, addendumInput, allergyWarnings, consultationInput } from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { appointments, consultationAddenda, consultations, patients, users } from "../db/schema";
import { audit } from "../lib/audit";
import type { SessionUser } from "../lib/sessions";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("records.view");
const edit = withPermission("records.edit").use(requireLicense);

/** Trae un borrador y confirma que quien lo pide es su autor. */
async function ownDraft(tx: Executor, id: string, user: SessionUser) {
  const [current] = await tx.select().from(consultations).where(eq(consultations.id, id)).limit(1);
  if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "La consulta no existe." });
  if (current.status !== "borrador") {
    throw new TRPCError({ code: "BAD_REQUEST", message: "La consulta ya está firmada. Para agregar algo usa una nota adicional." });
  }
  if (current.doctorId !== user.id) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Solo quien inició la consulta puede modificarla." });
  }
  return current;
}

export const consultationsRouter = router({
  /** Historial de un paciente, de la consulta más reciente a la más antigua. */
  list: view.input(z.object({ patientId: z.uuid() })).query(({ ctx, input }) =>
    ctx.db
      .select({
        id: consultations.id,
        status: consultations.status,
        startedAt: consultations.startedAt,
        signedAt: consultations.signedAt,
        reason: consultations.reason,
        diagnoses: consultations.diagnoses,
        doctorId: consultations.doctorId,
        doctorName: users.fullName,
      })
      .from(consultations)
      .innerJoin(users, eq(users.id, consultations.doctorId))
      .where(eq(consultations.patientId, input.patientId))
      .orderBy(desc(consultations.startedAt)),
  ),

  get: view.input(z.object({ id: z.uuid() })).query(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          consultation: consultations,
          patient: {
            id: patients.id,
            recordNumber: patients.recordNumber,
            firstName: patients.firstName,
            lastName: patients.lastName,
            docType: patients.docType,
            docNumber: patients.docNumber,
            birthDate: patients.birthDate,
            sex: patients.sex,
            allergies: patients.allergies,
            background: patients.background,
          },
          doctor: { id: users.id, fullName: users.fullName, specialty: users.specialty, professionalId: users.professionalId },
        })
        .from(consultations)
        .innerJoin(patients, eq(patients.id, consultations.patientId))
        .innerJoin(users, eq(users.id, consultations.doctorId))
        .where(eq(consultations.id, input.id))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La consulta no existe." });

      const addenda = await tx
        .select({ id: consultationAddenda.id, text: consultationAddenda.text, createdAt: consultationAddenda.createdAt, author: users.fullName })
        .from(consultationAddenda)
        .innerJoin(users, eq(users.id, consultationAddenda.authorId))
        .where(eq(consultationAddenda.consultationId, input.id))
        .orderBy(asc(consultationAddenda.createdAt));

      // Abrir una consulta deja rastro, salvo cuando su autor trabaja en su propio borrador.
      const ownDraftOpen = row.consultation.status === "borrador" && row.consultation.doctorId === ctx.user.id;
      if (!ownDraftOpen) {
        await audit(tx, {
          user: ctx.user,
          action: "consultation.viewed",
          entity: "consultation",
          entityId: input.id,
          detail: { recordNumber: row.patient.recordNumber },
        });
      }
      return { ...row.consultation, patient: row.patient, doctor: row.doctor, addenda };
    }),
  ),

  /**
   * Inicia una consulta. Si quien la pide ya tiene un borrador abierto con ese paciente, devuelve ese
   * en lugar de crear otro.
   */
  create: edit.input(z.object({ patientId: z.uuid(), appointmentId: z.uuid().optional() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [me] = await tx.select({ attends: users.attends }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
      if (!me?.attends) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "Tu usuario no está marcado como profesional que atiende pacientes. Un administrador puede marcarlo en Usuarios.",
        });
      }
      const [patient] = await tx
        .select({ id: patients.id, recordNumber: patients.recordNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });

      const [open] = await tx
        .select({ id: consultations.id })
        .from(consultations)
        .where(and(eq(consultations.patientId, input.patientId), eq(consultations.doctorId, ctx.user.id), eq(consultations.status, "borrador")))
        .limit(1);
      if (open) return { id: open.id, resumed: true };

      let reason = "";
      if (input.appointmentId) {
        const [appointment] = await tx.select().from(appointments).where(eq(appointments.id, input.appointmentId)).limit(1);
        if (!appointment || appointment.patientId !== input.patientId) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "La cita no corresponde a ese paciente." });
        }
        reason = appointment.reason ?? "";
      }

      const [created] = await tx
        .insert(consultations)
        .values({
          patientId: input.patientId,
          doctorId: ctx.user.id,
          appointmentId: input.appointmentId ?? null,
          reason,
          vitals: EMPTY_VITALS,
          diagnoses: [],
          prescription: [],
        })
        .returning({ id: consultations.id });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo iniciar la consulta." });
      await audit(tx, {
        user: ctx.user,
        action: "consultation.created",
        entity: "consultation",
        entityId: created.id,
        detail: { recordNumber: patient.recordNumber },
      });
      return { id: created.id, resumed: false };
    }),
  ),

  /** Guarda el borrador. No se audita cada guardado: sí el inicio, la firma y el descarte. */
  save: edit.input(z.object({ id: z.uuid(), data: consultationInput })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      await ownDraft(tx, input.id, ctx.user);
      await tx
        .update(consultations)
        .set({ ...input.data, updatedAt: new Date() })
        .where(eq(consultations.id, input.id));
      return { ok: true };
    }),
  ),

  /** Guarda y firma. Desde aquí la consulta ya no se puede cambiar. */
  sign: edit.input(z.object({ id: z.uuid(), data: consultationInput, acknowledgeAllergies: z.boolean().default(false) })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const current = await ownDraft(tx, input.id, ctx.user);
      if (!input.data.reason) throw new TRPCError({ code: "BAD_REQUEST", message: "Escribe el motivo de consulta antes de firmar." });
      if (input.data.diagnoses.length === 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Agrega al menos un diagnóstico antes de firmar." });
      }
      // Alergias: si algo del récipe choca con lo registrado, hay que confirmarlo expresamente.
      const [patient] = await tx
        .select({ recordNumber: patients.recordNumber, allergies: patients.allergies })
        .from(patients)
        .where(eq(patients.id, current.patientId))
        .limit(1);
      const warnings = allergyWarnings(patient?.allergies, input.data.prescription.map((item) => item.drug));
      if (warnings.length > 0 && !input.acknowledgeAllergies) {
        throw new TRPCError({ code: "CONFLICT", message: `Alerta de alergia. ${warnings.map((w) => w.message).join(" ")}` });
      }
      const now = new Date();
      await tx
        .update(consultations)
        .set({ ...input.data, status: "firmada", signedAt: now, updatedAt: now })
        .where(eq(consultations.id, input.id));

      // La cita de la que salió la consulta queda como atendida.
      if (current.appointmentId) {
        await tx
          .update(appointments)
          .set({ status: "atendida", updatedAt: now })
          .where(and(eq(appointments.id, current.appointmentId), inArray(appointments.status, [...BUSY_APPOINTMENT_STATUSES])));
      }
      if (warnings.length > 0) {
        await audit(tx, {
          user: ctx.user,
          action: "consultation.allergy_override",
          entity: "consultation",
          entityId: input.id,
          detail: { recordNumber: patient?.recordNumber ?? null, allergies: patient?.allergies ?? null, drugs: warnings.map((w) => w.drug) },
        });
      }
      await audit(tx, {
        user: ctx.user,
        action: "consultation.signed",
        entity: "consultation",
        entityId: input.id,
        detail: { recordNumber: patient?.recordNumber ?? null, diagnoses: input.data.diagnoses.length, prescription: input.data.prescription.length },
      });
      return { ok: true };
    }),
  ),

  /** Descarta un borrador propio. */
  discard: edit.input(z.object({ id: z.uuid() })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const current = await ownDraft(tx, input.id, ctx.user);
      await tx.delete(consultations).where(eq(consultations.id, input.id));
      const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, current.patientId)).limit(1);
      await audit(tx, {
        user: ctx.user,
        action: "consultation.discarded",
        entity: "consultation",
        entityId: input.id,
        detail: { recordNumber: patient?.recordNumber ?? null },
      });
      return { ok: true };
    }),
  ),

  /** Nota adicional sobre una consulta firmada: la forma de corregir o ampliar sin tocar lo firmado. */
  addAddendum: edit.input(addendumInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [current] = await tx
        .select({ status: consultations.status, patientId: consultations.patientId })
        .from(consultations)
        .where(eq(consultations.id, input.id))
        .limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "La consulta no existe." });
      if (current.status !== "firmada") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "La consulta todavía es un borrador: se puede editar directamente." });
      }
      await tx.insert(consultationAddenda).values({ consultationId: input.id, authorId: ctx.user.id, text: input.text });
      const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, current.patientId)).limit(1);
      await audit(tx, {
        user: ctx.user,
        action: "consultation.addendum",
        entity: "consultation",
        entityId: input.id,
        detail: { recordNumber: patient?.recordNumber ?? null },
      });
      return { ok: true };
    }),
  ),
});
