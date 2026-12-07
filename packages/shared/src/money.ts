import { z } from "zod";

/* ───────────── Monedas ───────────── */

export interface Currency {
  code: string;
  name: string;
  /** Símbolo sin ambigüedad: varios países usan "$". */
  symbol: string;
  /** Decimales de la unidad menor (céntimos). */
  decimals: number;
}

/** Monedas disponibles. Cada clínica elige la principal y las que acepta. */
export const CURRENCIES = [
  { code: "USD", name: "Dólar estadounidense", symbol: "US$", decimals: 2 },
  { code: "EUR", name: "Euro", symbol: "€", decimals: 2 },
  { code: "VES", name: "Bolívar", symbol: "Bs.", decimals: 2 },
  { code: "COP", name: "Peso colombiano", symbol: "COL$", decimals: 2 },
  { code: "MXN", name: "Peso mexicano", symbol: "MX$", decimals: 2 },
  { code: "ARS", name: "Peso argentino", symbol: "AR$", decimals: 2 },
  { code: "CLP", name: "Peso chileno", symbol: "CLP$", decimals: 0 },
  { code: "PEN", name: "Sol peruano", symbol: "S/", decimals: 2 },
  { code: "BRL", name: "Real brasileño", symbol: "R$", decimals: 2 },
  { code: "BOB", name: "Boliviano", symbol: "Bs", decimals: 2 },
  { code: "UYU", name: "Peso uruguayo", symbol: "UY$", decimals: 2 },
  { code: "PYG", name: "Guaraní", symbol: "₲", decimals: 0 },
  { code: "DOP", name: "Peso dominicano", symbol: "RD$", decimals: 2 },
  { code: "GTQ", name: "Quetzal", symbol: "Q", decimals: 2 },
  { code: "CRC", name: "Colón costarricense", symbol: "₡", decimals: 2 },
  { code: "HNL", name: "Lempira", symbol: "L", decimals: 2 },
  { code: "NIO", name: "Córdoba", symbol: "C$", decimals: 2 },
  { code: "PAB", name: "Balboa", symbol: "B/.", decimals: 2 },
  { code: "GBP", name: "Libra esterlina", symbol: "£", decimals: 2 },
  { code: "CAD", name: "Dólar canadiense", symbol: "CA$", decimals: 2 },
  { code: "CHF", name: "Franco suizo", symbol: "CHF", decimals: 2 },
  { code: "JPY", name: "Yen", symbol: "¥", decimals: 0 },
  { code: "CNY", name: "Yuan", symbol: "CN¥", decimals: 2 },
] as const satisfies readonly Currency[];

export type CurrencyCode = (typeof CURRENCIES)[number]["code"];
export const CURRENCY_CODES = CURRENCIES.map((c) => c.code) as [CurrencyCode, ...CurrencyCode[]];

const BY_CODE = new Map<string, Currency>(CURRENCIES.map((c) => [c.code, c]));

export function currency(code: string): Currency {
  const found = BY_CODE.get(code);
  if (!found) throw new Error(`Moneda desconocida: ${code}`);
  return found;
}

/* ───────────── Importes ─────────────
   Todo importe se guarda como entero en la unidad menor de su moneda (céntimos),
   así no hay errores de redondeo de punto flotante. */

/** "US$ 1.250,50". */
export function formatMoney(minor: number, code: string): string {
  const { symbol } = currency(code);
  return `${symbol} ${formatAmount(minor, code)}`;
}

/** Solo el número: "1.250,50". */
export function formatAmount(minor: number, code: string): string {
  const { decimals } = currency(code);
  const sign = minor < 0 ? "-" : "";
  const digits = String(Math.abs(Math.trunc(minor))).padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const cents = decimals ? `,${digits.slice(-decimals)}` : "";
  return `${sign}${whole}${cents}`;
}

/**
 * Lee un importe escrito a mano ("1.250,50", "1250.5", "15") y lo devuelve en unidad menor.
 * Devuelve null si no es un importe válido.
 */
