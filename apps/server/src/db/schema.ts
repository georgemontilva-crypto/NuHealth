import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  AdministrationStatus,
  AppointmentModality,
  AdmissionStatus,
  AppointmentStatus,
  CertificateKind,
  CashCount,
  CashMovementKind,
  CashSessionStatus,
  ChargeStatus,
  ConsultationStatus,
  Diagnosis,
  DischargeKind,
  DocType,
  PlanBenefit,
  DocumentKind,
  InpatientNoteKind,
  LabFlag,
  LabOrderStatus,
  MedicationOrderStatus,
  MedicationRoute,
  PaymentKind,
  PaymentMethod,
  PrescriptionItem,
  Role,
  Sex,
  StockMovementKind,
  Vitals,
} from "@nuhealth/shared";

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Datos de la clínica. Siempre hay una sola fila (id = 1). */
export const clinic = pgTable("clinic", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull(),
  taxId: text("tax_id"),
  phone: text("phone"),
  address: text("address"),
  country: text("country").notNull().default("VE"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: text("username").notNull().unique(),
  fullName: text("full_name").notNull(),
  role: text("role").$type<Role>().notNull(),
  passwordHash: text("password_hash").notNull(),
  active: boolean("active").notNull().default(true),
  /** Atiende pacientes: se le pueden asignar citas. */
  attends: boolean("attends").notNull().default(false),
  specialty: text("specialty"),
  /** Matrícula profesional (MPPS, colegio de médicos) que sale en el récipe. */
  professionalId: text("professional_id"),
  failedAttempts: integer("failed_attempts").notNull().default(0),
  lockedUntil: ts("locked_until"),
  /** Segundo factor: secreto compartido con la app del teléfono. Con `totpEnabledAt` vacío todavía no está confirmado. */
  totpSecret: text("totp_secret"),
  totpEnabledAt: ts("totp_enabled_at"),
  /** Último paso de tiempo aceptado: un código no vale dos veces. */
  totpLastStep: bigint("totp_last_step", { mode: "number" }),
  /** Hashes de los códigos de recuperación que quedan sin usar. */
  recoveryCodes: jsonb("recovery_codes").$type<string[]>(),
  lastLoginAt: ts("last_login_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    expiresAt: ts("expires_at").notNull(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/**
 * Registro de auditoría. Solo permite agregar filas (un disparador en la base
 * rechaza UPDATE y DELETE) y cada fila guarda el hash de la anterior.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    at: timestamp("at", { withTimezone: true, precision: 3 }).notNull(),
    userId: uuid("user_id"),
    username: text("username"),
    action: text("action").notNull(),
    entity: text("entity"),
    entityId: text("entity_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>(),
    prevHash: text("prev_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("audit_at_idx").on(t.at), index("audit_entity_idx").on(t.entity, t.entityId)],
);

export const patients = pgTable(
  "patients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recordNumber: serial("record_number").notNull().unique(),
    docType: text("doc_type").$type<DocType>().notNull(),
    docNumber: text("doc_number"),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    birthDate: date("birth_date"),
    sex: text("sex").$type<Sex>(),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    allergies: text("allergies"),
    background: text("background"),
    guardianName: text("guardian_name"),
    guardianDoc: text("guardian_doc"),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("patients_doc_uq").on(t.docType, t.docNumber),
    index("patients_name_idx").on(t.lastName, t.firstName),
    index("patients_created_idx").on(t.createdAt),
  ],
);

/** Ajustes del sistema en pares clave-valor: respaldos, licencia e instalación. */
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => users.id),
    startsAt: ts("starts_at").notNull(),
    durationMinutes: integer("duration_minutes").notNull().default(30),
    status: text("status").$type<AppointmentStatus>().notNull().default("programada"),
    reason: text("reason"),
    notes: text("notes"),
    /** Presencial o virtual (telemedicina). */
    modality: text("modality").$type<AppointmentModality>().notNull().default("presencial"),
    /** Quién la creó: la clínica o el paciente desde la app. */
    origin: text("origin").$type<"clinica" | "app">().notNull().default("clinica"),
    /** Cómo se paga: por cuenta del paciente o con su plan de salud. */
    coverage: text("coverage").$type<"particular" | "plan">().notNull().default("particular"),
    /** Clave con la que el profesional entra a la videollamada de una cita virtual. */
    videoKey: text("video_key"),
    createdBy: uuid("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("appointments_start_idx").on(t.startsAt),
    index("appointments_doctor_idx").on(t.doctorId, t.startsAt),
    index("appointments_patient_idx").on(t.patientId, t.startsAt),
  ],
);

/**
 * Consulta médica. Mientras es borrador solo la edita su autor; al firmarla queda fija
 * (la base rechaza cambiarla o borrarla) y lo que haga falta agregar va como nota adicional.
 */
export const consultations = pgTable(
  "consultations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => users.id),
    appointmentId: uuid("appointment_id").references(() => appointments.id),
    status: text("status").$type<ConsultationStatus>().notNull().default("borrador"),
    reason: text("reason").notNull().default(""),
    illness: text("illness").notNull().default(""),
    exam: text("exam").notNull().default(""),
    vitals: jsonb("vitals").$type<Vitals>().notNull(),
    diagnoses: jsonb("diagnoses").$type<Diagnosis[]>().notNull(),
    plan: text("plan").notNull().default(""),
    prescription: jsonb("prescription").$type<PrescriptionItem[]>().notNull(),
    indications: text("indications").notNull().default(""),
    startedAt: ts("started_at").notNull().defaultNow(),
    signedAt: ts("signed_at"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("consultations_patient_idx").on(t.patientId, t.startedAt), index("consultations_doctor_idx").on(t.doctorId, t.startedAt)],
);

/** Notas agregadas a una consulta ya firmada. Solo se agregan; nunca se cambian ni se borran. */
export const consultationAddenda = pgTable(
  "consultation_addenda",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    consultationId: uuid("consultation_id")
      .notNull()
      .references(() => consultations.id),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    text: text("text").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("consultation_addenda_idx").on(t.consultationId, t.createdAt)],
);

