import { TRPCError } from "@trpc/server";
import { and, asc, count, desc, eq, gte, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import {
  PAYMENT_METHOD_LABELS,
  can,
  cashMovementInput,
  chargeInput,
  closeSessionInput,
  country as countryInfo,
  currency as currencyInfo,
  currencyConfigInput,
  formatMoney,
  fromBase,
  openSessionInput,
  paymentInput,
  paymentMethodsFor,
  rateInput,
  serviceInput,
  settle,
  voidChargeInput,
  type CashCount,
  type CurrencyConfig,
  type Quote,
} from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { cashMovements, cashSessions, chargeItems, charges, clinic, exchangeRates, patients, payments, services, users } from "../db/schema";
import { audit } from "../lib/audit";
import { getSetting, setSetting } from "../lib/settings";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("billing.view");
const charge = withPermission("billing.charge").use(requireLicense);
const manage = withPermission("billing.manage").use(requireLicense);

const SETTING = "currencies";
const MAX_RANGE_DAYS = 370;

export async function requireConfig(exec: Executor): Promise<CurrencyConfig> {
  const config = await getSetting<CurrencyConfig>(exec, SETTING);
  if (!config) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Primero hay que elegir las monedas de la caja." });
  }
  return config;
}

/** La base devuelve las tasas con ceros de relleno ("36.50000000"): se entregan sin ellos ("36.5"). */
const trimRate = (rate: string) => (rate.includes(".") ? rate.replace(/0+$/, "").replace(/\.$/, "") : rate);

/** Tasa vigente de una moneda: la última registrada. */
async function latestQuote(exec: Executor, code: string): Promise<(Quote & { createdAt: Date }) | null> {
  const [row] = await exec
    .select({ rate: exchangeRates.rate, perBase: exchangeRates.perBase, createdAt: exchangeRates.createdAt })
    .from(exchangeRates)
    .where(eq(exchangeRates.currency, code))
    .orderBy(desc(exchangeRates.createdAt))
    .limit(1);
  return row ? { ...row, rate: trimRate(row.rate) } : null;
}

async function clinicCountry(exec: Executor): Promise<string> {
  const [row] = await exec.select({ country: clinic.country }).from(clinic).limit(1);
  return row?.country ?? "OTRO";
}

/** Turno abierto de una persona, si tiene. */
async function openSessionOf(exec: Executor, userId: string) {
  const [row] = await exec
    .select()
    .from(cashSessions)
    .where(and(eq(cashSessions.userId, userId), eq(cashSessions.status, "abierta")))
    .limit(1);
  return row ?? null;
}

/**
 * Cuentas de un turno: el efectivo que debe haber por moneda (fondo + cobros − vueltos ± movimientos)
 * y lo recibido por otras vías. Los cobros anulados no cuentan: su dinero se devuelve.
 */
async function sessionTotals(exec: Executor, session: { id: string; opening: CashCount[] }) {
  const paid = await exec
    .select({
      currency: payments.currency,
      method: payments.method,
      amount: sql<string>`coalesce(sum(case when ${payments.kind} = 'vuelto' then -${payments.amountMinor} else ${payments.amountMinor} end), 0)`,
    })
    .from(payments)
    .innerJoin(charges, eq(charges.id, payments.chargeId))
    .where(and(eq(payments.sessionId, session.id), ne(charges.status, "anulado")))
    .groupBy(payments.currency, payments.method);
  const moved = await exec
    .select({
      currency: cashMovements.currency,
      amount: sql<string>`coalesce(sum(case when ${cashMovements.kind} = 'egreso' then -${cashMovements.amountMinor} else ${cashMovements.amountMinor} end), 0)`,
    })
    .from(cashMovements)
    .where(eq(cashMovements.sessionId, session.id))
    .groupBy(cashMovements.currency);

  const cash = new Map<string, { currency: string; openingMinor: number; paymentsMinor: number; movementsMinor: number; expectedMinor: number }>();
  const line = (code: string) => {
    let entry = cash.get(code);
    if (!entry) cash.set(code, (entry = { currency: code, openingMinor: 0, paymentsMinor: 0, movementsMinor: 0, expectedMinor: 0 }));
    return entry;
  };
  for (const o of session.opening) line(o.currency).openingMinor = o.amountMinor;
  const others: { currency: string; method: (typeof paid)[number]["method"]; amountMinor: number }[] = [];
  for (const p of paid) {
    if (p.method === "efectivo") line(p.currency).paymentsMinor = Number(p.amount);
    else others.push({ currency: p.currency, method: p.method, amountMinor: Number(p.amount) });
  }
  for (const m of moved) line(m.currency).movementsMinor = Number(m.amount);
  for (const entry of cash.values()) entry.expectedMinor = entry.openingMinor + entry.paymentsMinor + entry.movementsMinor;
  return { cash: [...cash.values()].sort((a, b) => a.currency.localeCompare(b.currency)), others };
}