export function parseMoney(text: string, code: string): number | null {
  const { decimals } = currency(code);
  let clean = text.trim().replace(/\s/g, "");
  if (!clean || !/^[0-9.,]+$/.test(clean)) return null;
  // El último separador seguido de 1 o 2 cifras es el decimal; los demás son de miles.
  const match = /[.,](\d{1,2})$/.exec(clean);
  let fraction = "";
  if (match) {
    fraction = match[1]!;
    clean = clean.slice(0, match.index);
  }
  const whole = clean.replace(/[.,]/g, "");
  if (!/^\d*$/.test(whole) || (whole === "" && fraction === "")) return null;
  if (fraction && decimals === 0) {
    if (Number(fraction) !== 0) return null;
    fraction = "";
  }
  const minor = Number(`${whole || "0"}${fraction.padEnd(decimals, "0")}`);
  return Number.isSafeInteger(minor) ? minor : null;
}

/* ───────────── Tasas de cambio ───────────── */

export interface Quote {
  /** Número decimal como texto: "36.5". */
  rate: string;
  /**
   * Cómo está expresada la tasa.
   * true: 1 [moneda principal] = tasa [esta moneda].  false: 1 [esta moneda] = tasa [moneda principal].
   */
  perBase: boolean;
}

const RATE_SCALE = 100_000_000n; // 8 decimales

/** Acepta coma o punto; hasta 8 decimales; mayor que cero. */
export const rateSchema = z
  .string()
  .trim()
  .transform((s) => s.replace(",", "."))
  .refine((s) => /^\d{1,12}(\.\d{1,8})?$/.test(s), "Escribe la tasa como un número, por ejemplo 36,50")
  .refine((s) => Number(s) > 0, "La tasa debe ser mayor que cero");

function scaledRate(rate: string): bigint {
  const [whole = "0", fraction = ""] = rate.split(".");
  const scaled = BigInt(whole) * RATE_SCALE + BigInt(fraction.padEnd(8, "0").slice(0, 8));
  if (scaled <= 0n) throw new Error("Tasa inválida");
  return scaled;
}

const pow10 = (n: number) => 10n ** BigInt(n);
const divRound = (num: bigint, den: bigint) => (num + den / 2n) / den;
const divCeil = (num: bigint, den: bigint) => (num + den - 1n) / den;

/** Convierte un importe de otra moneda a la principal (redondeo al céntimo más cercano). */
export function toBase(amountMinor: number, code: string, base: string, quote: Quote | null): number {
  if (code === base) return amountMinor;
  if (!quote) throw new Error(`Falta la tasa de ${code}`);
  const r = scaledRate(quote.rate);
  const amount = BigInt(amountMinor);
  const db = pow10(currency(base).decimals);
  const dc = pow10(currency(code).decimals);
  const value = quote.perBase ? divRound(amount * db * RATE_SCALE, dc * r) : divRound(amount * r * db, dc * RATE_SCALE);
  return Number(value);
}

/**
 * Convierte un importe de la moneda principal a otra. Redondea hacia arriba:
 * es lo que hay que cobrar para cubrir el importe completo.
 */
export function fromBase(baseMinor: number, code: string, base: string, quote: Quote | null): number {
  if (code === base) return baseMinor;
  if (!quote) throw new Error(`Falta la tasa de ${code}`);
  const r = scaledRate(quote.rate);
  const amount = BigInt(baseMinor);
  const db = pow10(currency(base).decimals);
  const dc = pow10(currency(code).decimals);
  const value = quote.perBase ? divCeil(amount * r * dc, db * RATE_SCALE) : divCeil(amount * dc * RATE_SCALE, db * r);
  return Number(value);
}

/**
 * Equivalente en moneda principal de un pago, ajustado al saldo cuando la diferencia es solo de redondeo.
 * Sin esto, pagar "lo justo" en otra moneda dejaría saldos de un céntimo.
 */
