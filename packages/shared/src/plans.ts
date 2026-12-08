import { z } from "zod";

/**
 * Planes de salud de la clínica: el paciente paga una mensualidad y, mientras está al día, tiene
 * servicios incluidos o con descuento. Algunos beneficios se habilitan después de cierto número
 * de meses pagados (plazo de espera), como en los planes de medicina prepagada.
 */
export const PLAN_BENEFIT_KINDS = ["incluido", "descuento"] as const;
export type PlanBenefitKind = (typeof PLAN_BENEFIT_KINDS)[number];

export const planBenefitInput = z
  .object({
    name: z.string().trim().min(2, "Escribe el nombre del beneficio").max(120, "Máximo 120 caracteres"),
    kind: z.enum(PLAN_BENEFIT_KINDS),
    /** Porcentaje de descuento; solo para beneficios con descuento. */
    percent: z.number().int().min(1, "Mínimo 1 %").max(100, "Máximo 100 %").nullable().default(null),
    /** Veces por año; vacío = sin límite. */
    limitPerYear: z.number().int().min(1).max(999).nullable().default(null),
    /** Meses pagados que hacen falta para usarlo. 0 = desde el primer día. */
    afterMonths: z.number().int().min(0).max(60).default(0),
    notes: z.string().trim().max(200).default(""),
  })
  .refine((b) => b.kind !== "descuento" || b.percent !== null, { path: ["percent"], message: "Indica el porcentaje de descuento" });
export type PlanBenefit = z.infer<typeof planBenefitInput>;

export const planInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "Escribe el nombre del plan").max(80, "Máximo 80 caracteres"),
  description: z.string().trim().max(600, "Máximo 600 caracteres").default(""),
  monthlyPriceMinor: z.number().int().min(1, "Escribe la mensualidad").max(1_000_000_000),
  active: z.boolean().default(true),
  benefits: z.array(planBenefitInput).min(1, "Agrega al menos un beneficio").max(40, "Máximo 40 beneficios"),
});
export type PlanInput = z.infer<typeof planInput>;

/** Cómo se le explica un beneficio al paciente. */
export function benefitDetail(b: Pick<PlanBenefit, "kind" | "percent" | "limitPerYear">): string {
  const what = b.kind === "incluido" ? "Incluido" : `${b.percent ?? 0} % de descuento`;
  return b.limitPerYear ? `${what} · hasta ${b.limitPerYear} ${b.limitPerYear === 1 ? "vez" : "veces"} al año` : what;
}
export const waitLabel = (months: number) => (months <= 0 ? "Desde el primer día" : months === 1 ? "Después de 1 mes pagado" : `Después de ${months} meses pagados`);

/**
 * Punto de partida con lo más habitual en planes de este tipo: atención del día a día desde el
 * comienzo y lo costoso (estudios, hospitalización, cirugía, maternidad) tras un plazo de espera.
 * La clínica ajusta nombres, porcentajes y plazos a lo que de verdad ofrece.
 */
export const PLAN_TEMPLATE: PlanBenefit[] = [
  { name: "Consultas de medicina general", kind: "incluido", percent: null, limitPerYear: 12, afterMonths: 0, notes: "" },
  { name: "Consultas por videollamada", kind: "incluido", percent: null, limitPerYear: null, afterMonths: 0, notes: "" },
  { name: "Atención de emergencias", kind: "descuento", percent: 30, limitPerYear: null, afterMonths: 0, notes: "" },
  { name: "Consultas con especialistas", kind: "descuento", percent: 40, limitPerYear: null, afterMonths: 1, notes: "" },
  { name: "Exámenes de laboratorio", kind: "descuento", percent: 30, limitPerYear: null, afterMonths: 1, notes: "" },
  { name: "Traslado en ambulancia", kind: "incluido", percent: null, limitPerYear: 2, afterMonths: 2, notes: "" },
  { name: "Imágenes y estudios", kind: "descuento", percent: 30, limitPerYear: null, afterMonths: 3, notes: "" },
  { name: "Chequeo médico anual", kind: "incluido", percent: null, limitPerYear: 1, afterMonths: 6, notes: "" },
  { name: "Hospitalización", kind: "descuento", percent: 20, limitPerYear: null, afterMonths: 6, notes: "" },
  { name: "Cirugía programada", kind: "descuento", percent: 15, limitPerYear: null, afterMonths: 6, notes: "" },
  { name: "Maternidad", kind: "descuento", percent: 20, limitPerYear: null, afterMonths: 10, notes: "" },
];

/** Suma meses a un día (AAAA-MM-DD). Si el mes de llegada es más corto, queda en su último día. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const first = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d ?? 1, last));
  return first.toISOString().slice(0, 10);
}