/* ───────────── Caja ─────────────
   Los importes van como enteros en la unidad menor de su moneda (céntimos). */

const money = (name: string) => bigint(name, { mode: "number" });

/** Historial de tasas de cambio. La vigente de cada moneda es la más reciente. */
export const exchangeRates = pgTable(
  "exchange_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    currency: text("currency").notNull(),
    rate: numeric("rate", { precision: 22, scale: 8 }).notNull(),
    /** true: 1 moneda principal = tasa de esta moneda. false: 1 de esta moneda = tasa de la principal. */
    perBase: boolean("per_base").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("exchange_rates_idx").on(t.currency, t.createdAt)],
);

/** Catálogo de servicios con su precio en la moneda principal. */
export const services = pgTable("services", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  priceMinor: money("price_minor").notNull(),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const charges = pgTable(
  "charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Número de recibo. */
    number: serial("number").notNull().unique(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    status: text("status").$type<ChargeStatus>().notNull().default("pendiente"),
    /** Moneda principal en el momento del cobro. */
    currency: text("currency").notNull(),
    totalMinor: money("total_minor").notNull(),
    /** Pagos menos vueltos, en moneda principal. */
    paidMinor: money("paid_minor").notNull().default(0),
    notes: text("notes").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    voidedBy: uuid("voided_by").references(() => users.id),
    voidedAt: ts("voided_at"),
    voidReason: text("void_reason"),
    /** Hospitalización a la que corresponde el cobro, si salió de una. */
    admissionId: uuid("admission_id").references(() => admissions.id),
  },
  (t) => [index("charges_created_idx").on(t.createdAt), index("charges_patient_idx").on(t.patientId, t.createdAt), index("charges_status_idx").on(t.status)],
);

export const chargeItems = pgTable(
  "charge_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => charges.id),
    serviceId: uuid("service_id").references(() => services.id),
    description: text("description").notNull(),
    quantity: integer("quantity").notNull().default(1),
    unitPriceMinor: money("unit_price_minor").notNull(),
    totalMinor: money("total_minor").notNull(),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("charge_items_idx").on(t.chargeId, t.position)],
);

