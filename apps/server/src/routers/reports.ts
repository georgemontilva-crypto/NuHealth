import { and, eq, gte, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import type { CurrencyConfig } from "@nuhealth/shared";
import { admissions, appointments, beds, chargeItems, charges, consultations, dispensations, labOrders, patients, users } from "../db/schema";
import { getSetting } from "../lib/settings";
import { router, withPermission } from "../trpc";

const view = withPermission("reports.view");

const MAX_RANGE_DAYS = 370;
const range = z.object({ from: z.date(), to: z.date() }).refine((r) => r.to > r.from && r.to.getTime() - r.from.getTime() <= MAX_RANGE_DAYS * 86_400_000, {
  message: "El rango de fechas no es válido (máximo un año).",
});

const int = (value: unknown) => Number(value ?? 0);

export const reportsRouter = router({
  /**
   * Resumen de un periodo: atención, morbilidad, ingresos y hospitalización. Son totales: no
   * incluye datos que identifiquen a un paciente.
   */
  summary: view.input(range).query(async ({ ctx, input }) => {
    const { db } = ctx;
    const inRange = (column: Parameters<typeof gte>[0]) => and(gte(column, input.from), lt(column, input.to));

    // Morbilidad: diagnósticos de las consultas firmadas, agrupados por código y texto.
    const morbidity = await db.execute<{ code: string; text: string; n: number; f: number; m: number }>(sql`
      select upper(coalesce(d->>'code', '')) as code, min(d->>'text') as text, count(*)::int as n,
             count(*) filter (where p.sex = 'F')::int as f, count(*) filter (where p.sex = 'M')::int as m
      from consultations c
      join patients p on p.id = c.patient_id
      cross join lateral jsonb_array_elements(c.diagnoses) d
      where c.status = 'firmada' and c.signed_at >= ${input.from} and c.signed_at < ${input.to}
      group by upper(coalesce(d->>'code', '')), case when coalesce(d->>'code', '') = '' then lower(d->>'text') else '' end
      order by n desc, text asc
      limit 200`);

    const byDoctor = await db
      .select({ doctor: users.fullName, n: sql<number>`count(*)::int` })
      .from(consultations)
      .innerJoin(users, eq(users.id, consultations.doctorId))
      .where(and(eq(consultations.status, "firmada"), inRange(consultations.signedAt)))
      .groupBy(users.fullName)
      .orderBy(sql`count(*) desc`);

    const appointmentRows = await db
      .select({ status: appointments.status, n: sql<number>`count(*)::int` })
      .from(appointments)
      .where(inRange(appointments.startsAt))
      .groupBy(appointments.status);

    const [newPatients] = await db.select({ n: sql<number>`count(*)::int` }).from(patients).where(inRange(patients.createdAt));
    const [lab] = await db.select({ n: sql<number>`count(*)::int` }).from(labOrders).where(and(ne(labOrders.status, "anulada"), inRange(labOrders.createdAt)));
    const [pharmacy] = await db.select({ n: sql<number>`count(*)::int` }).from(dispensations).where(inRange(dispensations.createdAt));

    // Ingresos: lo cobrado en el periodo (sin los cobros anulados), por servicio.
    const config = await getSetting<CurrencyConfig>(db, "currencies");
    const notVoided = and(ne(charges.status, "anulado"), inRange(charges.createdAt));
    const [billing] = await db
      .select({ charges: sql<number>`count(*)::int`, billed: sql<string>`coalesce(sum(${charges.totalMinor}), 0)`, collected: sql<string>`coalesce(sum(${charges.paidMinor}), 0)` })
      .from(charges)
      .where(notVoided);
    const byService = await db
      .select({ service: chargeItems.description, quantity: sql<number>`sum(${chargeItems.quantity})::int`, total: sql<string>`sum(${chargeItems.totalMinor})` })
      .from(chargeItems)
      .innerJoin(charges, eq(charges.id, chargeItems.chargeId))
      .where(notVoided)
      .groupBy(chargeItems.description)
      .orderBy(sql`sum(${chargeItems.totalMinor}) desc`)
      .limit(100);

    // Hospitalización.
    const [admitted] = await db.select({ n: sql<number>`count(*)::int` }).from(admissions).where(inRange(admissions.admittedAt));
    const [discharged] = await db
      .select({
        n: sql<number>`count(*)::int`,
        avgDays: sql<string | null>`avg(greatest(1, ceil(extract(epoch from (${admissions.dischargedAt} - ${admissions.admittedAt})) / 86400)))`,
      })
      .from(admissions)
      .where(and(eq(admissions.status, "egresada"), inRange(admissions.dischargedAt)));
    const [bedCount] = await db.select({ n: sql<number>`count(*)::int` }).from(beds).where(eq(beds.active, true));
    const [occupied] = await db.select({ n: sql<number>`count(*)::int` }).from(admissions).where(eq(admissions.status, "activa"));

    const appointmentsByStatus = Object.fromEntries(appointmentRows.map((row) => [row.status, row.n]));
    return {
      care: {
        consultations: byDoctor.reduce((sum, row) => sum + row.n, 0),
        byDoctor,
        appointments: appointmentRows.reduce((sum, row) => sum + row.n, 0),
        appointmentsByStatus,
        newPatients: newPatients?.n ?? 0,
        labOrders: lab?.n ?? 0,
        dispensations: pharmacy?.n ?? 0,
      },
      morbidity: morbidity.rows.map((row) => ({ code: row.code, text: row.text, total: int(row.n), female: int(row.f), male: int(row.m) })),
      income: config
        ? {
            currency: config.base,
            charges: billing?.charges ?? 0,
            billedMinor: int(billing?.billed),
            collectedMinor: int(billing?.collected),
            byService: byService.map((row) => ({ service: row.service, quantity: row.quantity, totalMinor: int(row.total) })),
          }
        : null,
      inpatient: {
        admissions: admitted?.n ?? 0,
        discharges: discharged?.n ?? 0,
        averageStayDays: discharged?.avgDays ? Math.round(Number(discharged.avgDays) * 10) / 10 : null,
        beds: bedCount?.n ?? 0,
        occupiedNow: occupied?.n ?? 0,
      },
    };
  }),
});
