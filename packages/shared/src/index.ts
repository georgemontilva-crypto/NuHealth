import { z } from "zod";

export * from "./money";
export * from "./countries";
export * from "./lab";
export * from "./pharmacy";
export * from "./allergies";
export * from "./documents";
export * from "./portal";
export * from "./plans";
import { COUNTRY_CODES } from "./countries";

/* ───────────── Roles y permisos ───────────── */

export const ROLES = [
  "admin",
  "medico",
  "enfermeria",
  "recepcion",
  "caja",
  "laboratorio",
  "farmacia",
  "auditor",
] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  admin: "Administrador",
  medico: "Médico",
  enfermeria: "Enfermería",
  recepcion: "Recepción",
  caja: "Caja",
  laboratorio: "Laboratorio",
  farmacia: "Farmacia",
  auditor: "Auditor",
};

export const PERMISSIONS = [
  "clinic.manage",
  "users.manage",
  "audit.view",
  "patients.view",
  "patients.edit",
  "backups.manage",
  "license.manage",
  "agenda.view",
  "agenda.edit",
  "records.view",
  "records.edit",
  "billing.view",
  "billing.charge",
  "billing.manage",
  "lab.view",
  "lab.request",
  "lab.result",
  "lab.manage",
  "pharmacy.view",
  "pharmacy.dispense",
  "pharmacy.manage",
  "inpatient.view",
  "inpatient.note",
  "inpatient.admit",
  "inpatient.manage",
  "documents.view",
  "documents.add",
  "reports.view",
  "portal.invite",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  // Hospitalización: el médico ingresa, evoluciona, indica y egresa; enfermería ve el censo y escribe sus notas;
  // recepción ve qué camas están ocupadas (sin las notas clínicas). Configurar camas es de administración.
  medico: ["patients.view", "patients.edit", "agenda.view", "agenda.edit", "records.view", "records.edit", "lab.view", "lab.request", "pharmacy.view", "inpatient.view", "inpatient.note", "inpatient.admit", "documents.view", "documents.add", "portal.invite"],
  // Enfermería consulta la historia pero no escribe ni firma consultas.
  enfermeria: ["patients.view", "patients.edit", "agenda.view", "agenda.edit", "records.view", "lab.view", "inpatient.view", "inpatient.note", "documents.view", "documents.add", "portal.invite"],
  // Cobrar incluye registrar pagos y actualizar la tasa del día; configurar monedas, precios y anular es de administración.
  // Recepción registra órdenes de laboratorio (pacientes que llegan con una indicación), pero no ve resultados de la historia.
  recepcion: ["patients.view", "patients.edit", "agenda.view", "agenda.edit", "billing.view", "billing.charge", "lab.view", "lab.request", "inpatient.view", "documents.view", "documents.add", "portal.invite"],
  caja: ["patients.view", "agenda.view", "billing.view", "billing.charge"],
  laboratorio: ["patients.view", "lab.view", "lab.request", "lab.result", "lab.manage"],
  farmacia: ["patients.view", "pharmacy.view", "pharmacy.dispense", "pharmacy.manage"],
  auditor: ["audit.view", "patients.view", "agenda.view", "billing.view", "pharmacy.view", "inpatient.view", "documents.view", "reports.view"],
};