const range = z.object({ from: z.date(), to: z.date() }).refine((r) => r.to > r.from && r.to.getTime() - r.from.getTime() <= MAX_RANGE_DAYS * 86_400_000, {
  message: "El rango de fechas no es válido.",
});

export const billingRouter = router({
  /** Monedas de la clínica y tasa vigente de cada una. */
  config: view.query(async ({ ctx }) => {
    const config = await getSetting<CurrencyConfig>(ctx.db, SETTING);
    const country = await clinicCountry(ctx.db);
    if (!config) return { configured: false as const, country };
    const rates = [];
    for (const code of config.accepted) {
      if (code === config.base) continue;
      const quote = await latestQuote(ctx.db, code);
      rates.push({ currency: code, quote });
    }
    const [used] = await ctx.db.select({ n: count() }).from(charges);
    return { configured: true as const, country, base: config.base, accepted: config.accepted, rates, baseLocked: (used?.n ?? 0) > 0 };
  }),

  configure: manage.input(currencyConfigInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const current = await getSetting<CurrencyConfig>(tx, SETTING);
      if (current && current.base !== input.base) {
        const [used] = await tx.select({ n: count() }).from(charges);
        if ((used?.n ?? 0) > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "La moneda principal no se puede cambiar porque ya hay cobros registrados en ella. Sí puedes agregar o quitar las demás.",
          });
        }
        // Los precios y las tasas estaban expresados en la moneda anterior.
        await tx.delete(exchangeRates);
      }
      const { country, ...currencies } = input;
      await setSetting(tx, SETTING, currencies);
      if (country) await tx.update(clinic).set({ country: countryInfo(country).code }).where(eq(clinic.id, 1));
      await audit(tx, {
        user: ctx.user,
        action: "billing.configured",
        detail: { base: input.base, accepted: input.accepted, ...(country ? { country: countryInfo(country).code } : {}) },
      });
      return { ok: true };
    }),
  ),

  setRate: charge.input(rateInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await requireConfig(tx);
      if (input.currency === config.base || !config.accepted.includes(input.currency)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Esa moneda no está entre las que acepta la clínica." });
      }
      await tx.insert(exchangeRates).values({ currency: input.currency, rate: input.rate, perBase: input.perBase, createdBy: ctx.user.id });
      await audit(tx, { user: ctx.user, action: "billing.rate_set", detail: { currency: input.currency, rate: input.rate, perBase: input.perBase } });
      return { ok: true };
    }),
  ),

  services: view.query(({ ctx }) => ctx.db.select().from(services).orderBy(desc(services.active), asc(services.name))),

  saveService: manage.input(serviceInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      await requireConfig(tx);
      const { id, ...data } = input;
      let serviceId = id;
      if (id) {
        const updated = await tx.update(services).set({ ...data, updatedAt: new Date() }).where(eq(services.id, id)).returning({ id: services.id });
        if (updated.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "El servicio no existe." });
      } else {
        const [created] = await tx.insert(services).values(data).returning({ id: services.id });
        serviceId = created?.id;
      }
      await audit(tx, { user: ctx.user, action: "billing.service_saved", entity: "service", entityId: serviceId, detail: data });
      return { id: serviceId };
    }),
  ),

  /** Cobros de un rango de fechas, o todos los que tienen saldo pendiente. */
  charges: view.input(z.union([range, z.object({ pending: z.literal(true) }), z.object({ patientId: z.uuid() })])).query(({ ctx, input }) =>
    ctx.db
      .select({
        id: charges.id,
        number: charges.number,
        status: charges.status,
        currency: charges.currency,
        totalMinor: charges.totalMinor,
        paidMinor: charges.paidMinor,
        createdAt: charges.createdAt,
        patientId: charges.patientId,
        patientFirstName: patients.firstName,
        patientLastName: patients.lastName,
      })
      .from(charges)
      .innerJoin(patients, eq(patients.id, charges.patientId))
      .where(
        "pending" in input
          ? eq(charges.status, "pendiente")
          : "patientId" in input
            ? eq(charges.patientId, input.patientId)
            : and(gte(charges.createdAt, input.from), lt(charges.createdAt, input.to)),
      )
      .orderBy(desc(charges.createdAt))
      .limit(500),
  ),

  get: view.input(z.object({ id: z.uuid() })).query(async ({ ctx, input }) => {
    const [row] = await ctx.db
      .select({
        charge: charges,
        patient: {
          id: patients.id,
          firstName: patients.firstName,
          lastName: patients.lastName,
          docType: patients.docType,
          docNumber: patients.docNumber,
          recordNumber: patients.recordNumber,
        },
        createdByName: users.fullName,
      })
      .from(charges)
      .innerJoin(patients, eq(patients.id, charges.patientId))
      .leftJoin(users, eq(users.id, charges.createdBy))
      .where(eq(charges.id, input.id))
      .limit(1);
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "El cobro no existe." });
    const items = await ctx.db.select().from(chargeItems).where(eq(chargeItems.chargeId, input.id)).orderBy(asc(chargeItems.position));
    const paid = await ctx.db
      .select({
        id: payments.id,
        kind: payments.kind,
        currency: payments.currency,
        amountMinor: payments.amountMinor,
        rate: payments.rate,
        perBase: payments.perBase,
        baseMinor: payments.baseMinor,
        method: payments.method,
        reference: payments.reference,
        createdAt: payments.createdAt,
        receivedBy: users.fullName,
      })
      .from(payments)
      .leftJoin(users, eq(users.id, payments.receivedBy))
      .where(eq(payments.chargeId, input.id))
      .orderBy(asc(payments.createdAt));
    return {
      ...row.charge,
      patient: row.patient,
      createdByName: row.createdByName,
      items,
      payments: paid.map((p) => ({ ...p, rate: p.rate ? trimRate(p.rate) : null })),
    };
  }),

  create: charge.input(chargeInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await requireConfig(tx);
      const [patient] = await tx
        .select({ id: patients.id, recordNumber: patients.recordNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });

      const lines = input.items.map((item, position) => ({ ...item, position, totalMinor: item.unitPriceMinor * item.quantity }));
      const totalMinor = lines.reduce((sum, line) => sum + line.totalMinor, 0);
      if (totalMinor <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "El total del cobro debe ser mayor que cero." });

      const [created] = await tx
        .insert(charges)
        .values({ patientId: input.patientId, currency: config.base, totalMinor, notes: input.notes, createdBy: ctx.user.id })
        .returning({ id: charges.id, number: charges.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear el cobro." });
      await tx.insert(chargeItems).values(lines.map((line) => ({ ...line, chargeId: created.id })));
      await audit(tx, {
        user: ctx.user,
        action: "billing.charge_created",
        entity: "charge",
        entityId: created.id,
        detail: { number: created.number, recordNumber: patient.recordNumber, total: formatMoney(totalMinor, config.base) },
      });
      return created;
    }),
  ),

  /**
   * Registra un pago o un vuelto, en cualquiera de las monedas aceptadas.
   * La tasa la pone el servidor (la vigente) y queda guardada con el pago.
   */
  pay: charge.input(paymentInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await requireConfig(tx);
      if (!config.accepted.includes(input.currency)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Esa moneda no está entre las que acepta la clínica." });
      }
      const country = await clinicCountry(tx);
      if (!paymentMethodsFor(country, input.currency).includes(input.method)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${PAYMENT_METHOD_LABELS[input.method]} no está disponible para pagos en ${currencyInfo(input.currency).name} en ${countryInfo(country).name}.`,
        });
      }
      // Bloquea el cobro: dos cajeros no pueden registrar sobre el mismo saldo a la vez.
      await tx.execute(sql`select 1 from charges where id = ${input.chargeId} for update`);
      const [current] = await tx.select().from(charges).where(eq(charges.id, input.chargeId)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "El cobro no existe." });
      if (current.status === "anulado") throw new TRPCError({ code: "BAD_REQUEST", message: "El cobro está anulado." });

      const quote = input.currency === current.currency ? null : await latestQuote(tx, input.currency);
      if (input.currency !== current.currency && !quote) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Falta la tasa de cambio de ${currencyInfo(input.currency).name}. Regístrala antes de cobrar en esa moneda.`,
        });
      }

      const balance = current.totalMinor - current.paidMinor;
      let paidMinor: number;
      let baseMinor: number;
      if (input.kind === "pago") {
        if (balance <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Este cobro ya está pagado." });
        baseMinor = settle(input.amountMinor, input.currency, current.currency, quote, balance);
        paidMinor = current.paidMinor + baseMinor;
      } else {
        const excess = -balance;
        if (excess <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "No hay vuelto pendiente en este cobro." });
        baseMinor = settle(input.amountMinor, input.currency, current.currency, quote, excess);
        if (baseMinor > excess) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `El vuelto no puede pasar de ${formatMoney(fromBase(excess, input.currency, current.currency, quote), input.currency)}.`,
          });
        }
        paidMinor = current.paidMinor - baseMinor;
      }
      if (baseMinor <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "El importe es demasiado pequeño." });

      await tx.insert(payments).values({
        chargeId: current.id,
        kind: input.kind,
        currency: input.currency,
        amountMinor: input.amountMinor,
        rate: quote?.rate ?? null,
        perBase: quote?.perBase ?? null,
        baseMinor,
        method: input.method,
        reference: input.reference,
        receivedBy: ctx.user.id,
        sessionId: (await openSessionOf(tx, ctx.user.id))?.id ?? null,
      });
      const status = paidMinor >= current.totalMinor ? "pagado" : "pendiente";
      await tx.update(charges).set({ paidMinor, status }).where(eq(charges.id, current.id));
      await audit(tx, {
        user: ctx.user,
        action: input.kind === "pago" ? "billing.payment" : "billing.change",
        entity: "charge",
        entityId: current.id,
        detail: { number: current.number, amount: formatMoney(input.amountMinor, input.currency), method: input.method, rate: quote?.rate ?? null },
      });
      return { status, balanceMinor: current.totalMinor - paidMinor };
    }),
  ),

  /** Anula un cobro. Sus pagos dejan de contar en el cierre; el dinero recibido hay que devolverlo. */
  void: manage.input(voidChargeInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [current] = await tx.select().from(charges).where(eq(charges.id, input.id)).limit(1);
      if (!current) throw new TRPCError({ code: "NOT_FOUND", message: "El cobro no existe." });
      if (current.status === "anulado") throw new TRPCError({ code: "BAD_REQUEST", message: "El cobro ya estaba anulado." });
      await tx
        .update(charges)
        .set({ status: "anulado", voidedAt: new Date(), voidedBy: ctx.user.id, voidReason: input.reason })
        .where(eq(charges.id, input.id));
      await audit(tx, {
        user: ctx.user,
        action: "billing.charge_voided",
        entity: "charge",
        entityId: input.id,
        detail: { number: current.number, reason: input.reason, paid: formatMoney(current.paidMinor, current.currency) },
      });
      return { ok: true };
    }),
  ),

  /**
   * Cierre de un periodo: lo que entró y salió por moneda y método, según los pagos registrados
   * en esas fechas. Los cobros anulados no cuentan.
   */
  summary: view.input(range).query(async ({ ctx, input }) => {
    const config = await getSetting<CurrencyConfig>(ctx.db, SETTING);
    const inRange = and(gte(payments.createdAt, input.from), lt(payments.createdAt, input.to), ne(charges.status, "anulado"));
    const signed = (column: typeof payments.amountMinor | typeof payments.baseMinor) =>
      sql<string>`coalesce(sum(case when ${payments.kind} = 'vuelto' then -${column} else ${column} end), 0)`;
    const rows = await ctx.db
      .select({ currency: payments.currency, method: payments.method, amount: signed(payments.amountMinor), base: signed(payments.baseMinor), movements: count() })
      .from(payments)
      .innerJoin(charges, eq(charges.id, payments.chargeId))
      .where(inRange)
      .groupBy(payments.currency, payments.method)
      .orderBy(asc(payments.currency), asc(payments.method));
    const lines = rows.map((r) => ({ currency: r.currency, method: r.method, amountMinor: Number(r.amount), baseMinor: Number(r.base), movements: r.movements }));

    const created = and(gte(charges.createdAt, input.from), lt(charges.createdAt, input.to));
    const [billed] = await ctx.db
      .select({
        n: count(),
        total: sql<string>`coalesce(sum(case when ${charges.status} <> 'anulado' then ${charges.totalMinor} else 0 end), 0)`,
        voided: sql<string>`coalesce(sum(case when ${charges.status} = 'anulado' then 1 else 0 end), 0)`,
      })
      .from(charges)
      .where(created);
    const [pending] = await ctx.db
      .select({ n: count(), total: sql<string>`coalesce(sum(${charges.totalMinor} - ${charges.paidMinor}), 0)` })
      .from(charges)
      .where(eq(charges.status, "pendiente"));

    return {
      base: config?.base ?? null,
      lines,
      collectedBaseMinor: lines.reduce((sum, l) => sum + l.baseMinor, 0),
      charges: Number(billed?.n ?? 0),
      billedMinor: Number(billed?.total ?? 0),
      voided: Number(billed?.voided ?? 0),
      pendingCharges: Number(pending?.n ?? 0),
      pendingMinor: Number(pending?.total ?? 0),
    };
  }),

  /** Cuánto habría que cobrar en cada moneda aceptada para cubrir un importe en moneda principal. */
  equivalents: view.input(z.object({ baseMinor: z.number().int().min(0) })).query(async ({ ctx, input }) => {
    const config = await requireConfig(ctx.db);
    const out = [];
    for (const code of config.accepted) {
      const quote = code === config.base ? null : await latestQuote(ctx.db, code);
      if (code !== config.base && !quote) continue;
      out.push({ currency: code, amountMinor: fromBase(input.baseMinor, code, config.base, quote) });
    }
    return out;
  }),

  /* ───────────── Turnos de caja ───────────── */

  /** Turno abierto de quien pregunta, con sus cuentas al momento. */
  session: view.query(async ({ ctx }) => {
    const session = await openSessionOf(ctx.db, ctx.user.id);
    if (!session) return null;
    const movements = await ctx.db.select().from(cashMovements).where(eq(cashMovements.sessionId, session.id)).orderBy(asc(cashMovements.createdAt));
    return { id: session.id, number: session.number, openedAt: session.openedAt, ...(await sessionTotals(ctx.db, session)), movements };
  }),

  openSession: charge.input(openSessionInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await requireConfig(tx);
      if (await openSessionOf(tx, ctx.user.id)) throw new TRPCError({ code: "CONFLICT", message: "Ya tienes un turno abierto." });
      const opening = input.opening.filter((o) => o.amountMinor > 0);
      if (opening.some((o) => !config.accepted.includes(o.currency))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "El fondo incluye una moneda que la clínica no acepta." });
      }
      const [created] = await tx.insert(cashSessions).values({ userId: ctx.user.id, opening }).returning({ id: cashSessions.id, number: cashSessions.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo abrir el turno." });
      await audit(tx, {
        user: ctx.user,
        action: "billing.session_opened",
        entity: "cash_session",
        entityId: created.id,
        detail: { number: created.number, opening: opening.map((o) => formatMoney(o.amountMinor, o.currency)) },
      });
      return created;
    }),
  ),

  addMovement: charge.input(cashMovementInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const config = await requireConfig(tx);
      if (!config.accepted.includes(input.currency)) throw new TRPCError({ code: "BAD_REQUEST", message: "Esa moneda no está entre las que acepta la clínica." });
      const session = await openSessionOf(tx, ctx.user.id);
      if (!session) throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Abre un turno de caja antes de registrar movimientos de efectivo." });
      if (input.kind === "egreso") {
        const { cash } = await sessionTotals(tx, session);
        const available = cash.find((c) => c.currency === input.currency)?.expectedMinor ?? 0;
        if (input.amountMinor > available) {
          throw new TRPCError({ code: "BAD_REQUEST", message: `En la caja solo debe haber ${formatMoney(available, input.currency)} en efectivo.` });
        }
      }
      await tx.insert(cashMovements).values({ sessionId: session.id, kind: input.kind, currency: input.currency, amountMinor: input.amountMinor, reason: input.reason, createdBy: ctx.user.id });
      await audit(tx, {
        user: ctx.user,
        action: "billing.movement",
        entity: "cash_session",
        entityId: session.id,
        detail: { number: session.number, kind: input.kind, amount: formatMoney(input.amountMinor, input.currency), reason: input.reason },
      });
      return { ok: true };
    }),
  ),

  /** Cierra el turno con el efectivo contado. Queda guardado lo esperado, lo contado y la diferencia. */
  closeSession: charge.input(closeSessionInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const session = input.id
        ? ((await tx.select().from(cashSessions).where(eq(cashSessions.id, input.id)).limit(1))[0] ?? null)
        : await openSessionOf(tx, ctx.user.id);
      if (!session || session.status !== "abierta") throw new TRPCError({ code: "NOT_FOUND", message: "No hay un turno abierto que cerrar." });
      if (session.userId !== ctx.user.id && !can(ctx.user.role, "billing.manage")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Solo administración puede cerrar el turno de otra persona." });
      }
      const { cash } = await sessionTotals(tx, session);
      const expected = cash.map((c) => ({ currency: c.currency as CashCount["currency"], amountMinor: c.expectedMinor }));
      // Toda moneda esperada o contada entra en el arqueo; lo que no se contó vale cero.
      const codes = [...new Set([...expected.map((e) => e.currency), ...input.counted.map((c) => c.currency)])];
      const counted = codes.map((code) => ({ currency: code, amountMinor: input.counted.find((c) => c.currency === code)?.amountMinor ?? 0 }));
      const differences = codes
        .map((code) => ({
          currency: code,
          amountMinor: (counted.find((c) => c.currency === code)?.amountMinor ?? 0) - (expected.find((e) => e.currency === code)?.amountMinor ?? 0),
        }))
        .filter((d) => d.amountMinor !== 0);
      await tx
        .update(cashSessions)
        .set({ status: "cerrada", expected, counted, closedBy: ctx.user.id, closedAt: new Date(), notes: input.notes })
        .where(eq(cashSessions.id, session.id));
      await audit(tx, {
        user: ctx.user,
        action: "billing.session_closed",
        entity: "cash_session",
        entityId: session.id,
        detail: {
          number: session.number,
          differences: differences.map((d) => `${d.amountMinor > 0 ? "sobran" : "faltan"} ${formatMoney(Math.abs(d.amountMinor), d.currency)}`),
        },
      });
      return { number: session.number, differences };
    }),
  ),

  /** Turnos recientes. Sin permiso de administración solo se ven los propios. */
  sessions: view.query(async ({ ctx }) => {
    const rows = await ctx.db
      .select({
        id: cashSessions.id,
        number: cashSessions.number,
        status: cashSessions.status,
        userId: cashSessions.userId,
        userName: users.fullName,
        openedAt: cashSessions.openedAt,
        closedAt: cashSessions.closedAt,
        opening: cashSessions.opening,
        expected: cashSessions.expected,
        counted: cashSessions.counted,
        notes: cashSessions.notes,
      })
      .from(cashSessions)
      .innerJoin(users, eq(users.id, cashSessions.userId))
      .where(can(ctx.user.role, "billing.manage") || can(ctx.user.role, "audit.view") ? undefined : eq(cashSessions.userId, ctx.user.id))
      .orderBy(desc(cashSessions.openedAt))
      .limit(40);
    return rows;
  }),
});
