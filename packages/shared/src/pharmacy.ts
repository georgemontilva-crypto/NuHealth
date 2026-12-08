import { z } from "zod";

export const STOCK_MOVEMENT_KINDS = ["entrada", "salida", "ajuste"] as const;
export type StockMovementKind = (typeof STOCK_MOVEMENT_KINDS)[number];
export const STOCK_MOVEMENT_LABELS: Record<StockMovementKind, string> = { entrada: "Entrada", salida: "Despacho", ajuste: "Ajuste" };

/** Días de antelación con los que se avisa de un vencimiento. */
export const EXPIRY_WARNING_DAYS = 60;

const text = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).default("");
const quantity = z.number("Escribe la cantidad").int("La cantidad debe ser un número entero").min(1, "La cantidad mínima es 1").max(1_000_000, "Cantidad demasiado grande");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida");

export const productInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "Escribe el nombre del producto").max(120, "Máximo 120 caracteres"),
  /** Concentración y presentación: "500 mg, caja x 10 tabletas". */
  presentation: text(120),
  /** Precio por unidad en la moneda principal de la caja; 0 si no se vende. */
  priceMinor: z.number().int().min(0).max(9_000_000_000_000).default(0),
  /** Por debajo de esta existencia se avisa. */
  minStock: z.number().int().min(0, "Mínimo 0").max(1_000_000).default(0),
  active: z.boolean().default(true),
});

export const stockEntryInput = z.object({
  productId: z.uuid(),
  quantity,
  lot: text(40),
  expiresOn: isoDate.nullable().default(null),
  note: text(160),
});

export const stockAdjustInput = z.object({
  lotId: z.uuid(),
  /** Existencia real contada de ese lote. */
  quantity: z.number("Escribe la cantidad").int().min(0, "No puede ser negativa").max(1_000_000),
  reason: z.string().trim().min(3, "Escribe el motivo del ajuste").max(160, "Máximo 160 caracteres"),
});

export const dispenseInput = z.object({
  patientId: z.uuid().nullable().default(null),
  consultationId: z.uuid().optional(),
  items: z
    .array(z.object({ productId: z.uuid("Elige el producto"), quantity }))
    .min(1, "Agrega al menos un producto")
    .max(30, "Máximo 30 productos por despacho")
    .refine((list) => new Set(list.map((i) => i.productId)).size === list.length, "Hay un producto repetido: suma las cantidades en una sola línea"),
  notes: text(300),
  /** Deja un cobro pendiente en Caja por lo despachado (hace falta paciente y caja configurada). */
  createCharge: z.boolean().default(false),
  /** Quien despacha confirma que vio la alerta de alergia y despacha igual. */
  acknowledgeAllergies: z.boolean().default(false),
});