export function settle(amountMinor: number, code: string, base: string, quote: Quote | null, target: number): number {
  const value = toBase(amountMinor, code, base, quote);
  if (code === base) return value;
  // Valor en moneda principal de la unidad más pequeña que se puede entregar en esa moneda.
  const step = Math.max(1, toBase(1, code, base, quote) + 1);
  return Math.abs(value - target) <= step ? target : value;
}

/** "1 US$ = 36,50 Bs." */
export function describeQuote(code: string, base: string, quote: Quote): string {
  // Al menos dos decimales ("36,50"), y los que tenga si son más ("0,0274").
  const [whole = "0", fraction = ""] = quote.rate.split(".");
  const rate = `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${fraction.padEnd(2, "0")}`;
  return quote.perBase ? `1 ${currency(base).symbol} = ${rate} ${currency(code).symbol}` : `1 ${currency(code).symbol} = ${rate} ${currency(base).symbol}`;
}

/* ───────────── Cobros ───────────── */

export const PAYMENT_METHODS = [
  "efectivo",
  "tarjeta",
  "transferencia",
  "pago_movil",
  "zelle",
  "cheque",
  "pse",
  "nequi",
  "daviplata",
  "spei",
  "pix",
  "yape",
  "plin",
  "mercado_pago",
  "sinpe_movil",
  "yappy",
  "bizum",
  "otro",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  efectivo: "Efectivo",
  tarjeta: "Tarjeta",
  transferencia: "Transferencia",
  pago_movil: "Pago móvil",
  zelle: "Zelle",
  cheque: "Cheque",
  pse: "PSE",
  nequi: "Nequi",
  daviplata: "Daviplata",
  spei: "SPEI",
  pix: "Pix",
  yape: "Yape",
  plin: "Plin",
  mercado_pago: "Mercado Pago",
  sinpe_movil: "SINPE Móvil",
  yappy: "Yappy",
  bizum: "Bizum",
  otro: "Otro",
};

/**
 * Dónde y en qué moneda existe cada método. Sin `countries` vale en cualquier país;
 * sin `currencies`, en cualquier moneda.
 */
const METHOD_RULES: Record<PaymentMethod, { countries?: readonly string[]; currencies?: readonly string[] }> = {
  efectivo: {},
  tarjeta: {},
  transferencia: {},
  otro: {},
  pago_movil: { countries: ["VE"], currencies: ["VES"] },
  zelle: { countries: ["VE", "US"], currencies: ["USD"] },
  cheque: { countries: ["US"], currencies: ["USD"] },
  pse: { countries: ["CO"], currencies: ["COP"] },
  nequi: { countries: ["CO"], currencies: ["COP"] },
  daviplata: { countries: ["CO"], currencies: ["COP"] },
  spei: { countries: ["MX"], currencies: ["MXN"] },
  pix: { countries: ["BR"], currencies: ["BRL"] },
  yape: { countries: ["PE"], currencies: ["PEN"] },
  plin: { countries: ["PE"], currencies: ["PEN"] },
  mercado_pago: { countries: ["AR", "MX", "CL", "UY"], currencies: ["ARS", "MXN", "CLP", "UYU"] },
  sinpe_movil: { countries: ["CR"], currencies: ["CRC"] },
  yappy: { countries: ["PA"], currencies: ["USD", "PAB"] },
  bizum: { countries: ["ES"], currencies: ["EUR"] },
};

/** Métodos de pago que tienen sentido para una clínica de ese país cobrando en esa moneda. */
export function paymentMethodsFor(countryCode: string, currencyCode: string): PaymentMethod[] {
  return PAYMENT_METHODS.filter((method) => {
    const rule = METHOD_RULES[method];
    return (!rule.countries || rule.countries.includes(countryCode)) && (!rule.currencies || rule.currencies.includes(currencyCode));
  });
}

export const PAYMENT_KINDS = ["pago", "vuelto"] as const;
export type PaymentKind = (typeof PAYMENT_KINDS)[number];

export const CHARGE_STATUSES = ["pendiente", "pagado", "anulado"] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];
export const CHARGE_STATUS_LABELS: Record<ChargeStatus, string> = { pendiente: "Pendiente", pagado: "Pagado", anulado: "Anulado" };

