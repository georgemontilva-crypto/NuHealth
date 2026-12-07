import { z } from "zod";

export const LAB_ORDER_STATUSES = ["solicitada", "lista", "anulada"] as const;
export type LabOrderStatus = (typeof LAB_ORDER_STATUSES)[number];
export const LAB_ORDER_STATUS_LABELS: Record<LabOrderStatus, string> = { solicitada: "Pendiente", lista: "Lista", anulada: "Anulada" };

/** Cómo quedó un resultado respecto a su valor de referencia. */
export const LAB_FLAGS = ["normal", "alto", "bajo", "anormal"] as const;
export type LabFlag = (typeof LAB_FLAGS)[number];
export const LAB_FLAG_LABELS: Record<LabFlag, string> = { normal: "Normal", alto: "Alto", bajo: "Bajo", anormal: "Anormal" };

const text = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).default("");

export const labTestInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(2, "Escribe el nombre del examen").max(120, "Máximo 120 caracteres"),
  /** Unidad del resultado: "mg/dL". */
  unit: text(30),
  /** Valores de referencia, como texto: "70 – 100". */
  reference: text(120),
  active: z.boolean().default(true),
});

export const labOrderInput = z.object({
  patientId: z.uuid("Elige un paciente"),
  consultationId: z.uuid().optional(),
  items: z
    .array(
      z.object({
        /** Examen del catálogo; null si se escribió a mano. */
        testId: z.uuid().nullable().default(null),
        name: z.string().trim().min(2, "Escribe el nombre del examen").max(120, "Máximo 120 caracteres"),
      }),
    )
    .min(1, "Elige al menos un examen")
    .max(40, "Máximo 40 exámenes por orden"),
  /** Indicación o dato clínico para el laboratorio. */
  notes: text(500),
});

export const labResultsInput = z.object({
  id: z.uuid(),
  results: z
    .array(
      z.object({
        itemId: z.uuid(),
        result: text(200),
        flag: z.enum(LAB_FLAGS).nullable().default(null),
      }),
    )
    .max(40),
  /** Observaciones del laboratorio. */
  labNotes: text(1000),
});

export const voidLabOrderInput = z.object({
  id: z.uuid(),
  reason: z.string().trim().min(5, "Explica el motivo de la anulación").max(300, "Máximo 300 caracteres"),
});
