import { and, eq, inArray, ne } from "drizzle-orm";
import { addMonths, benefitDetail, type PlanBenefit } from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { charges, membershipPayments, memberships, plans } from "../db/schema";

/** Día de hoy en la hora del servidor (AAAA-MM-DD). */
export function localToday(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export interface MembershipState {
  id: string;
  patientId: string;
  planId: string;
  planName: string;
  monthlyPriceMinor: number;
  /** solicitada: pidió el plan y aún no paga; activa: al día; vencida: se le acabó lo pagado. */
  status: "solicitada" | "activa" | "vencida";
  origin: "clinica" | "app";
  requestedAt: Date;
  /** Meses ya pagados en Caja. */
  monthsPaid: number;
  /** Meses cargados a Caja que todavía no se han pagado. */
  monthsPending: number;
  paidThrough: string | null;
  benefits: (PlanBenefit & { detail: string; unlocked: boolean })[];
}

/**
 * Estado de la afiliación viva de cada paciente. Lo pagado sale de Caja: una mensualidad cuenta
 * cuando su cobro está pagado. Un beneficio se habilita con el plan al día y los meses pagados
 * que pide su plazo de espera.
 */
export async function membershipStates(exec: Executor, patientIds: string[], today = localToday()): Promise<Map<string, MembershipState>> {
  const out = new Map<string, MembershipState>();
  if (!patientIds.length) return out;
  const rows = await exec
    .select({ m: memberships, plan: plans })
    .from(memberships)
    .innerJoin(plans, eq(plans.id, memberships.planId))
    .where(and(inArray(memberships.patientId, patientIds), ne(memberships.status, "cancelada")));
  if (!rows.length) return out;
  const paid = await exec
    .select({ membershipId: membershipPayments.membershipId, months: membershipPayments.months, status: charges.status })
    .from(membershipPayments)
    .innerJoin(charges, eq(charges.id, membershipPayments.chargeId))
    .where(inArray(membershipPayments.membershipId, rows.map((r) => r.m.id)));
  for (const { m, plan } of rows) {
    const mine = paid.filter((p) => p.membershipId === m.id);
    const monthsPaid = mine.filter((p) => p.status === "pagado").reduce((sum, p) => sum + p.months, 0);
    const monthsPending = mine.filter((p) => p.status === "pendiente").reduce((sum, p) => sum + p.months, 0);
    // Lo pagado cubre hasta el día anterior al mismo día del mes siguiente.
    const paidThrough = m.startedOn && monthsPaid > 0 ? addDays(addMonths(m.startedOn, monthsPaid), -1) : null;
    const current = paidThrough !== null && paidThrough >= today;
    out.set(m.patientId, {
      id: m.id,
      patientId: m.patientId,
      planId: plan.id,
      planName: plan.name,
      monthlyPriceMinor: plan.monthlyPriceMinor,
      status: current ? "activa" : monthsPaid > 0 ? "vencida" : "solicitada",
      origin: m.origin,
      requestedAt: m.requestedAt,
      monthsPaid,
      monthsPending,
      paidThrough,
      benefits: [...plan.benefits].sort((a, b) => a.afterMonths - b.afterMonths).map((b) => ({ ...b, detail: benefitDetail(b), unlocked: current && monthsPaid >= b.afterMonths })),
    });
  }
  return out;
}

function addDays(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}