/** Pagos y vueltos. Solo se agregan: un error se corrige anulando el cobro. */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => charges.id),
    kind: text("kind").$type<PaymentKind>().notNull().default("pago"),
    currency: text("currency").notNull(),
    /** Importe en la moneda en que se recibió o entregó. Siempre positivo. */
    amountMinor: money("amount_minor").notNull(),
    /** Tasa usada; null si el pago fue en la moneda principal. */
    rate: numeric("rate", { precision: 22, scale: 8 }),
    perBase: boolean("per_base"),
    /** Equivalente en moneda principal. Siempre positivo. */
    baseMinor: money("base_minor").notNull(),
    method: text("method").$type<PaymentMethod>().notNull(),
    reference: text("reference").notNull().default(""),
    receivedBy: uuid("received_by").references(() => users.id),
    /** Turno de caja en el que se recibió, si quien cobró tenía uno abierto. */
    sessionId: uuid("session_id").references(() => cashSessions.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("payments_charge_idx").on(t.chargeId, t.createdAt),
    index("payments_created_idx").on(t.createdAt),
    index("payments_session_idx").on(t.sessionId),
  ],
);

/**
 * Turno de caja de una persona: fondo inicial, lo que entra y sale, y el conteo al cerrar.
 * Cada persona puede tener un solo turno abierto a la vez.
 */
export const cashSessions = pgTable(
  "cash_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    status: text("status").$type<CashSessionStatus>().notNull().default("abierta"),
    /** Efectivo con el que empieza, por moneda. */
    opening: jsonb("opening").$type<CashCount[]>().notNull(),
    openedAt: ts("opened_at").notNull().defaultNow(),
    /** Efectivo que debía haber al cerrar, por moneda. */
    expected: jsonb("expected").$type<CashCount[]>(),
    /** Efectivo contado al cerrar, por moneda. */
    counted: jsonb("counted").$type<CashCount[]>(),
    closedBy: uuid("closed_by").references(() => users.id),
    closedAt: ts("closed_at"),
    notes: text("notes").notNull().default(""),
  },
  (t) => [
    uniqueIndex("cash_sessions_open_uq")
      .on(t.userId)
      .where(sql`${t.status} = 'abierta'`),
    index("cash_sessions_opened_idx").on(t.openedAt),
  ],
);

/** Efectivo que entra o sale de la caja sin ser el pago de un cobro (retiros, depósitos, gastos menores). */
export const cashMovements = pgTable(
  "cash_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => cashSessions.id),
    kind: text("kind").$type<CashMovementKind>().notNull(),
    currency: text("currency").notNull(),
    amountMinor: money("amount_minor").notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("cash_movements_idx").on(t.sessionId, t.createdAt)],
);

/* ───────────── Laboratorio ───────────── */

/** Catálogo de exámenes con su unidad y valores de referencia. */
export const labTests = pgTable("lab_tests", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  unit: text("unit").notNull().default(""),
  reference: text("reference").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Orden de laboratorio. Una vez validada ("lista"), la base rechaza cambiarla. */
export const labOrders = pgTable(
  "lab_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull().unique(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    consultationId: uuid("consultation_id").references(() => consultations.id),
    status: text("status").$type<LabOrderStatus>().notNull().default("solicitada"),
    notes: text("notes").notNull().default(""),
    labNotes: text("lab_notes").notNull().default(""),
    requestedBy: uuid("requested_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    resultedBy: uuid("resulted_by").references(() => users.id),
    resultedAt: ts("resulted_at"),
    voidedBy: uuid("voided_by").references(() => users.id),
    voidedAt: ts("voided_at"),
    voidReason: text("void_reason"),
  },
  (t) => [index("lab_orders_status_idx").on(t.status, t.createdAt), index("lab_orders_patient_idx").on(t.patientId, t.createdAt)],
);

/** Cada examen de una orden, con copia del nombre, unidad y referencia del momento. */
export const labOrderItems = pgTable(
  "lab_order_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => labOrders.id),
    testId: uuid("test_id").references(() => labTests.id),
    name: text("name").notNull(),
    unit: text("unit").notNull().default(""),
    reference: text("reference").notNull().default(""),
    result: text("result").notNull().default(""),
    flag: text("flag").$type<LabFlag>(),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("lab_order_items_idx").on(t.orderId, t.position)],
);

/* ───────────── Farmacia e inventario ───────────── */

export const products = pgTable("products", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  presentation: text("presentation").notNull().default(""),
  /** Precio por unidad en la moneda principal; 0 si no se vende. */
  priceMinor: money("price_minor").notNull().default(0),
  minStock: integer("min_stock").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Existencia de un producto por lote y vencimiento. La existencia del producto es la suma de sus lotes. */
export const productLots = pgTable(
  "product_lots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    lot: text("lot").notNull().default(""),
    expiresOn: date("expires_on"),
    quantity: integer("quantity").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("product_lots_idx").on(t.productId, t.expiresOn)],
);

