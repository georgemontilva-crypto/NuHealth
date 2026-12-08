import { z } from "zod";

/**
 * Contrato entre el sistema de la clínica (NuHealth) y la app del paciente.
 *
 * La clínica nunca se expone a internet. Es ella la que, cuando tiene conexión, llama al servicio
 * de la app en la nube: en una sola llamada sube lo que cada paciente puede ver y baja lo que los
 * pacientes pidieron desde la app. Si no hay internet, la clínica sigue trabajando y la app se
 * pone al día en la siguiente llamada.
 */
export const PORTAL_PROTOCOL = 1;

export const APPOINTMENT_MODALITIES = ["presencial", "virtual"] as const;
export type AppointmentModality = (typeof APPOINTMENT_MODALITIES)[number];
export const APPOINTMENT_MODALITY_LABELS: Record<AppointmentModality, string> = { presencial: "Presencial", virtual: "Virtual (telemedicina)" };

const iso = z.string().datetime({ offset: true });
const id = z.uuid();

/** Datos de la clínica que la app muestra. */
export const portalClinic = z.object({
  name: z.string().max(200),
  phone: z.string().max(60).default(""),
  address: z.string().max(400).default(""),
  /** Teléfono al que llama el botón de emergencia. */
  emergencyPhone: z.string().max(60).default(""),
});

/** Un horario libre que la app puede ofrecer. */
export const portalSlot = z.object({ doctorId: id, startsAt: iso, minutes: z.number().int().min(5).max(480) });

export const portalBooking = z.object({
  enabled: z.boolean(),
  allowVirtual: z.boolean(),
  doctors: z.array(z.object({ id, name: z.string().max(200), specialty: z.string().max(200).default("") })).max(200),
  slots: z.array(portalSlot).max(20_000),
});

export const portalAppointment = z.object({
  id,
  startsAt: iso,
  minutes: z.number().int(),
  doctorName: z.string().max(200),
  status: z.string().max(30),
  modality: z.enum(APPOINTMENT_MODALITIES),
  reason: z.string().max(300).default(""),
});

export const portalLabOrder = z.object({
  id,
  number: z.number().int(),
  resultedAt: iso,
  notes: z.string().max(2000).default(""),
  items: z
    .array(z.object({ name: z.string().max(200), result: z.string().max(400), unit: z.string().max(60), reference: z.string().max(400), flag: z.string().max(20).nullable() }))
    .max(200),
});

/** Todo lo que un paciente con la app activa puede ver. Se sube completo cada vez. */
export const portalPatient = z.object({
  patientId: id,
  firstName: z.string().max(120),
  lastName: z.string().max(120),
  document: z.string().max(60),
  recordNumber: z.number().int(),
  /** Secreto con el que la app genera el código de identidad que recepción comprueba. */
  checkinSecret: z.string().max(64),
  appointments: z.array(portalAppointment).max(200),
  labOrders: z.array(portalLabOrder).max(200),
});

/** Invitación para que un paciente cree su cuenta: se le entrega un código en persona. */
export const portalInvite = z.object({
  patientId: id,
  /** Documento sin puntos ni guiones, en mayúsculas: lo que el paciente escribe para identificarse. */
  document: z.string().max(40),
  /** Hash SHA-256 del código de activación; el código en claro nunca sale de la clínica. */
  codeHash: z.string().length(64),
  expiresAt: iso,
});

/* Lo que el paciente pide desde la app y la clínica ejecuta. */
export const PORTAL_ACTION_TYPES = ["appointment.request", "appointment.confirm", "appointment.cancel"] as const;
export type PortalActionType = (typeof PORTAL_ACTION_TYPES)[number];

export const appointmentRequestPayload = z.object({
  doctorId: id,
  startsAt: iso,
  minutes: z.number().int().min(5).max(480),
  modality: z.enum(APPOINTMENT_MODALITIES),
  reason: z.string().trim().max(200).default(""),
});
export const appointmentRefPayload = z.object({ appointmentId: id });

export const portalAction = z.object({
  id,
  patientId: id,
  type: z.enum(PORTAL_ACTION_TYPES),
  payload: z.record(z.string(), z.unknown()),
  createdAt: iso,
});
export type PortalAction = z.infer<typeof portalAction>;

/** Cómo le fue a algo que el paciente pidió. */
export const portalActionResult = z.object({ actionId: id, ok: z.boolean(), message: z.string().max(300) });

export const portalSyncRequest = z.object({
  protocol: z.literal(PORTAL_PROTOCOL),
  clinic: portalClinic,
  booking: portalBooking,
  invites: z.array(portalInvite).max(5000),
  patients: z.array(portalPatient).max(5000),
  /** Pacientes a los que la clínica les quitó el acceso: su cuenta deja de funcionar. */
  revoked: z.array(id).max(5000),
  results: z.array(portalActionResult).max(5000),
});
export type PortalSyncRequest = z.infer<typeof portalSyncRequest>;

export const portalSyncResponse = z.object({
  protocol: z.literal(PORTAL_PROTOCOL),
  /** Lo pedido por los pacientes que la clínica todavía no ha respondido. */
  actions: z.array(portalAction),
  /** Pacientes que ya crearon su cuenta con el código de activación. */
  activated: z.array(id),
});
export type PortalSyncResponse = z.infer<typeof portalSyncResponse>;

/** Documento como lo compara la app: sin signos y en mayúsculas ("V-12.345.678" → "V12345678"). */
export function normalizeDocument(docType: string | null | undefined, docNumber: string | null | undefined): string {
  return `${docType ?? ""}${docNumber ?? ""}`.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/* Configuración de la app del paciente dentro de NuHealth. */
export const portalSettingsInput = z.object({
  enabled: z.boolean(),
  /** Dirección del servicio de la app, por ejemplo https://pacientes.miclinica.com */
  url: z
    .string()
    .trim()
    .max(300)
    .refine((value) => value === "" || /^https?:\/\/[^\s/]+/i.test(value), "Escribe la dirección completa, empezando por https://"),
  /** Clave de enlace. Vacía = conservar la que ya está guardada. */
  key: z.string().trim().max(200).default(""),
  emergencyPhone: z.string().trim().max(60).default(""),
  booking: z.object({
    enabled: z.boolean(),
    allowVirtual: z.boolean(),
    /** Días de la semana en que se ofrecen citas por la app: 0 domingo … 6 sábado. */
    days: z.array(z.number().int().min(0).max(6)).max(7),
    from: z.string().regex(/^\d{2}:\d{2}$/, "Hora inválida"),
    to: z.string().regex(/^\d{2}:\d{2}$/, "Hora inválida"),
    slotMinutes: z.number().int().min(10).max(120),
    daysAhead: z.number().int().min(1).max(60),
  }),
});
export type PortalSettingsInput = z.infer<typeof portalSettingsInput>;

export const DEFAULT_PORTAL_BOOKING: PortalSettingsInput["booking"] = { enabled: true, allowVirtual: true, days: [1, 2, 3, 4, 5], from: "08:00", to: "16:00", slotMinutes: 30, daysAhead: 14 };
