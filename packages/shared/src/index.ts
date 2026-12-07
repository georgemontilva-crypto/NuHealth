import { z } from "zod";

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
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  medico: ["patients.view", "patients.edit", "agenda.view", "agenda.edit"],
  enfermeria: ["patients.view", "patients.edit", "agenda.view", "agenda.edit"],
  recepcion: ["patients.view", "patients.edit", "agenda.view", "agenda.edit"],
  caja: ["patients.view", "agenda.view"],
  laboratorio: ["patients.view"],
  farmacia: ["patients.view"],
  auditor: ["audit.view", "patients.view", "agenda.view"],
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
});
export type SetupInput = z.infer<typeof setupInput>;

export const loginInput = z.object({
  username: z.string().trim().toLowerCase().min(1, "Escribe tu usuario").max(64),
  password: z.string().min(1, "Escribe tu contraseña").max(128),
});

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
});

export const userUpdateInput = z.object({
  id: z.uuid(),
  fullName: fullNameSchema.optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
  attends: z.boolean().optional(),
  specialty: z.string().trim().max(80).optional(),
});

export const userResetPasswordInput = z.object({
  id: z.uuid(),
  password: passwordSchema,
});

/* ───────────── Clínica ───────────── */

export const clinicInput = z.object({
  name: z.string().trim().min(2, "Escribe el nombre de la clínica").max(120),
  taxId: optionalText(20),
  phone: optionalText(40),
  address: optionalText(240),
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
  reason: optionalText(200),
  notes: optionalText(1000),
});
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
  "backup.enabled": "Respaldos activados",
  "backup.created": "Respaldo creado",
  "backup.failed": "Respaldo fallido",
  "backup.configured": "Ajustes de respaldo modificados",
  "backup.key_revealed": "Clave de recuperación consultada",
  "backup.downloaded": "Respaldo descargado",
  "backup.restored": "Sistema restaurado desde un respaldo",
  "license.installed": "Licencia instalada",
};

export const APP_VERSION = "0.3.1";
