import { TRPCError } from "@trpc/server";
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { can, labOrderInput, labResultsInput, labTestInput, voidLabOrderInput } from "@nuhealth/shared";
import type { Tx } from "../db/client";
import { consultations, labOrderItems, labOrders, labTests, patients, users } from "../db/schema";
import { audit } from "../lib/audit";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("lab.view");
const request = withPermission("lab.request").use(requireLicense);
const result = withPermission("lab.result").use(requireLicense);
const manage = withPermission("lab.manage").use(requireLicense);

const requester = alias(users, "requester");
const resulter = alias(users, "resulter");

/** Guarda los resultados escritos en una orden todavía pendiente. */
async function writeResults(tx: Tx, input: z.infer<typeof labResultsInput>) {
  const [order] = await tx.select().from(labOrders).where(eq(labOrders.id, input.id)).limit(1);
  if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "La orden no existe." });
  if (order.status !== "solicitada") {
    throw new TRPCError({ code: "BAD_REQUEST", message: order.status === "lista" ? "La orden ya está validada y no se puede cambiar." : "La orden está anulada." });
  }
  const items = await tx.select({ id: labOrderItems.id }).from(labOrderItems).where(eq(labOrderItems.orderId, input.id));
  const known = new Set(items.map((i) => i.id));
  for (const r of input.results) {
    if (!known.has(r.itemId)) throw new TRPCError({ code: "BAD_REQUEST", message: "Hay un resultado que no pertenece a esta orden." });
    await tx.update(labOrderItems).set({ result: r.result, flag: r.result ? r.flag : null }).where(eq(labOrderItems.id, r.itemId));
  }
  await tx.update(labOrders).set({ labNotes: input.labNotes }).where(eq(labOrders.id, input.id));
  return order;
}

