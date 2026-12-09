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
  /** La clínica atiende solicitudes de ambulancia enviadas desde la app. */
  ambulance: z.boolean().default(false),
  /** La clínica ofrece sus planes de salud en la app. */
  plans: z.boolean().default(false),
});

const portalBenefit = z.object({ name: z.string().max(200), detail: z.string().max(200), afterMonths: z.number().int(), notes: z.string().max(300).default("") });
/** Un plan de salud que la clínica ofrece. */
export const portalPlan = z.object({ id, name: z.string().max(200), description: z.string().max(800).default(""), price: z.string().max(60), benefits: z.array(portalBenefit).max(60) });
/** El plan de un paciente y qué tiene habilitado hoy. */
export const portalMembership = z.object({
  planId: id,
  planName: z.string().max(200),
  status: z.enum(["solicitada", "activa", "vencida"]),
  monthsPaid: z.number().int(),
  /** Último día cubierto por lo pagado (AAAA-MM-DD). */
  paidThrough: z.string().max(10).nullable(),
  benefits: z.array(portalBenefit.extend({ unlocked: z.boolean() })).max(60),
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

/** Sala de videollamada de una cita virtual. Solo entran el paciente de la cita y quien tenga la clave. */
export const portalRoom = z.object({
  appointmentId: id,
  patientId: id,
  /** Hash SHA-256 de la clave del profesional; la clave en claro no sale de la clínica. */
  keyHash: z.string().length(64),
  doctorName: z.string().max(200),
  startsAt: iso,
  /** La sala abre un rato antes de la cita y cierra un rato después. */
  opensAt: iso,
  closesAt: iso,
});
export type PortalRoom = z.infer<typeof portalRoom>;

export const portalLabOrder = z.object({
  id,
  number: z.number().int(),
  resultedAt: iso,
  notes: z.string().max(2000).default(""),
  items: z
    .array(z.object({ name: z.string().max(200), result: z.string().max(400), unit: z.string().max(60), reference: z.string().max(400), flag: z.string().max(20).nullable() }))
    .max(200),
});

/** Algo que la clínica le pide al paciente firmar o aprobar desde la app. */
export const PORTAL_APPROVAL_KINDS = ["consentimiento", "cobro"] as const;
export type PortalApprovalKind = (typeof PORTAL_APPROVAL_KINDS)[number];
export const portalApproval = z.object({
  id,
  kind: z.enum(PORTAL_APPROVAL_KINDS),
  /** Número del documento o del recibo. */
  number: z.number().int(),
  title: z.string().max(200),
  /** Texto completo del consentimiento; vacío en los cobros. */
  body: z.string().max(9000).default(""),
  /** Quién lo emitió. */
  by: z.string().max(200).default(""),
  requestedAt: iso,
  /** Huella de lo que se le muestra al paciente: lo que firma es exactamente esto. */
  hash: z.string().length(64),
  status: z.enum(["pendiente", "aprobado", "rechazado"]),
  respondedAt: iso.nullable().default(null),
  /** Detalle del cobro, con los importes ya escritos en la moneda de la clínica. */
  charge: z
    .object({
      total: z.string().max(60),
      paid: z.string().max(60),
      balance: z.string().max(60),
      items: z.array(z.object({ description: z.string().max(300), quantity: z.number().int(), total: z.string().max(60) })).max(200),
    })
    .nullable()
    .default(null),
});
export type PortalApproval = z.infer<typeof portalApproval>;

/** Todo lo que un paciente con la app activa puede ver. Se sube completo cada vez. */
export const portalPatient = z.object({
  patientId: id,
  firstName: z.string().max(120),
  lastName: z.string().max(120),
  document: z.string().max(60),
  recordNumber: z.number().int(),
  /** Correo registrado en la clínica, para recuperar el acceso. */
  email: z.string().max(200).default(""),
  /** Secreto con el que la app genera el código de identidad que recepción comprueba. */
  checkinSecret: z.string().max(64),
  appointments: z.array(portalAppointment).max(200),
  labOrders: z.array(portalLabOrder).max(200),
  approvals: z.array(portalApproval).max(100).default([]),
  membership: portalMembership.nullable().default(null),
  /** Solicitudes de ambulancia de las últimas horas y si la clínica ya las atendió. */
  emergencies: z.array(z.object({ id, requestedAt: iso, receivedAt: iso, attendedAt: iso.nullable() })).max(20).default([]),
});

/** Invitación para que un paciente cree su cuenta: se le entrega un código en persona. */
export const portalInvite = z.object({
  patientId: id,
  /** Documento sin puntos ni guiones, en mayúsculas: lo que el paciente escribe para identificarse. */
  document: z.string().max(40),
  /** Hash SHA-256 del código de activación; el código en claro nunca sale de la clínica. */
  codeHash: z.string().length(64),
  expiresAt: iso,
  /** Correo que el paciente dejó en la clínica: con él puede crear su cuenta sin el código. */
  email: z.string().max(200).default(""),
});

/* Lo que el paciente pide desde la app y la clínica ejecuta. */
export const PORTAL_ACTION_TYPES = ["appointment.request", "appointment.confirm", "appointment.cancel", "approval.accept", "approval.decline", "ambulance.request", "plan.request"] as const;
export type PortalActionType = (typeof PORTAL_ACTION_TYPES)[number];

export const appointmentRequestPayload = z.object({
  doctorId: id,
  startsAt: iso,
  minutes: z.number().int().min(5).max(480),
  modality: z.enum(APPOINTMENT_MODALITIES),
  reason: z.string().trim().max(200).default(""),
  /** Cómo la quiere pagar: por su cuenta o con su plan de salud. */
  coverage: z.enum(["particular", "plan"]).default("particular"),
});
export const planRequestPayload = z.object({ planId: id });
export const appointmentRefPayload = z.object({ appointmentId: id });

/** Solicitud de ambulancia. La ubicación puede faltar si el teléfono no la entrega: entonces va la dirección escrita. */
export const ambulanceRequestPayload = z
  .object({
    lat: z.number().min(-90).max(90).nullable().default(null),
    lng: z.number().min(-180).max(180).nullable().default(null),
    /** Margen de error de la ubicación, en metros. */
    accuracy: z.number().min(0).max(1_000_000).nullable().default(null),
    address: z.string().trim().max(300).default(""),
    note: z.string().trim().max(300).default(""),
    phone: z.string().trim().max(40).default(""),
  })
  .refine((p) => (p.lat !== null && p.lng !== null) || p.address.length >= 5, { path: ["address"], message: "Activa la ubicación o escribe dónde estás" });

/** Tamaño máximo de la firma dibujada (imagen PNG en texto). */
export const MAX_SIGNATURE_CHARS = 200_000;
export const approvalAcceptPayload = z.object({
  approvalId: id,
  /** La huella que la app mostró: si el documento cambió, la firma no vale. */
  hash: z.string().length(64),
  signerName: z.string().trim().min(5, "Escribe tu nombre completo").max(120),
  signature: z
    .string()
    .max(MAX_SIGNATURE_CHARS, "La firma es demasiado grande")
    .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "La firma no es válida")
    .nullable()
    .default(null),
});
export const approvalDeclinePayload = z.object({ approvalId: id, reason: z.string().trim().max(300).default("") });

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
  rooms: z.array(portalRoom).max(5000).default([]),
  plans: z.array(portalPlan).max(50).default([]),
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
  /** Atender solicitudes de ambulancia enviadas desde la app. */
  ambulance: z.boolean().default(false),
  /** Ofrecer los planes de salud de la clínica en la app. */
  plans: z.boolean().default(false),
  /** Dar acceso a la app a cada paciente nuevo en el momento de registrarlo. */
  autoInvite: z.boolean().default(true),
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