export function can(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/* ───────────── Validaciones comunes ───────────── */

const optionalText = (max: number) => z.string().trim().max(max, `Máximo ${max} caracteres`).default("");

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Mínimo 3 caracteres")
  .max(32, "Máximo 32 caracteres")
  .regex(/^[a-z0-9._-]+$/, "Solo letras, números, punto, guion y guion bajo");

export const passwordSchema = z
  .string()
  .min(10, "Mínimo 10 caracteres")
  .max(128, "Máximo 128 caracteres")
  .regex(/[A-Za-zÁÉÍÓÚáéíóúÑñ]/, "Debe incluir al menos una letra")
  .regex(/[0-9]/, "Debe incluir al menos un número");

const PARTICLES = new Set(["de", "del", "la", "las", "los", "y", "da", "do", "dos", "van", "von"]);

/**
 * Pone mayúscula inicial a las palabras escritas todo en minúsculas ("jorge torres" → "Jorge Torres").
 * No toca las que ya traen mayúsculas ni las partículas ("María de la Cruz").
 */
export function tidyName(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word, i) => {
      if (word !== word.toLowerCase()) return word;
      if (i > 0 && PARTICLES.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

export const fullNameSchema = z.string().trim().min(3, "Escribe el nombre completo").max(120).transform(tidyName);

/* ───────────── Configuración inicial y sesión ───────────── */

export const setupInput = z.object({
  clinicName: z.string().trim().min(2, "Escribe el nombre de la clínica").max(120),
  fullName: fullNameSchema,
  username: usernameSchema,
  password: passwordSchema,
  /** Código de instalación: se pide cuando la configuración se hace desde otro equipo que no es el servidor. */
  setupCode: z.string().trim().max(20).optional(),
});
export type SetupInput = z.infer<typeof setupInput>;

export const loginInput = z.object({
  username: z.string().trim().toLowerCase().min(1, "Escribe tu usuario").max(64),
  password: z.string().min(1, "Escribe tu contraseña").max(128),
  /** Código de 6 dígitos de la app de autenticación, o un código de recuperación. Solo si la cuenta tiene segundo factor. */
  code: z.string().trim().max(20).optional(),
});

/** Código del segundo factor para confirmar una acción delicada. */
export const secondFactorCode = z.string().trim().max(20).optional();

export const changePasswordInput = z.object({
  current: z.string().min(1, "Escribe tu contraseña actual").max(128),
  next: passwordSchema,
});

/* ───────────── Usuarios ───────────── */

export const userCreateInput = z.object({
  fullName: fullNameSchema,
  username: usernameSchema,
  role: z.enum(ROLES),
  password: passwordSchema,
  /** Atiende pacientes: aparece como profesional en la agenda. Por defecto, sí para el rol médico. */
  attends: z.boolean().optional(),
  specialty: optionalText(80),
  /** Matrícula profesional que sale en el récipe (por ejemplo "MPPS 123456 · CMZ 7890"). */
  professionalId: optionalText(80),
});

export const userUpdateInput = z.object({
  id: z.uuid(),
  fullName: fullNameSchema.optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
  attends: z.boolean().optional(),
  specialty: z.string().trim().max(80).optional(),
  professionalId: z.string().trim().max(80).optional(),
});

export const userResetPasswordInput = z.object({
  id: z.uuid(),
  password: passwordSchema,
});

/* ───────────── Historia clínica ───────────── */

export const CONSULTATION_STATUSES = ["borrador", "firmada"] as const;
export type ConsultationStatus = (typeof CONSULTATION_STATUSES)[number];
export const CONSULTATION_STATUS_LABELS: Record<ConsultationStatus, string> = { borrador: "Borrador", firmada: "Firmada" };

export const DIAGNOSIS_KINDS = ["presuntivo", "definitivo"] as const;
export type DiagnosisKind = (typeof DIAGNOSIS_KINDS)[number];
export const DIAGNOSIS_KIND_LABELS: Record<DiagnosisKind, string> = { presuntivo: "Presuntivo", definitivo: "Definitivo" };

const vital = (min: number, max: number, what: string) =>
  z.number(`${what}: escribe un número`).min(min, `${what}: mínimo ${min}`).max(max, `${what}: máximo ${max}`).nullable().default(null);

/** Signos vitales. Todos son opcionales; los rangos solo descartan errores de tipeo. */
export const vitalsSchema = z.object({
  systolic: vital(40, 300, "Tensión sistólica"),
  diastolic: vital(20, 200, "Tensión diastólica"),
  heartRate: vital(20, 300, "Frecuencia cardíaca"),
  respRate: vital(4, 90, "Frecuencia respiratoria"),
  temperature: vital(30, 45, "Temperatura"),
  spo2: vital(40, 100, "Saturación"),
  weightKg: vital(0.3, 400, "Peso"),
  heightCm: vital(20, 250, "Talla"),
});
export type Vitals = z.infer<typeof vitalsSchema>;
export const EMPTY_VITALS: Vitals = {
  systolic: null,
  diastolic: null,
  heartRate: null,
  respRate: null,
  temperature: null,
  spo2: null,
  weightKg: null,
  heightCm: null,
};

/** Índice de masa corporal, o null si falta el peso o la talla. */
export function bmi(weightKg: number | null, heightCm: number | null): number | null {
  if (!weightKg || !heightCm) return null;
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}

/** Código CIE-10 con su punto: "E119" → "E11.9"; "J00" queda igual. */
export function formatCie10(code: string): string {
  const plain = code.trim().toUpperCase().replace(/\./g, "");
  return plain.length > 3 ? `${plain.slice(0, 3)}.${plain.slice(3)}` : plain;
}

export const diagnosisSchema = z.object({
  /** Código CIE-10, opcional. */
  code: z.string().trim().toUpperCase().max(10, "Máximo 10 caracteres").default(""),
  text: z.string().trim().min(2, "Escribe el diagnóstico").max(200, "Máximo 200 caracteres"),
  kind: z.enum(DIAGNOSIS_KINDS).default("presuntivo"),
});
export type Diagnosis = z.infer<typeof diagnosisSchema>;

export const prescriptionItemSchema = z.object({
  drug: z.string().trim().min(2, "Escribe el medicamento").max(120, "Máximo 120 caracteres"),
  /** Presentación y cantidad: "500 mg, 21 tabletas". */
  presentation: optionalText(120),
  /** Cómo tomarlo: "1 tableta cada 8 horas por 7 días". */
  instructions: optionalText(300),
});
export type PrescriptionItem = z.infer<typeof prescriptionItemSchema>;

export const consultationInput = z.object({
  reason: optionalText(500),
  illness: optionalText(6000),
  exam: optionalText(6000),
  vitals: vitalsSchema.default(EMPTY_VITALS),
  diagnoses: z.array(diagnosisSchema).max(12, "Máximo 12 diagnósticos").default([]),
  plan: optionalText(6000),
  prescription: z.array(prescriptionItemSchema).max(20, "Máximo 20 medicamentos").default([]),
  indications: optionalText(3000),
});
export type ConsultationInput = z.infer<typeof consultationInput>;

export const addendumInput = z.object({
  id: z.uuid(),
  text: z.string().trim().min(3, "Escribe la nota").max(4000, "Máximo 4000 caracteres"),
});

/* ───────────── Hospitalización ───────────── */

export const ADMISSION_STATUSES = ["activa", "egresada"] as const;
export type AdmissionStatus = (typeof ADMISSION_STATUSES)[number];
export const ADMISSION_STATUS_LABELS: Record<AdmissionStatus, string> = { activa: "Hospitalizado", egresada: "Egresado" };

export const DISCHARGE_KINDS = ["alta", "traslado", "voluntario", "fallecimiento"] as const;
export type DischargeKind = (typeof DISCHARGE_KINDS)[number];
export const DISCHARGE_KIND_LABELS: Record<DischargeKind, string> = {
  alta: "Alta médica",
  traslado: "Traslado a otro centro",
  voluntario: "Egreso contra opinión médica",
  fallecimiento: "Fallecimiento",
};

/** "movimiento" lo escribe el sistema al cambiar de cama; las demás las escribe el personal. */
export const INPATIENT_NOTE_KINDS = ["evolucion", "indicacion", "enfermeria", "movimiento"] as const;
export type InpatientNoteKind = (typeof INPATIENT_NOTE_KINDS)[number];
export const INPATIENT_NOTE_KIND_LABELS: Record<InpatientNoteKind, string> = {
  evolucion: "Evolución médica",
  indicacion: "Indicaciones",
  enfermeria: "Nota de enfermería",
  movimiento: "Cambio de cama",
};
/** Notas que solo escribe quien puede ingresar y egresar (el médico). */
export const MEDICAL_NOTE_KINDS: readonly InpatientNoteKind[] = ["evolucion", "indicacion"];

export const bedInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Escribe el nombre de la cama").max(40, "Máximo 40 caracteres"),
  /** Área, piso o habitación: agrupa las camas en el censo. */
  area: optionalText(60),
  active: z.boolean().default(true),
});

export const admissionInput = z.object({
  patientId: z.uuid("Elige al paciente"),
  bedId: z.uuid("Elige la cama"),
  doctorId: z.uuid("Elige al médico tratante"),
  reason: z.string().trim().min(3, "Escribe el motivo del ingreso").max(500, "Máximo 500 caracteres"),
  diagnosis: optionalText(300),
});
export type AdmissionInput = z.infer<typeof admissionInput>;

export const inpatientNoteInput = z.object({
  admissionId: z.uuid(),
  kind: z.enum(["evolucion", "indicacion", "enfermeria"]),
  text: z.string().trim().min(3, "Escribe la nota").max(6000, "Máximo 6000 caracteres"),
  /** Signos vitales tomados con la nota, opcionales. */
  vitals: vitalsSchema.nullable().default(null),
});

export const moveBedInput = z.object({ admissionId: z.uuid(), bedId: z.uuid("Elige la cama") });

export const dischargeInput = z.object({
  admissionId: z.uuid(),
  kind: z.enum(DISCHARGE_KINDS),
  summary: z.string().trim().min(3, "Escribe el resumen de egreso").max(6000, "Máximo 6000 caracteres"),
});

export const admissionChargeInput = z.object({
  admissionId: z.uuid(),
  items: z
    .array(z.object({ serviceId: z.uuid(), quantity: z.number().int().min(1, "Mínimo 1").max(999, "Máximo 999") }))
    .min(1, "Agrega al menos un servicio")
    .max(30, "Máximo 30 servicios"),
});

/* Medicamentos indicados en hospitalización y su administración. */

export const MEDICATION_ROUTES = ["oral", "intravenosa", "intramuscular", "subcutanea", "inhalada", "topica", "sublingual", "rectal", "oftalmica", "otra"] as const;
export type MedicationRoute = (typeof MEDICATION_ROUTES)[number];
export const MEDICATION_ROUTE_LABELS: Record<MedicationRoute, string> = {
  oral: "Vía oral",
  intravenosa: "Intravenosa",
  intramuscular: "Intramuscular",
  subcutanea: "Subcutánea",
  inhalada: "Inhalada",
  topica: "Tópica",
  sublingual: "Sublingual",
  rectal: "Rectal",
  oftalmica: "Oftálmica",
  otra: "Otra vía",
};

export const MEDICATION_ORDER_STATUSES = ["activa", "suspendida"] as const;
export type MedicationOrderStatus = (typeof MEDICATION_ORDER_STATUSES)[number];

export const ADMINISTRATION_STATUSES = ["administrada", "omitida"] as const;
export type AdministrationStatus = (typeof ADMINISTRATION_STATUSES)[number];
export const ADMINISTRATION_STATUS_LABELS: Record<AdministrationStatus, string> = { administrada: "Administrada", omitida: "No administrada" };

export const medicationOrderInput = z.object({
  admissionId: z.uuid(),
  drug: z.string().trim().min(2, "Escribe el medicamento").max(120, "Máximo 120 caracteres"),
  dose: z.string().trim().min(1, "Escribe la dosis").max(80, "Máximo 80 caracteres"),
  route: z.enum(MEDICATION_ROUTES),
  /** Cada cuántas horas. Sin valor: dosis única o según necesidad. */
  everyHours: z.number().int().min(1, "Mínimo cada 1 hora").max(168, "Máximo cada 168 horas").nullable().default(null),
  instructions: optionalText(300),
  /** Quien indica confirma que vio la alerta de alergia y mantiene la indicación. */
  acknowledgeAllergies: z.boolean().default(false),
});

export const stopMedicationInput = z.object({
  orderId: z.uuid(),
  reason: z.string().trim().min(3, "Escribe el motivo").max(200, "Máximo 200 caracteres"),
});

export const administrationInput = z
  .object({
    orderId: z.uuid(),
    status: z.enum(ADMINISTRATION_STATUSES),
    note: optionalText(300),
  })
  .refine((a) => a.status === "administrada" || a.note.length >= 3, { path: ["note"], message: "Escribe por qué no se administró" });

/** Cuándo toca la próxima dosis de una indicación con horario, o null si no lo tiene. */
export function nextDoseAt(everyHours: number | null, lastGivenAt: Date | null, orderedAt: Date): Date | null {
  if (!everyHours) return null;
  return lastGivenAt ? new Date(lastGivenAt.getTime() + everyHours * 3_600_000) : orderedAt;
}

/** Días de estancia: el día del ingreso cuenta como el primero. */
export function stayDays(admittedAt: Date, until: Date = new Date()): number {
  return Math.max(1, Math.ceil((until.getTime() - admittedAt.getTime()) / 86_400_000));
}

/* ───────────── Clínica ───────────── */

export const clinicInput = z.object({
  name: z.string().trim().min(2, "Escribe el nombre de la clínica").max(120),
  taxId: optionalText(20),
  phone: optionalText(40),
  address: optionalText(240),
  /** País: decide el nombre de la identificación fiscal y los métodos de pago de la caja. Si no se envía, no cambia. */
  country: z.enum(COUNTRY_CODES).optional(),
});

/* ───────────── Pacientes ───────────── */

export const DOC_TYPES = ["V", "E", "P", "SD"] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const DOC_TYPE_LABELS: Record<DocType, string> = {
  V: "Cédula V",
  E: "Cédula E",
  P: "Pasaporte",
  SD: "Sin documento",
};

export const SEXES = ["F", "M", "X"] as const;
export type Sex = (typeof SEXES)[number];
export const SEX_LABELS: Record<Sex, string> = {
  F: "Femenino",
  M: "Masculino",
  X: "Otro",
};

export const patientInput = z
  .object({
    docType: z.enum(DOC_TYPES),
    docNumber: optionalText(20),
    firstName: z.string().trim().min(1, "Escribe el nombre").max(80).transform(tidyName),
    lastName: z.string().trim().min(1, "Escribe el apellido").max(80).transform(tidyName),
    birthDate: z
      .string()
      .trim()
      .regex(/^(\d{4}-\d{2}-\d{2})?$/, "Fecha inválida")
      .default(""),
    sex: z.enum(SEXES).nullable().default(null),
    phone: optionalText(40),
    email: z.union([z.literal(""), z.email("Correo inválido")]).default(""),
    address: optionalText(240),
    allergies: optionalText(1000),
    background: optionalText(4000),
    guardianName: optionalText(120),
    guardianDoc: optionalText(20),
  })
  .refine((p) => p.docType === "SD" || p.docNumber.length > 0, {
    path: ["docNumber"],
    message: "Escribe el número de documento",
  })
  .refine((p) => !p.birthDate || p.birthDate <= new Date().toISOString().slice(0, 10), {
    path: ["birthDate"],
    message: "La fecha de nacimiento no puede ser futura",
  });
export type PatientInput = z.infer<typeof patientInput>;
export type PatientFormValues = z.input<typeof patientInput>;

/* ───────────── Agenda ───────────── */

export const APPOINTMENT_STATUSES = ["programada", "confirmada", "en_espera", "atendida", "no_asistio", "cancelada"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
export const APPOINTMENT_STATUS_LABELS: Record<AppointmentStatus, string> = {
  programada: "Programada",
  confirmada: "Confirmada",
  en_espera: "En espera",
  atendida: "Atendida",
  no_asistio: "No asistió",
  cancelada: "Cancelada",
};
/** Estados que ocupan el horario del profesional. */
export const BUSY_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = ["programada", "confirmada", "en_espera", "atendida"];
export const APPOINTMENT_DURATIONS = [15, 20, 30, 45, 60, 90, 120] as const;

export const appointmentInput = z.object({
  patientId: z.uuid("Elige un paciente"),
  doctorId: z.uuid("Elige el profesional"),
  startsAt: z.date("Elige la fecha y la hora"),
  durationMinutes: z.number().int().min(5).max(480),
  /** Presencial en la clínica o virtual (telemedicina). */
  modality: z.enum(["presencial", "virtual"]).default("presencial"),
  reason: optionalText(200),
  notes: optionalText(1000),
});
export const APPOINTMENT_MODALITY_LABELS = { presencial: "Presencial", virtual: "Virtual" } as const;
export type AppointmentInput = z.infer<typeof appointmentInput>;

/* ───────────── Respaldos ───────────── */

export const backupConfigInput = z.object({
  /** Carpeta de destino. Vacío = carpeta por defecto dentro de los datos del servidor. */
  dir: z.string().trim().max(400).default(""),
  auto: z.boolean(),
  hour: z.number().int().min(0).max(23),
  keep: z.number().int().min(3, "Conserva al menos 3 respaldos").max(365),
});

/* ───────────── Licencias ───────────── */

export const PLANS = ["consultorio", "centro", "clinica"] as const;
export type Plan = (typeof PLANS)[number];
export const PLAN_LABELS: Record<Plan, string> = {
  consultorio: "Consultorio",
  centro: "Centro",
  clinica: "Clínica",
};

export const LICENSE_STATES = ["desarrollo", "prueba", "activa", "gracia", "vencida", "sin_licencia", "reloj"] as const;
export type LicenseState = (typeof LICENSE_STATES)[number];
export const LICENSE_STATE_LABELS: Record<LicenseState, string> = {
  desarrollo: "Desarrollo",
  prueba: "Prueba",
  activa: "Activa",
  gracia: "En gracia",
  vencida: "Vencida",
  sin_licencia: "Sin licencia",
  reloj: "Reloj alterado",
};

export interface LicenseStatus {
  state: LicenseState;
  /** En solo lectura se consulta, imprime y respalda, pero no se crean ni cambian registros. */
  readOnly: boolean;
  /** Código de este equipo: se envía al proveedor para emitir la licencia. */
  serverId: string;
  clinic: string | null;
  plan: Plan | null;
  seats: number | null;
  expiresAt: Date | null;
  /** Días que faltan para el siguiente cambio de estado (vencimiento, fin de gracia o fin de prueba). */
  daysLeft: number | null;
  /** Motivo por el que la licencia instalada no es válida, si aplica. */
  problem: string | null;
}

export const licenseInstallInput = z.object({
  code: z.string().trim().min(20, "Pega el código de licencia completo").max(4000),
});

/* ───────────── Etiquetas de auditoría ───────────── */

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "system.setup": "Configuración inicial",
  "auth.login": "Inicio de sesión",
  "auth.login_failed": "Intento fallido de inicio de sesión",
  "auth.locked": "Cuenta bloqueada por intentos fallidos",
  "auth.logout": "Cierre de sesión",
  "auth.password_changed": "Cambio de contraseña",
  "auth.device_blocked": "Equipo bloqueado por intentos fallidos",
  "auth.2fa_failed": "Código de segundo factor incorrecto",
  "auth.2fa_enabled": "Segundo factor activado",
  "auth.2fa_disabled": "Segundo factor desactivado",
  "auth.2fa_recovery_used": "Inicio de sesión con código de recuperación",
  "user.2fa_reset": "Segundo factor de un usuario restablecido",
  "user.created": "Usuario creado",
  "user.updated": "Usuario modificado",
  "user.password_reset": "Contraseña restablecida",
  "clinic.updated": "Datos de la clínica modificados",
  "patient.created": "Paciente registrado",
  "patient.updated": "Paciente modificado",
  "patient.viewed": "Ficha de paciente consultada",
  "appointment.created": "Cita creada",
  "appointment.updated": "Cita modificada",
  "appointment.status": "Estado de cita cambiado",
  "consultation.created": "Consulta iniciada",
  "consultation.viewed": "Consulta abierta",
  "consultation.signed": "Consulta firmada",
  "consultation.discarded": "Borrador de consulta descartado",
  "consultation.addendum": "Nota agregada a una consulta firmada",
  "billing.configured": "Monedas de la caja configuradas",
  "billing.rate_set": "Tasa de cambio actualizada",
  "billing.service_saved": "Servicio o precio modificado",
  "billing.charge_created": "Cobro creado",
  "billing.payment": "Pago registrado",
  "billing.change": "Vuelto registrado",
  "billing.charge_voided": "Cobro anulado",
  "lab.test_saved": "Examen del catálogo modificado",
  "lab.requested": "Orden de laboratorio creada",
  "lab.validated": "Resultados de laboratorio validados",
  "lab.viewed": "Resultados de laboratorio abiertos",
  "lab.voided": "Orden de laboratorio anulada",
  "pharmacy.product_saved": "Producto de farmacia modificado",
  "pharmacy.received": "Entrada de inventario",
  "pharmacy.adjusted": "Ajuste de inventario",
  "pharmacy.dispensed": "Despacho de farmacia",
  "billing.session_opened": "Turno de caja abierto",
  "billing.session_closed": "Turno de caja cerrado",
  "billing.movement": "Ingreso o retiro de efectivo",
  "backup.enabled": "Respaldos activados",
  "backup.created": "Respaldo creado",
  "backup.failed": "Respaldo fallido",
  "backup.configured": "Ajustes de respaldo modificados",
  "backup.key_revealed": "Clave de recuperación consultada",
  "backup.downloaded": "Respaldo descargado",
  "backup.restored": "Sistema restaurado desde un respaldo",
  "backup.restore_tested": "Prueba de restauración del respaldo",
  "system.engine_migrated": "Datos pasados a PostgreSQL completo",
  "license.installed": "Licencia instalada",
  "consultation.allergy_override": "Receta firmada con alerta de alergia",
  "pharmacy.allergy_override": "Despacho con alerta de alergia",
  "document.uploaded": "Documento adjuntado a una ficha",
  "document.viewed": "Documento adjunto abierto",
  "document.voided": "Documento adjunto anulado",
  "certificate.issued": "Documento emitido (constancia, reposo, referencia…)",
  "certificate.viewed": "Documento emitido abierto",
  "certificate.voided": "Documento emitido anulado",
  "portal.configured": "App del paciente configurada",
  "portal.invited": "Acceso a la app entregado a un paciente",
  "portal.revoked": "Acceso a la app retirado a un paciente",
  "portal.activated": "Paciente activó su cuenta en la app",
  "portal.checkin": "Identidad de un paciente verificada con la app",
  "portal.appointment_requested": "Cita pedida desde la app",
  "portal.appointment_confirmed": "Cita confirmada desde la app",
  "portal.appointment_cancelled": "Cita cancelada desde la app",
  "portal.approval_requested": "Firma o aprobación pedida por la app",
  "portal.approval_cancelled": "Solicitud de firma o aprobación retirada",
  "portal.consent_signed": "Consentimiento firmado desde la app",
  "portal.consent_declined": "Consentimiento no aceptado desde la app",
  "portal.charge_approved": "Cobro aprobado desde la app",
  "portal.charge_declined": "Cobro no aprobado desde la app",
  "portal.ambulance_requested": "Ambulancia pedida desde la app",
  "portal.ambulance_attended": "Solicitud de ambulancia atendida",
  "portal.plan_requested": "Plan de salud solicitado desde la app",
  "plan.saved": "Plan de salud guardado",
  "plan.enrolled": "Paciente afiliado a un plan",
  "plan.charged": "Mensualidad de un plan cargada a Caja",
  "plan.cancelled": "Afiliación a un plan cancelada",
  "inpatient.bed_saved": "Cama modificada",
  "inpatient.admitted": "Paciente hospitalizado",
  "inpatient.viewed": "Hospitalización abierta",
  "inpatient.note": "Nota de hospitalización agregada",
  "inpatient.moved": "Cambio de cama",
  "inpatient.discharged": "Egreso de hospitalización",
  "inpatient.medication_ordered": "Medicamento indicado en hospitalización",
  "inpatient.medication_stopped": "Medicamento suspendido en hospitalización",
  "inpatient.medication_given": "Medicamento administrado",
  "inpatient.medication_omitted": "Medicamento no administrado",
  "inpatient.allergy_override": "Medicamento indicado con alerta de alergia",
};

export const APP_VERSION = "0.27.2";