export const dispensations = pgTable(
  "dispensations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull().unique(),
    patientId: uuid("patient_id").references(() => patients.id),
    consultationId: uuid("consultation_id").references(() => consultations.id),
    chargeId: uuid("charge_id").references(() => charges.id),
    notes: text("notes").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("dispensations_created_idx").on(t.createdAt), index("dispensations_patient_idx").on(t.patientId, t.createdAt)],
);

export const dispensationItems = pgTable(
  "dispensation_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dispensationId: uuid("dispensation_id")
      .notNull()
      .references(() => dispensations.id),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull(),
    unitPriceMinor: money("unit_price_minor").notNull().default(0),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("dispensation_items_idx").on(t.dispensationId, t.position)],
);

/** Todo lo que entra, sale o se ajusta. Solo se agrega: la base rechaza cambiarlo o borrarlo. */
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id),
    lotId: uuid("lot_id")
      .notNull()
      .references(() => productLots.id),
    kind: text("kind").$type<StockMovementKind>().notNull(),
    /** Positivo si entra, negativo si sale. */
    quantity: integer("quantity").notNull(),
    note: text("note").notNull().default(""),
    dispensationId: uuid("dispensation_id").references(() => dispensations.id),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("stock_movements_idx").on(t.productId, t.createdAt)],
);

/* ───────────── Hospitalización ───────────── */

export const beds = pgTable("beds", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  /** Área, piso o habitación. */
  area: text("area").notNull().default(""),
  active: boolean("active").notNull().default(true),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * Hospitalización de un paciente en una cama. Una cama tiene un solo paciente a la vez y un
 * paciente una sola hospitalización activa. Tras el egreso, la base rechaza cambiarla.
 */
export const admissions = pgTable(
  "admissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull().unique(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    bedId: uuid("bed_id")
      .notNull()
      .references(() => beds.id),
    /** Médico tratante. */
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => users.id),
    status: text("status").$type<AdmissionStatus>().notNull().default("activa"),
    reason: text("reason").notNull(),
    diagnosis: text("diagnosis").notNull().default(""),
    admittedBy: uuid("admitted_by").references(() => users.id),
    admittedAt: ts("admitted_at").notNull().defaultNow(),
    dischargeKind: text("discharge_kind").$type<DischargeKind>(),
    dischargeSummary: text("discharge_summary"),
    dischargedBy: uuid("discharged_by").references(() => users.id),
    dischargedAt: ts("discharged_at"),
  },
  (t) => [
    uniqueIndex("admissions_bed_uq")
      .on(t.bedId)
      .where(sql`${t.status} = 'activa'`),
    uniqueIndex("admissions_patient_uq")
      .on(t.patientId)
      .where(sql`${t.status} = 'activa'`),
    index("admissions_status_idx").on(t.status, t.admittedAt),
    index("admissions_patient_idx").on(t.patientId, t.admittedAt),
  ],
);

/** Evoluciones, indicaciones, notas de enfermería y cambios de cama. Solo se agregan. */
export const admissionNotes = pgTable(
  "admission_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    admissionId: uuid("admission_id")
      .notNull()
      .references(() => admissions.id),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").$type<InpatientNoteKind>().notNull(),
    text: text("text").notNull(),
    vitals: jsonb("vitals").$type<Vitals>(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("admission_notes_idx").on(t.admissionId, t.createdAt)],
);

/**
 * Medicamento indicado a un paciente hospitalizado. Lo indicado no se cambia: si hay que
 * modificarlo, se suspende y se indica de nuevo.
 */
export const medicationOrders = pgTable(
  "medication_orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    admissionId: uuid("admission_id")
      .notNull()
      .references(() => admissions.id),
    drug: text("drug").notNull(),
    dose: text("dose").notNull(),
    route: text("route").$type<MedicationRoute>().notNull(),
    /** Cada cuántas horas; null si es dosis única o según necesidad. */
    everyHours: integer("every_hours"),
    instructions: text("instructions").notNull().default(""),
    status: text("status").$type<MedicationOrderStatus>().notNull().default("activa"),
    orderedBy: uuid("ordered_by")
      .notNull()
      .references(() => users.id),
    orderedAt: ts("ordered_at").notNull().defaultNow(),
    stoppedBy: uuid("stopped_by").references(() => users.id),
    stoppedAt: ts("stopped_at"),
    stopReason: text("stop_reason"),
  },
  (t) => [index("medication_orders_idx").on(t.admissionId, t.orderedAt)],
);