const MAX_MINOR = 9_000_000_000_000;
const amountMinor = z.number().int("Importe inválido").min(0, "Importe inválido").max(MAX_MINOR, "Importe demasiado grande");
const shortText = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).default("");

export const currencyConfigInput = z
  .object({
    base: z.enum(CURRENCY_CODES),
    accepted: z.array(z.enum(CURRENCY_CODES)).min(1, "Elige al menos una moneda").max(8, "Máximo 8 monedas"),
    /** País de la clínica: decide qué métodos de pago se ofrecen. Si no se envía, no cambia. */
    country: z.string().trim().min(2).max(4).optional(),
  })
  .transform(({ base, accepted, country }) => ({
    base,
    accepted: [base, ...accepted.filter((c, i) => c !== base && accepted.indexOf(c) === i)],
    country,
  }));
/** Lo que se guarda como configuración de monedas (el país vive en los datos de la clínica). */
export type CurrencyConfig = Omit<z.infer<typeof currencyConfigInput>, "country">;

export const rateInput = z.object({ currency: z.enum(CURRENCY_CODES), rate: rateSchema, perBase: z.boolean() });

export const serviceInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "Escribe el nombre del servicio").max(120, "Máximo 120 caracteres"),
  priceMinor: amountMinor,
  active: z.boolean().default(true),
});

export const chargeItemInput = z.object({
  serviceId: z.uuid().nullable().default(null),
  description: z.string().trim().min(2, "Describe el concepto").max(160, "Máximo 160 caracteres"),
  quantity: z.number().int().min(1, "Cantidad mínima 1").max(999, "Cantidad máxima 999").default(1),
  unitPriceMinor: amountMinor,
});

export const chargeInput = z.object({
  patientId: z.uuid("Elige un paciente"),
  items: z.array(chargeItemInput).min(1, "Agrega al menos un concepto").max(40, "Máximo 40 conceptos"),
  notes: shortText(500),
});
export type ChargeInput = z.infer<typeof chargeInput>;

export const paymentInput = z.object({
  chargeId: z.uuid(),
  kind: z.enum(PAYMENT_KINDS).default("pago"),
  currency: z.enum(CURRENCY_CODES),
  amountMinor: amountMinor.min(1, "Escribe el importe"),
  method: z.enum(PAYMENT_METHODS),
  reference: shortText(80),
});

export const voidChargeInput = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(5, "Explica el motivo de la anulación").max(300, "Máximo 300 caracteres"),
});

/* ───────────── Turnos de caja ───────────── */

/** Efectivo en una moneda: fondo inicial, lo esperado o lo contado. */
export const cashCountSchema = z.object({ currency: z.enum(CURRENCY_CODES), amountMinor });
export type CashCount = z.infer<typeof cashCountSchema>;
const cashCounts = z
  .array(cashCountSchema)
  .max(8)
  .refine((list) => new Set(list.map((c) => c.currency)).size === list.length, "Hay una moneda repetida");

export const CASH_SESSION_STATUSES = ["abierta", "cerrada"] as const;
export type CashSessionStatus = (typeof CASH_SESSION_STATUSES)[number];

export const CASH_MOVEMENT_KINDS = ["ingreso", "egreso"] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export const CASH_MOVEMENT_LABELS: Record<CashMovementKind, string> = { ingreso: "Ingreso de efectivo", egreso: "Retiro de efectivo" };

export const openSessionInput = z.object({ opening: cashCounts.default([]) });
export const closeSessionInput = z.object({
  /** Turno a cerrar. Si no se envía, el propio. */
  id: z.uuid().optional(),
  counted: cashCounts,
  notes: shortText(500),
});
export const cashMovementInput = z.object({
  kind: z.enum(CASH_MOVEMENT_KINDS),
  currency: z.enum(CURRENCY_CODES),
  amountMinor: amountMinor.min(1, "Escribe el importe"),
  reason: z.string().trim().min(3, "Escribe el motivo").max(160, "Máximo 160 caracteres"),
});