export const labRouter = router({
  tests: view.query(({ ctx }) => ctx.db.select().from(labTests).orderBy(desc(labTests.active), asc(labTests.name))),

  saveTest: manage.input(labTestInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const { id, ...data } = input;
      let testId = id;
      if (id) {
        const updated = await tx.update(labTests).set({ ...data, updatedAt: new Date() }).where(eq(labTests.id, id)).returning({ id: labTests.id });
        if (updated.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "El examen no existe." });
      } else {
        const [created] = await tx.insert(labTests).values(data).returning({ id: labTests.id });
        testId = created?.id;
      }
      await audit(tx, { user: ctx.user, action: "lab.test_saved", entity: "lab_test", entityId: testId, detail: data });
      return { id: testId };
    }),
  ),

  /** Órdenes por estado (para el laboratorio), o las de un paciente o una consulta. */
  orders: view
    .input(z.union([z.object({ status: z.enum(["solicitada", "lista"]) }), z.object({ patientId: z.uuid() }), z.object({ consultationId: z.uuid() })]))
    .query(async ({ ctx, input }) => {
      const where = "status" in input ? eq(labOrders.status, input.status) : "patientId" in input ? eq(labOrders.patientId, input.patientId) : eq(labOrders.consultationId, input.consultationId);
      const rows = await ctx.db
        .select({
          id: labOrders.id,
          number: labOrders.number,
          status: labOrders.status,
          createdAt: labOrders.createdAt,
          resultedAt: labOrders.resultedAt,
          patientId: labOrders.patientId,
          patientFirstName: patients.firstName,
          patientLastName: patients.lastName,
          requestedBy: requester.fullName,
        })
        .from(labOrders)
        .innerJoin(patients, eq(patients.id, labOrders.patientId))
        .leftJoin(requester, eq(requester.id, labOrders.requestedBy))
        .where(where)
        // Lo pendiente, de lo más antiguo a lo más nuevo (lo que lleva más tiempo esperando va primero).
        .orderBy("status" in input && input.status === "solicitada" ? asc(labOrders.createdAt) : desc(labOrders.createdAt))
        .limit(200);
      if (rows.length === 0) return [];
      const names = await ctx.db
        .select({ orderId: labOrderItems.orderId, name: labOrderItems.name })
        .from(labOrderItems)
        .where(inArray(labOrderItems.orderId, rows.map((r) => r.id)))
        .orderBy(asc(labOrderItems.position));
      return rows.map((r) => ({ ...r, tests: names.filter((n) => n.orderId === r.id).map((n) => n.name) }));
    }),

  get: view.input(z.object({ id: z.uuid() })).query(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          order: labOrders,
          patient: {
            id: patients.id,
            firstName: patients.firstName,
            lastName: patients.lastName,
            docType: patients.docType,
            docNumber: patients.docNumber,
            recordNumber: patients.recordNumber,
            birthDate: patients.birthDate,
            sex: patients.sex,
          },
          requestedByName: requester.fullName,
          resulter: { fullName: resulter.fullName, specialty: resulter.specialty, professionalId: resulter.professionalId },
        })
        .from(labOrders)
        .innerJoin(patients, eq(patients.id, labOrders.patientId))
        .leftJoin(requester, eq(requester.id, labOrders.requestedBy))
        .leftJoin(resulter, eq(resulter.id, labOrders.resultedBy))
        .where(eq(labOrders.id, input.id))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La orden no existe." });
      const items = await tx.select().from(labOrderItems).where(eq(labOrderItems.orderId, input.id)).orderBy(asc(labOrderItems.position));

      // Los resultados son dato clínico: los ve quien tiene acceso a la historia o trabaja en el laboratorio.
      const seesResults = can(ctx.user.role, "records.view") || can(ctx.user.role, "lab.result");
      if (seesResults && row.order.status === "lista" && row.order.resultedBy !== ctx.user.id) {
        await audit(tx, { user: ctx.user, action: "lab.viewed", entity: "lab_order", entityId: input.id, detail: { number: row.order.number, recordNumber: row.patient.recordNumber } });
      }
      return {
        ...row.order,
        labNotes: seesResults ? row.order.labNotes : "",
        patient: row.patient,
        requestedByName: row.requestedByName,
        resulter: row.resulter?.fullName ? row.resulter : null,
        resultsHidden: !seesResults,
        items: seesResults ? items : items.map((i) => ({ ...i, result: "", flag: null })),
      };
    }),
  ),

  request: request.input(labOrderInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [patient] = await tx
        .select({ id: patients.id, recordNumber: patients.recordNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });
      if (input.consultationId) {
        const [c] = await tx.select({ patientId: consultations.patientId }).from(consultations).where(eq(consultations.id, input.consultationId)).limit(1);
        if (!c || c.patientId !== input.patientId) throw new TRPCError({ code: "BAD_REQUEST", message: "La consulta no corresponde a ese paciente." });
      }
      const ids = input.items.flatMap((i) => (i.testId ? [i.testId] : []));
      const catalog = ids.length ? await tx.select().from(labTests).where(inArray(labTests.id, ids)) : [];
      const [created] = await tx
        .insert(labOrders)
        .values({ patientId: input.patientId, consultationId: input.consultationId ?? null, notes: input.notes, requestedBy: ctx.user.id })
        .returning({ id: labOrders.id, number: labOrders.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear la orden." });
      await tx.insert(labOrderItems).values(
        input.items.map((item, position) => {
          const test = catalog.find((t) => t.id === item.testId);
          // Se copia la unidad y la referencia: si el catálogo cambia después, el informe no.
          return { orderId: created.id, testId: test?.id ?? null, name: test?.name ?? item.name, unit: test?.unit ?? "", reference: test?.reference ?? "", position };
        }),
      );
      await audit(tx, {
        user: ctx.user,
        action: "lab.requested",
        entity: "lab_order",
        entityId: created.id,
        detail: { number: created.number, recordNumber: patient.recordNumber, tests: input.items.length },
      });
      return created;
    }),
  ),

  saveResults: result.input(labResultsInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      await writeResults(tx, input);
      return { ok: true };
    }),
  ),

  /** Guarda, exige que cada examen tenga resultado y deja la orden fija con el nombre de quien valida. */
  validate: result.input(labResultsInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const order = await writeResults(tx, input);
      const [missing] = await tx
        .select({ n: count() })
        .from(labOrderItems)
        .where(and(eq(labOrderItems.orderId, input.id), eq(labOrderItems.result, "")));
      if ((missing?.n ?? 0) > 0) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Faltan ${missing!.n === 1 ? "1 resultado" : `${missing!.n} resultados`} por cargar antes de validar.` });
      }
      await tx.update(labOrders).set({ status: "lista", resultedBy: ctx.user.id, resultedAt: new Date() }).where(eq(labOrders.id, input.id));
      const [patient] = await tx.select({ recordNumber: patients.recordNumber }).from(patients).where(eq(patients.id, order.patientId)).limit(1);
      await audit(tx, { user: ctx.user, action: "lab.validated", entity: "lab_order", entityId: input.id, detail: { number: order.number, recordNumber: patient?.recordNumber ?? null } });
      return { ok: true };
    }),
  ),

  /** Anula una orden pendiente. Una validada ya no se anula: si hubo un error se emite otra. */
  void: request.input(voidLabOrderInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [order] = await tx.select().from(labOrders).where(eq(labOrders.id, input.id)).limit(1);
      if (!order) throw new TRPCError({ code: "NOT_FOUND", message: "La orden no existe." });
      if (order.status !== "solicitada") {
        throw new TRPCError({ code: "BAD_REQUEST", message: order.status === "lista" ? "La orden ya está validada: no se puede anular." : "La orden ya estaba anulada." });
      }
      await tx.update(labOrders).set({ status: "anulada", voidedBy: ctx.user.id, voidedAt: new Date(), voidReason: input.reason }).where(eq(labOrders.id, input.id));
      await audit(tx, { user: ctx.user, action: "lab.voided", entity: "lab_order", entityId: input.id, detail: { number: order.number, reason: input.reason } });
      return { ok: true };
    }),
  ),

  /** Cuántas órdenes esperan resultado. */
  pending: view.query(async ({ ctx }) => {
    const [row] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(labOrders).where(eq(labOrders.status, "solicitada"));
    return row?.n ?? 0;
  }),
});