/** Cada dosis dada o no dada, con quién y cuándo. Solo se agrega. */
export const medicationAdministrations = pgTable(
  "medication_administrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => medicationOrders.id),
    admissionId: uuid("admission_id")
      .notNull()
      .references(() => admissions.id),
    status: text("status").$type<AdministrationStatus>().notNull(),
    note: text("note").notNull().default(""),
    givenBy: uuid("given_by")
      .notNull()
      .references(() => users.id),
    givenAt: ts("given_at").notNull().defaultNow(),
  },
  (t) => [index("medication_administrations_idx").on(t.admissionId, t.givenAt), index("medication_administrations_order_idx").on(t.orderId, t.givenAt)],
);

/* ───────────── Documentos ───────────── */

/**
 * Archivos adjuntos a la ficha (consentimientos firmados, estudios, identificación). El contenido
 * se guarda dentro de la base, en base64, para que viaje en los respaldos igual que todo lo demás.
 * No se modifican ni se borran: un adjunto equivocado se anula con su motivo.
 */
export const patientDocuments = pgTable(
  "patient_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    kind: text("kind").$type<DocumentKind>().notNull(),
    title: text("title").notNull(),
    fileName: text("file_name").notNull().default(""),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    content: text("content").notNull(),
    notes: text("notes").notNull().default(""),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
    voidedBy: uuid("voided_by").references(() => users.id),
    voidedAt: ts("voided_at"),
    voidReason: text("void_reason"),
  },
  (t) => [index("patient_documents_idx").on(t.patientId, t.createdAt)],
);

/** Documentos que emite la clínica: constancias, reposos, referencias, informes y consentimientos para firmar. */
export const certificates = pgTable(
  "certificates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: serial("number").notNull().unique(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").$type<CertificateKind>().notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    restFrom: date("rest_from"),
    restDays: integer("rest_days"),
    createdAt: ts("created_at").notNull().defaultNow(),
    voidedBy: uuid("voided_by").references(() => users.id),
    voidedAt: ts("voided_at"),
    voidReason: text("void_reason"),
  },
  (t) => [index("certificates_idx").on(t.patientId, t.createdAt)],
);

/* ───────────── App del paciente ───────────── */

/**
 * Acceso de un paciente a la app. La clínica le entrega en persona un código de activación; con
 * él y su documento crea su cuenta. Desde entonces lo que puede ver se publica en la app.
 */
export const portalAccess = pgTable("portal_access", {
  patientId: uuid("patient_id")
    .primaryKey()
    .references(() => patients.id),
  status: text("status").$type<"invitado" | "activo" | "revocado">().notNull(),
  /** Hash del código de activación vigente. */
  codeHash: text("code_hash"),
  codeExpiresAt: ts("code_expires_at"),
  /** Secreto del código de identidad que muestra la app y comprueba recepción (sin internet). */
  checkinSecret: text("checkin_secret").notNull(),
  checkinLastStep: bigint("checkin_last_step", { mode: "number" }),
  invitedBy: uuid("invited_by").references(() => users.id),
  invitedAt: ts("invited_at").notNull().defaultNow(),
  activatedAt: ts("activated_at"),
  revokedAt: ts("revoked_at"),
});

/** Lo que los pacientes pidieron desde la app y cómo respondió la clínica. Evita ejecutar dos veces lo mismo. */
export const portalActions = pgTable(
  "portal_actions",
  {
    id: uuid("id").primaryKey(),
    patientId: uuid("patient_id").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    ok: boolean("ok").notNull(),
    message: text("message").notNull().default(""),
    receivedAt: ts("received_at").notNull().defaultNow(),
    /** Cuándo la app confirmó haber recibido la respuesta. */
    reportedAt: ts("reported_at"),
  },
  (t) => [index("portal_actions_pending_idx").on(t.reportedAt)],
);

