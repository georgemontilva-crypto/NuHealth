import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { EXPIRY_WARNING_DAYS, allergyWarnings, dispenseInput, formatMoney, productInput, stockAdjustInput, stockEntryInput, type CurrencyConfig } from "@nuhealth/shared";
import { chargeItems, charges, consultations, dispensationItems, dispensations, patients, productLots, products, stockMovements, users } from "../db/schema";
import { audit } from "../lib/audit";
import { getSetting } from "../lib/settings";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("pharmacy.view");
const dispense = withPermission("pharmacy.dispense").use(requireLicense);
const manage = withPermission("pharmacy.manage").use(requireLicense);

/** Un lote vencido no cuenta como existencia disponible. */
/** Fecha de hoy en la hora de la clínica. La base trabaja en hora universal: de noche su "hoy" ya es mañana. */
function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
const today = () => sql`${localToday()}::date`;
const usable = () => sql`(${productLots.expiresOn} is null or ${productLots.expiresOn} >= ${today()})`;

export const pharmacyRouter = router({
  /** Moneda en la que están los precios (la principal de la caja), o null si la caja no está configurada. */
  info: view.query(async ({ ctx }) => ({ currency: (await getSetting<CurrencyConfig>(ctx.db, "currencies"))?.base ?? null })),

  /** Productos con su existencia disponible, lo vencido que aún ocupa estante y el próximo vencimiento. */
  products: view.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: products.id,
        name: products.name,
        presentation: products.presentation,
        priceMinor: products.priceMinor,
        minStock: products.minStock,
        active: products.active,
        stock: sql<number>`coalesce(sum(${productLots.quantity}) filter (where ${usable()}), 0)::int`,
        expired: sql<number>`coalesce(sum(${productLots.quantity}) filter (where not ${usable()}), 0)::int`,
        nextExpiry: sql<string | null>`min(${productLots.expiresOn}) filter (where ${productLots.quantity} > 0 and ${usable()})`,
        expiringSoon: sql<boolean>`coalesce(bool_or(${productLots.quantity} > 0 and ${usable()} and ${productLots.expiresOn} <= ${today()} + ${EXPIRY_WARNING_DAYS}::int), false)`,
      })
      .from(products)
      .leftJoin(productLots, eq(productLots.productId, products.id))
      .groupBy(products.id)
      .orderBy(desc(products.active), asc(products.name));
    return rows.map((r) => ({ ...r, low: r.active && r.stock <= r.minStock }));
  }),

  /** Lotes con existencia y últimos movimientos de un producto. */
  product: view.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const lots = await ctx.db
      .select({
        id: productLots.id,
        lot: productLots.lot,
        expiresOn: productLots.expiresOn,
        quantity: productLots.quantity,
        expired: sql<boolean>`not ${usable()}`,
      })
      .from(productLots)
      .where(and(eq(productLots.productId, input.id), gt(productLots.quantity, 0)))
      .orderBy(sql`${productLots.expiresOn} asc nulls last`, asc(productLots.createdAt));
    const movements = await ctx.db
      .select({
        id: stockMovements.id,
        kind: stockMovements.kind,
        quantity: stockMovements.quantity,
        note: stockMovements.note,
        createdAt: stockMovements.createdAt,
        by: users.fullName,
        lot: productLots.lot,
      })
      .from(stockMovements)
      .innerJoin(productLots, eq(productLots.id, stockMovements.lotId))
      .leftJoin(users, eq(users.id, stockMovements.createdBy))
      .where(eq(stockMovements.productId, input.id))
      .orderBy(desc(stockMovements.createdAt))
      .limit(30);
    return { lots, movements };
  }),

  saveProduct: manage.input(productInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const { id, ...data } = input;
      let productId = id;
      if (id) {
        const updated = await tx.update(products).set({ ...data, updatedAt: new Date() }).where(eq(products.id, id)).returning({ id: products.id });
        if (updated.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "El producto no existe." });
      } else {
        const [created] = await tx.insert(products).values(data).returning({ id: products.id });
        productId = created?.id;
      }
      await audit(tx, { user: ctx.user, action: "pharmacy.product_saved", entity: "product", entityId: productId, detail: data });
      return { id: productId };
    }),
  ),

  /** Entrada de mercancía. Si ya hay un lote con el mismo código y vencimiento, se suma a ese. */
  receive: manage.input(stockEntryInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [product] = await tx.select({ id: products.id, name: products.name }).from(products).where(eq(products.id, input.productId)).limit(1);
      if (!product) throw new TRPCError({ code: "NOT_FOUND", message: "El producto no existe." });
      const [existing] = await tx
        .select({ id: productLots.id })
        .from(productLots)
        .where(
          and(
            eq(productLots.productId, input.productId),
            eq(productLots.lot, input.lot),
            input.expiresOn ? eq(productLots.expiresOn, input.expiresOn) : sql`${productLots.expiresOn} is null`,
          ),
        )
        .limit(1);
      let lotId = existing?.id;
      if (lotId) {
        await tx.update(productLots).set({ quantity: sql`${productLots.quantity} + ${input.quantity}` }).where(eq(productLots.id, lotId));
      } else {
        const [created] = await tx.insert(productLots).values({ productId: input.productId, lot: input.lot, expiresOn: input.expiresOn, quantity: input.quantity }).returning({ id: productLots.id });
        lotId = created!.id;
      }
      await tx.insert(stockMovements).values({ productId: input.productId, lotId, kind: "entrada", quantity: input.quantity, note: input.note, createdBy: ctx.user.id });
      await audit(tx, { user: ctx.user, action: "pharmacy.received", entity: "product", entityId: input.productId, detail: { product: product.name, quantity: input.quantity, lot: input.lot, expiresOn: input.expiresOn } });
      return { ok: true };
    }),
  ),

  /** Corrige la existencia de un lote a lo realmente contado (pérdida, rotura, vencido retirado, error de conteo). */
  adjust: manage.input(stockAdjustInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from product_lots where id = ${input.lotId} for update`);
      const [lot] = await tx.select().from(productLots).where(eq(productLots.id, input.lotId)).limit(1);
      if (!lot) throw new TRPCError({ code: "NOT_FOUND", message: "El lote no existe." });
      const delta = input.quantity - lot.quantity;
      if (delta === 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Esa ya es la existencia registrada del lote." });
      await tx.update(productLots).set({ quantity: input.quantity }).where(eq(productLots.id, lot.id));
      await tx.insert(stockMovements).values({ productId: lot.productId, lotId: lot.id, kind: "ajuste", quantity: delta, note: input.reason, createdBy: ctx.user.id });
      await audit(tx, { user: ctx.user, action: "pharmacy.adjusted", entity: "product", entityId: lot.productId, detail: { lot: lot.lot, from: lot.quantity, to: input.quantity, reason: input.reason } });
      return { ok: true };
    }),
  ),

  /**
   * Despacho. Descuenta primero de los lotes que vencen antes; los vencidos no se despachan.
   * Opcionalmente deja un cobro pendiente en Caja con lo despachado.
   */
  dispense: dispense.input(dispenseInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      let recordNumber: number | null = null;
      let allergies: string | null = null;
      if (input.patientId) {
        const [patient] = await tx
          .select({ recordNumber: patients.recordNumber, allergies: patients.allergies })
          .from(patients)
          .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
          .limit(1);
        if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });
        recordNumber = patient.recordNumber;
        allergies = patient.allergies;
      }
      if (input.consultationId) {
        const [c] = await tx.select({ patientId: consultations.patientId }).from(consultations).where(eq(consultations.id, input.consultationId)).limit(1);
        if (!c || c.patientId !== input.patientId) throw new TRPCError({ code: "BAD_REQUEST", message: "La consulta no corresponde a ese paciente." });
      }
      const ids = input.items.map((i) => i.productId);
      // Se bloquean los lotes (en orden fijo) para que dos despachos a la vez no vendan la misma unidad.
      await tx.select({ id: productLots.id }).from(productLots).where(inArray(productLots.productId, ids)).orderBy(asc(productLots.id)).for("update");
      const catalog = await tx.select().from(products).where(inArray(products.id, ids));

      // Primero se comprueba todo y se decide de qué lote sale cada unidad; solo después se escribe.
      // Así un despacho rechazado no gasta número de despacho.
      const lines: { productId: string; name: string; quantity: number; unitPriceMinor: number; position: number }[] = [];
      const takes: { productId: string; lotId: string; from: number; take: number }[] = [];
      for (const [position, item] of input.items.entries()) {
        const product = catalog.find((p) => p.id === item.productId);
        if (!product || !product.active) throw new TRPCError({ code: "BAD_REQUEST", message: "Uno de los productos no existe o está desactivado." });
        const lots = await tx
          .select({ id: productLots.id, quantity: productLots.quantity })
          .from(productLots)
          .where(and(eq(productLots.productId, product.id), gt(productLots.quantity, 0), usable()))
          .orderBy(sql`${productLots.expiresOn} asc nulls last`, asc(productLots.createdAt));
        const available = lots.reduce((sum, l) => sum + l.quantity, 0);
        if (available < item.quantity) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: available === 0 ? `No hay existencia disponible de ${product.name}.` : `De ${product.name} solo ${available === 1 ? "queda 1 unidad" : `quedan ${available} unidades`}.`,
          });
        }
        let left = item.quantity;
        for (const lot of lots) {
          if (left === 0) break;
          const take = Math.min(left, lot.quantity);
          takes.push({ productId: product.id, lotId: lot.id, from: lot.quantity, take });
          left -= take;
        }
        lines.push({ productId: product.id, name: [product.name, product.presentation].filter(Boolean).join(" · "), quantity: item.quantity, unitPriceMinor: product.priceMinor, position });
      }
      // Alergias: si algo de lo despachado choca con lo registrado, hay que confirmarlo expresamente.
      const warnings = allergyWarnings(allergies, catalog.filter((p) => ids.includes(p.id)).map((p) => p.name));
      if (warnings.length > 0 && !input.acknowledgeAllergies) {
        throw new TRPCError({ code: "CONFLICT", message: `Alerta de alergia. ${warnings.map((w) => w.message).join(" ")}` });
      }
      const total = lines.reduce((sum, l) => sum + l.unitPriceMinor * l.quantity, 0);
      const config = input.createCharge ? await getSetting<CurrencyConfig>(tx, "currencies") : null;
      if (input.createCharge) {
        if (!config) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "La caja no está configurada: no se puede dejar el cobro." });
        if (!input.patientId) throw new TRPCError({ code: "BAD_REQUEST", message: "Para dejar un cobro en Caja hay que elegir al paciente." });
        if (total <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Los productos despachados no tienen precio: no hay nada que cobrar." });
      }

      const [created] = await tx
        .insert(dispensations)
        .values({ patientId: input.patientId, consultationId: input.consultationId ?? null, notes: input.notes, createdBy: ctx.user.id })
        .returning({ id: dispensations.id, number: dispensations.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo registrar el despacho." });
      for (const t of takes) {
        await tx.update(productLots).set({ quantity: t.from - t.take }).where(eq(productLots.id, t.lotId));
        await tx.insert(stockMovements).values({ productId: t.productId, lotId: t.lotId, kind: "salida", quantity: -t.take, dispensationId: created.id, createdBy: ctx.user.id });
      }
      await tx.insert(dispensationItems).values(lines.map((line) => ({ ...line, dispensationId: created.id })));

      // Cobro pendiente en Caja: lo crea la farmacia y lo cobra quien atiende la caja.
      let chargeId: string | null = null;
      if (config && input.patientId) {
        const [charge] = await tx
          .insert(charges)
          .values({ patientId: input.patientId, currency: config.base, totalMinor: total, notes: `Farmacia, despacho N.º ${String(created.number).padStart(6, "0")}`, createdBy: ctx.user.id })
          .returning({ id: charges.id, number: charges.number });
        chargeId = charge!.id;
        await tx.insert(chargeItems).values(
          lines.filter((l) => l.unitPriceMinor > 0).map((l) => ({ chargeId: charge!.id, description: l.name, quantity: l.quantity, unitPriceMinor: l.unitPriceMinor, totalMinor: l.unitPriceMinor * l.quantity, position: l.position })),
        );
        await tx.update(dispensations).set({ chargeId }).where(eq(dispensations.id, created.id));
        await audit(tx, { user: ctx.user, action: "billing.charge_created", entity: "charge", entityId: chargeId, detail: { number: charge!.number, recordNumber, total: formatMoney(total, config.base), origin: "farmacia" } });
      }
      if (warnings.length > 0) {
        await audit(tx, {
          user: ctx.user,
          action: "pharmacy.allergy_override",
          entity: "dispensation",
          entityId: created.id,
          detail: { number: created.number, recordNumber, allergies, drugs: warnings.map((w) => w.drug) },
        });
      }
      await audit(tx, {
        user: ctx.user,
        action: "pharmacy.dispensed",
        entity: "dispensation",
        entityId: created.id,
        detail: { number: created.number, recordNumber, items: lines.map((l) => `${l.quantity} × ${l.name}`) },
      });
      return { id: created.id, number: created.number, chargeId };
    }),
  ),

  /**
   * Alertas de alergia de un paciente frente a unos productos, para avisar antes de despachar.
   * Farmacia no ve la historia, pero sí necesita saber esto.
   */
  allergyCheck: view.input(z.object({ patientId: z.uuid(), productIds: z.array(z.uuid()).max(30) })).query(async ({ ctx, input }) => {
    const [patient] = await ctx.db.select({ allergies: patients.allergies }).from(patients).where(eq(patients.id, input.patientId)).limit(1);
    if (!patient?.allergies || input.productIds.length === 0) return { allergies: patient?.allergies ?? null, warnings: [] };
    const list = await ctx.db.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, input.productIds));
    return { allergies: patient.allergies, warnings: allergyWarnings(patient.allergies, list.map((p) => p.name)) };
  }),

  /** Despachos recientes, o los de un paciente. */
  dispensations: view.input(z.object({ patientId: z.uuid().optional() })).query(async ({ ctx, input }) => {
    const rows = await ctx.db
      .select({
        id: dispensations.id,
        number: dispensations.number,
        createdAt: dispensations.createdAt,
        chargeId: dispensations.chargeId,
        patientFirstName: patients.firstName,
        patientLastName: patients.lastName,
        by: users.fullName,
      })
      .from(dispensations)
      .leftJoin(patients, eq(patients.id, dispensations.patientId))
      .leftJoin(users, eq(users.id, dispensations.createdBy))
      .where(input.patientId ? eq(dispensations.patientId, input.patientId) : undefined)
      .orderBy(desc(dispensations.createdAt))
      .limit(60);
    if (rows.length === 0) return [];
    const items = await ctx.db
      .select({ dispensationId: dispensationItems.dispensationId, name: dispensationItems.name, quantity: dispensationItems.quantity })
      .from(dispensationItems)
      .where(inArray(dispensationItems.dispensationId, rows.map((r) => r.id)))
      .orderBy(asc(dispensationItems.position));
    return rows.map((r) => ({ ...r, items: items.filter((i) => i.dispensationId === r.id).map((i) => ({ name: i.name, quantity: i.quantity })) }));
  }),
});
