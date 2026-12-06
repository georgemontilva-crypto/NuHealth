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
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  admin: PERMISSIONS,
  medico: ["patients.view", "patients.edit"],
  enfermeria: ["patients.view", "patients.edit"],
  recepcion: ["patients.view", "patients.edit"],
  caja: ["patients.view"],
  laboratorio: ["patients.view"],
  farmacia: ["patients.view"],
  auditor: ["audit.view", "patients.view"],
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

export const fullNameSchema = z.string().trim().min(3, "Escribe el nombre completo").max(120);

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
});

export const userUpdateInput = z.object({
  id: z.uuid(),
  fullName: fullNameSchema.optional(),
  role: z.enum(ROLES).optional(),
  active: z.boolean().optional(),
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
    firstName: z.string().trim().min(1, "Escribe el nombre").max(80),
    lastName: z.string().trim().min(1, "Escribe el apellido").max(80),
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
};

export const APP_VERSION = "0.1.0";