/**
 * Lo que la clínica le pide al paciente que firme o apruebe desde la app: un consentimiento
 * informado o un cobro. Una vez respondido no se modifica.
 */
export const portalApprovals = pgTable(
  "portal_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    kind: text("kind").$type<"consentimiento" | "cobro">().notNull(),
    certificateId: uuid("certificate_id").references(() => certificates.id),
    chargeId: uuid("charge_id").references(() => charges.id),
    /** Huella del texto o del detalle exacto que se le mostró al paciente. */
    hash: text("hash").notNull(),
    status: text("status").$type<"pendiente" | "aprobado" | "rechazado" | "cancelado">().notNull().default("pendiente"),
    requestedBy: uuid("requested_by").references(() => users.id),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    respondedAt: ts("responded_at"),
    /** Nombre que el paciente escribió al firmar o aprobar. */
    signerName: text("signer_name"),
    /** Firma dibujada en el teléfono, como imagen PNG en texto. */
    signature: text("signature"),
    declineReason: text("decline_reason"),
    cancelledBy: uuid("cancelled_by").references(() => users.id),
  },
  (t) => [index("portal_approvals_patient_idx").on(t.patientId, t.requestedAt), index("portal_approvals_certificate_idx").on(t.certificateId), index("portal_approvals_charge_idx").on(t.chargeId)],
);

/** Solicitudes de ambulancia enviadas desde la app. Quedan registradas con quién las atendió y cuándo. */
export const emergencyRequests = pgTable(
  "emergency_requests",
  {
    /** El mismo identificador de la solicitud en la app: no se registra dos veces. */
    id: uuid("id").primaryKey(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    lat: doublePrecision("lat"),
    lng: doublePrecision("lng"),
    /** Margen de error de la ubicación, en metros. */
    accuracy: doublePrecision("accuracy"),
    address: text("address").notNull().default(""),
    note: text("note").notNull().default(""),
    phone: text("phone").notNull().default(""),
    /** Cuándo la envió el paciente y cuándo llegó a la clínica. */
    requestedAt: ts("requested_at").notNull(),
    receivedAt: ts("received_at").notNull().defaultNow(),
    attendedBy: uuid("attended_by").references(() => users.id),
    attendedAt: ts("attended_at"),
    /** Qué se hizo: ambulancia enviada, se llamó al paciente, falsa alarma… */
    outcome: text("outcome"),
  },
  (t) => [index("emergency_requests_open_idx").on(t.attendedAt), index("emergency_requests_patient_idx").on(t.patientId, t.receivedAt)],
);

/* ───────────── Planes de salud ───────────── */

/** Plan que la clínica ofrece: mensualidad y beneficios, cada uno con su plazo de espera. */
export const plans = pgTable("plans", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  monthlyPriceMinor: money("monthly_price_minor").notNull(),
  active: boolean("active").notNull().default(true),
  benefits: jsonb("benefits").$type<PlanBenefit[]>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Afiliación de un paciente a un plan. Un paciente tiene, como mucho, una afiliación viva. */
export const memberships = pgTable(
  "memberships",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id),
    planId: uuid("plan_id")
      .notNull()
      .references(() => plans.id),
    status: text("status").$type<"solicitada" | "activa" | "cancelada">().notNull(),
    origin: text("origin").$type<"clinica" | "app">().notNull().default("clinica"),
    requestedAt: ts("requested_at").notNull().defaultNow(),
    /** Día desde el que cuenta lo pagado. */
    startedOn: date("started_on"),
    createdBy: uuid("created_by").references(() => users.id),
    cancelledBy: uuid("cancelled_by").references(() => users.id),
    cancelledAt: ts("cancelled_at"),
    cancelReason: text("cancel_reason"),
  },
  (t) => [index("memberships_patient_idx").on(t.patientId, t.requestedAt), uniqueIndex("memberships_live_idx").on(t.patientId).where(sql`status <> 'cancelada'`)],
);

/** Mensualidades cargadas a Caja. Cuentan como pagadas cuando el cobro queda pagado. */
export const membershipPayments = pgTable(
  "membership_payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    membershipId: uuid("membership_id")
      .notNull()
      .references(() => memberships.id),
    chargeId: uuid("charge_id")
      .notNull()
      .references(() => charges.id),
    months: integer("months").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("membership_payments_idx").on(t.membershipId)],
);
