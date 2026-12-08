import { TRPCError } from "@trpc/server";
import { and, asc, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  APPOINTMENT_STATUSES,
  APPOINTMENT_STATUS_LABELS,
  BUSY_APPOINTMENT_STATUSES,
  appointmentInput,
  type AppointmentInput,
} from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { appointments, patients, users } from "../db/schema";
import { audit } from "../lib/audit";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("agenda.view");
const edit = withPermission("agenda.edit").use(requireLicense);

const MAX_RANGE_DAYS = 62;

const hhmm = (d: Date) => d.toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit", hour12: false });

/** Confirma que el paciente existe y que el profesional atiende pacientes. */
async function assertParticipants(tx: Executor, input: Pick<AppointmentInput, "patientId" | "doctorId">) {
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
  if (!doctor) throw new TRPCError({ code: "BAD_REQUEST", message: "Ese usuario no está marcado como profesional que atiende pacientes." });
  return patient;
}

/**
 * Impide que un profesional tenga dos citas a la misma hora.
 * Un bloqueo por profesional ordena las reservas simultáneas.
 */
export async function assertSlotFree(tx: Executor, doctorId: string, startsAt: Date, durationMinutes: number, exceptId?: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agenda:${doctorId}`}))`);
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000);
  const [clash] = await tx
    .select({ startsAt: appointments.startsAt })
    .from(appointments)
    .where(
      and(
        eq(appointments.doctorId, doctorId),
        inArray(appointments.status, [...BUSY_APPOINTMENT_STATUSES]),
        lt(appointments.startsAt, endsAt),
        sql`${appointments.startsAt} + make_interval(mins => ${appointments.durationMinutes}) > ${startsAt.toISOString()}::timestamptz`,
        exceptId ? ne(appointments.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  if (clash) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `El profesional ya tiene una cita a las ${hhmm(clash.startsAt)} que se cruza con ese horario.`,
    });
  }
}

export const agendaRouter = router({
  /** Profesionales a los que se les pueden asignar citas. */
  doctors: view.query(({ ctx }) =>
    ctx.db
      .select({ id: users.id, fullName: users.fullName, specialty: users.specialty })
      .from(users)
      .where(and(eq(users.active, true), eq(users.attends, true)))
      .orderBy(asc(users.fullName)),
  ),

  list: view
    .input(z.object({ from: z.date(), to: z.date(), doctorId: z.uuid().optional(), patientId: z.uuid().optional() }))
    .query(async ({ ctx, input }) => {
      if (input.to.getTime() - input.from.getTime() > MAX_RANGE_DAYS * 86_400_000) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "El rango de fechas es demasiado amplio." });
      }
      return ctx.db
        .select({
          id: appointments.id,
          startsAt: appointments.startsAt,
          durationMinutes: appointments.durationMinutes,
          status: appointments.status,
          reason: appointments.reason,
          notes: appointments.notes,
          modality: appointments.modality,
          coverage: appointments.coverage,
          origin: appointments.origin,
          patientId: appointments.patientId,
          patientFirstName: patients.firstName,
          patientLastName: patients.lastName,
          patientRecordNumber: patients.recordNumber,
          patientDocType: patients.docType,
          patientDocNumber: patients.docNumber,
          patientPhone: patients.phone,
          doctorId: appointments.doctorId,
          doctorName: users.fullName,
        })
        .from(appointments)
        .innerJoin(patients, eq(patients.id, appointments.patientId))
        .innerJoin(users, eq(users.id, appointments.doctorId))
        .where(
          and(
            gte(appointments.startsAt, input.from),
            lt(appointments.startsAt, input.to),
            input.doctorId ? eq(appointments.doctorId, input.doctorId) : undefined,
            input.patientId ? eq(appointments.patientId, input.patientId) : undefined,
          ),
        )
        .orderBy(asc(appointments.startsAt));
    }),

  create: edit.input(appointmentInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const patient = await assertParticipants(tx, input);
      await assertSlotFree(tx, input.doctorId, input.startsAt, input.durationMinutes);
      const [created] = await tx
        .insert(appointments)
        .values({
          patientId: input.patientId,
          doctorId: input.doctorId,
          startsAt: input.startsAt,
          durationMinutes: input.durationMinutes,
          modality: input.modality,
          reason: input.reason || null,
          notes: input.notes || null,
          createdBy: ctx.user.id,
        })
        .returning({ id: appointments.id });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear la cita." });
      await audit(tx, {
        user: ctx.user,
        action: "appointment.created",
        entity: "appointment",
        entityId: created.id,
        detail: { recordNumber: patient.recordNumber, startsAt: input.startsAt.toISOString() },
      });
      return created;
    }),
  ),

  update: edit.input(z.object({ id: z.uuid(), data: appointmentInput })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [current] = await tx.select().from(appointments).where(eq(appointments.id, input.id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "La cita no existe." });
      if (current.status === "atendida" || current.status === "cancelada") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `Una cita ${APPOINTMENT_STATUS_LABELS[current.status].toLowerCase()} ya no se puede modificar.`,
        });
      }
      const patient = await assertParticipants(tx, input.data);
      await assertSlotFree(tx, input.data.doctorId, input.data.startsAt, input.data.durationMinutes, input.id);
      await tx
        .update(appointments)
        .set({
          patientId: input.data.patientId,
          doctorId: input.data.doctorId,
          startsAt: input.data.startsAt,
          durationMinutes: input.data.durationMinutes,
          modality: input.data.modality,
          reason: input.data.reason || null,
          notes: input.data.notes || null,
          // Al reprogramar una cita marcada como inasistencia vuelve a quedar programada.
          status: current.status === "no_asistio" ? "programada" : current.status,
          updatedAt: new Date(),
        })
        .where(eq(appointments.id, input.id));
      await audit(tx, {
        user: ctx.user,
        action: "appointment.updated",
        entity: "appointment",
        entityId: input.id,
        detail: { recordNumber: patient.recordNumber, startsAt: input.data.startsAt.toISOString() },
      });
      return { ok: true };
    }),
  ),

  setStatus: edit.input(z.object({ id: z.uuid(), status: z.enum(APPOINTMENT_STATUSES) })).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [current] = await tx.select().from(appointments).where(eq(appointments.id, input.id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "La cita no existe." });
      if (current.status === input.status) return { ok: true };
      // Reactivar una cita cancelada o con inasistencia vuelve a ocupar el horario.
      const wasBusy = BUSY_APPOINTMENT_STATUSES.includes(current.status);
      const willBeBusy = BUSY_APPOINTMENT_STATUSES.includes(input.status);
      if (!wasBusy && willBeBusy) {
        await assertSlotFree(tx, current.doctorId, current.startsAt, current.durationMinutes, current.id);
      }
      await tx.update(appointments).set({ status: input.status, updatedAt: new Date() }).where(eq(appointments.id, input.id));
      await audit(tx, {
        user: ctx.user,
        action: "appointment.status",
        entity: "appointment",
        entityId: input.id,
        detail: { from: current.status, to: input.status },
      });
      return { ok: true };
    }),
  ),
});
