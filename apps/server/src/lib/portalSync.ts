import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne } from "drizzle-orm";
import { randomBytes, randomInt } from "node:crypto";
import path from "node:path";
import {
  BUSY_APPOINTMENT_STATUSES,
  DEFAULT_PORTAL_BOOKING,
  PORTAL_PROTOCOL,
  ambulanceRequestPayload,
  appointmentRefPayload,
  appointmentRequestPayload,
  approvalAcceptPayload,
  approvalDeclinePayload,
  benefitDetail,
  formatMoney,
  normalizeDocument,
  planRequestPayload,
  portalSyncResponse,
  type PortalAction,
  type PortalApproval,
  type PortalSettingsInput,
  type PortalSyncRequest,
} from "@nuhealth/shared";
import type { Database, Db, Executor } from "../db/client";
import { appointments, certificates, chargeItems, charges, clinic, emergencyRequests, labOrderItems, memberships, plans, labOrders, patients, portalAccess, portalActions, portalApprovals, users } from "../db/schema";
import { assertSlotFree } from "../routers/agenda";
import { audit } from "./audit";
import { membershipStates } from "./plans";
import { readSecretFile, writeSecretFile } from "./secrets";
import { sha256 } from "./security";
import { newTotpSecret } from "./totp";
import { getSetting, setSetting } from "./settings";

/**
 * Enlace con la app del paciente.
 *
 * La clínica llama al servicio de la app (nunca al revés): sube lo que cada paciente con cuenta
 * puede ver y baja lo que los pacientes pidieron. Solo viajan los datos de quienes tienen la app
 * activa, y solo lo que el paciente ya puede ver en la clínica (citas y resultados validados).
 */
export interface PortalSettings extends Omit<PortalSettingsInput, "key"> {
  lastSyncAt: string | null;
  lastError: string | null;
}

const DEFAULTS: PortalSettings = { enabled: false, url: "", emergencyPhone: "", ambulance: false, plans: false, autoInvite: true, booking: DEFAULT_PORTAL_BOOKING, lastSyncAt: null, lastError: null };
/** Quien actúa en la auditoría cuando la acción viene de la app. */
const APP_USER = "app-del-paciente";

export async function getPortalSettings(exec: Executor): Promise<PortalSettings> {
  const saved = (await getSetting<Partial<PortalSettings>>(exec, "portal")) ?? {};
  return { ...DEFAULTS, ...saved, booking: { ...DEFAULT_PORTAL_BOOKING, ...(saved.booking ?? {}) } };
}

const keyFile = (dataDir: string) => path.join(dataDir, "portal.clave");

/** La clave de enlace se guarda como las demás claves del servidor, no en la base de datos. */
export function readPortalKey(dataDir: string): string | null {
  try {
    return readSecretFile(keyFile(dataDir))?.trim() || null;
  } catch {
    return null;
  }
}
export const writePortalKey = (dataDir: string, key: string) => writeSecretFile(keyFile(dataDir), `${key}\n`);

/* ───────────── Horarios que se ofrecen por la app ───────────── */

/** Horarios libres de cada profesional según el horario configurado, sin los ya ocupados. */
export async function freeSlots(db: Db, booking: PortalSettings["booking"], now = new Date()): Promise<{ doctors: { id: string; name: string; specialty: string }[]; slots: { doctorId: string; startsAt: string; minutes: number }[] }> {
  const doctors = await db
    .select({ id: users.id, name: users.fullName, specialty: users.specialty })
    .from(users)
    .where(and(eq(users.active, true), eq(users.attends, true)))
    .orderBy(asc(users.fullName));
  if (!booking.enabled || doctors.length === 0) return { doctors: [], slots: [] };

  const until = new Date(now.getTime() + (booking.daysAhead + 1) * 86_400_000);
  const busy = await db
    .select({ doctorId: appointments.doctorId, startsAt: appointments.startsAt, minutes: appointments.durationMinutes })
    .from(appointments)
    .where(and(inArray(appointments.status, [...BUSY_APPOINTMENT_STATUSES]), gte(appointments.startsAt, new Date(now.getTime() - 86_400_000)), lt(appointments.startsAt, until)));

  const [fromH = 8, fromM = 0] = booking.from.split(":").map(Number);
  const [toH = 16, toM = 0] = booking.to.split(":").map(Number);
  // No se ofrece nada para las próximas dos horas: la clínica necesita margen para enterarse.
  const earliest = now.getTime() + 2 * 3_600_000;
  const slots: { doctorId: string; startsAt: string; minutes: number }[] = [];
  for (let day = 0; day <= booking.daysAhead; day++) {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    if (!booking.days.includes(date.getDay())) continue;
    const close = new Date(date.getFullYear(), date.getMonth(), date.getDate(), toH, toM).getTime();
    for (let start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), fromH, fromM).getTime(); start + booking.slotMinutes * 60_000 <= close; start += booking.slotMinutes * 60_000) {
      if (start < earliest) continue;
      const end = start + booking.slotMinutes * 60_000;
      for (const doctor of doctors) {
        const taken = busy.some((b) => b.doctorId === doctor.id && b.startsAt.getTime() < end && b.startsAt.getTime() + b.minutes * 60_000 > start);
        if (!taken) slots.push({ doctorId: doctor.id, startsAt: new Date(start).toISOString(), minutes: booking.slotMinutes });
      }
    }
  }
  return { doctors: doctors.map((d) => ({ id: d.id, name: d.name, specialty: d.specialty ?? "" })), slots };
}

/* ───────────── Lo que se sube ───────────── */

/* ───────────── Acceso del paciente ───────────── */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_DAYS = 7;
export const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * Deja al paciente invitado a la app y devuelve su código de activación (se muestra una sola vez).
 * Con el código y su documento crea la cuenta; si dejó un correo, también puede crearla pidiendo
 * un código a ese correo, sin pasar por recepción.
 */
export async function issueInvite(tx: Executor, patientId: string, invitedBy: string): Promise<{ code: string; expiresAt: Date }> {
  const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
  const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
  const expiresAt = new Date(Date.now() + CODE_DAYS * 86_400_000);
  const values = { status: "invitado" as const, codeHash: sha256(cleanCode(code)), codeExpiresAt: expiresAt, invitedBy, invitedAt: new Date(), activatedAt: null, revokedAt: null };
  await tx
    .insert(portalAccess)
    .values({ patientId, checkinSecret: newTotpSecret(), ...values })
    // Al volver a invitar se renueva también el secreto de identidad.
    .onConflictDoUpdate({ target: portalAccess.patientId, set: { ...values, checkinSecret: newTotpSecret(), checkinLastStep: null } });
  return { code, expiresAt };
}

/* ───────────── Videollamadas ───────────── */

/** Minutos antes y después de la cita en que la sala está abierta. */
export const ROOM_EARLY_MINUTES = 15;
export const ROOM_LATE_MINUTES = 60;
const ROOM_STATUSES = ["programada", "confirmada", "en_espera"] as const;

/** Clave de la sala de una cita virtual; se crea la primera vez que hace falta. */
export async function ensureVideoKey(exec: Executor, appointmentId: string): Promise<string> {
  const [row] = await exec.select({ key: appointments.videoKey }).from(appointments).where(eq(appointments.id, appointmentId)).limit(1);
  if (row?.key) return row.key;
  const key = randomBytes(24).toString("base64url");
  await exec.update(appointments).set({ videoKey: key }).where(eq(appointments.id, appointmentId));
  return key;
}

/* ───────────── Firmas y aprobaciones ───────────── */

/** Huella de un consentimiento: lo que el paciente firma es exactamente este texto. */
export const consentHash = (c: { number: number; title: string; body: string }) => sha256(`consentimiento\n${c.number}\n${c.title}\n${c.body}`);

/** Huella de un cobro: número, moneda, total y cada renglón. */
export const chargeHash = (c: { number: number; currency: string; totalMinor: number }, items: { description: string; quantity: number; totalMinor: number }[]) =>
  sha256(JSON.stringify(["cobro", c.number, c.currency, c.totalMinor, items.map((i) => [i.description, i.quantity, i.totalMinor])]));

/** Lo que el paciente ve de cada solicitud. Devuelve null si el documento o el cobro ya no valen. */
export async function describeApprovals(exec: Executor, rows: (typeof portalApprovals.$inferSelect)[]): Promise<Map<string, PortalApproval>> {
  const out = new Map<string, PortalApproval>();
  const certIds = rows.flatMap((r) => (r.certificateId ? [r.certificateId] : []));
  const chargeIds = rows.flatMap((r) => (r.chargeId ? [r.chargeId] : []));
  const certs = certIds.length
    ? await exec
        .select({ id: certificates.id, number: certificates.number, title: certificates.title, body: certificates.body, voidedAt: certificates.voidedAt, by: users.fullName })
        .from(certificates)
        .innerJoin(users, eq(users.id, certificates.doctorId))
        .where(inArray(certificates.id, certIds))
    : [];
  const bills = chargeIds.length ? await exec.select().from(charges).where(inArray(charges.id, chargeIds)) : [];
  const lines = chargeIds.length ? await exec.select().from(chargeItems).where(inArray(chargeItems.chargeId, chargeIds)).orderBy(asc(chargeItems.position)) : [];
  for (const row of rows) {
    if (row.status === "cancelado") continue;
    const base = { id: row.id, requestedAt: row.requestedAt.toISOString(), status: row.status, respondedAt: row.respondedAt?.toISOString() ?? null };
    if (row.kind === "consentimiento") {
      const cert = certs.find((c) => c.id === row.certificateId);
      if (!cert || (cert.voidedAt && row.status === "pendiente")) continue;
      out.set(row.id, { ...base, kind: "consentimiento", number: cert.number, title: cert.title, body: cert.body, by: cert.by, hash: consentHash(cert), charge: null });
    } else {
      const bill = bills.find((c) => c.id === row.chargeId);
      if (!bill || (bill.status === "anulado" && row.status === "pendiente")) continue;
      const items = lines.filter((l) => l.chargeId === bill.id);
      out.set(row.id, {
        ...base,
        kind: "cobro",
        number: bill.number,
        title: `Cobro N.º ${String(bill.number).padStart(6, "0")}`,
        body: "",
        by: "",
        hash: chargeHash(bill, items),
        charge: {
          total: formatMoney(bill.totalMinor, bill.currency),
          paid: formatMoney(bill.paidMinor, bill.currency),
          balance: formatMoney(Math.max(0, bill.totalMinor - bill.paidMinor), bill.currency),
          items: items.map((i) => ({ description: i.description, quantity: i.quantity, total: formatMoney(i.totalMinor, bill.currency) })),
        },
      });
    }
  }
  return out;
}

export async function buildSyncRequest(db: Db, settings: PortalSettings, now = new Date()): Promise<PortalSyncRequest> {
  const [c] = await db.select().from(clinic).limit(1);
  const access = await db
    .select({ access: portalAccess, patient: patients })
    .from(portalAccess)
    .innerJoin(patients, eq(patients.id, portalAccess.patientId));
  const active = access.filter((row) => row.access.status === "activo" && row.patient.active);
  const ids = active.map((row) => row.patient.id);

  const appts = ids.length
    ? await db
        .select({
          id: appointments.id,
          patientId: appointments.patientId,
          startsAt: appointments.startsAt,
          minutes: appointments.durationMinutes,
          status: appointments.status,
          modality: appointments.modality,
          reason: appointments.reason,
          videoKey: appointments.videoKey,
          doctorName: users.fullName,
        })
        .from(appointments)
        .innerJoin(users, eq(users.id, appointments.doctorId))
        .where(and(inArray(appointments.patientId, ids), gte(appointments.startsAt, new Date(now.getTime() - 90 * 86_400_000))))
        .orderBy(desc(appointments.startsAt))
    : [];
  // Solo órdenes con resultados validados por el laboratorio.
  const orders = ids.length
    ? await db
        .select({ id: labOrders.id, patientId: labOrders.patientId, number: labOrders.number, resultedAt: labOrders.resultedAt, labNotes: labOrders.labNotes })
        .from(labOrders)
        .where(and(inArray(labOrders.patientId, ids), eq(labOrders.status, "lista")))
        .orderBy(desc(labOrders.resultedAt))
    : [];
  const items = orders.length
    ? await db
        .select()
        .from(labOrderItems)
        .where(inArray(labOrderItems.orderId, orders.map((o) => o.id)))
        .orderBy(asc(labOrderItems.position))
    : [];
  // Salas de las citas virtuales de hoy en adelante. La clave se crea aquí si la cita aún no tiene.
  const rooms: PortalSyncRequest["rooms"] = [];
  for (const a of appts) {
    if (a.modality !== "virtual" || !(ROOM_STATUSES as readonly string[]).includes(a.status)) continue;
    const closesAt = new Date(a.startsAt.getTime() + (a.minutes + ROOM_LATE_MINUTES) * 60_000);
    if (closesAt < now) continue;
    const key = a.videoKey ?? (await ensureVideoKey(db, a.id));
    rooms.push({ appointmentId: a.id, patientId: a.patientId, keyHash: sha256(key), doctorName: a.doctorName, startsAt: a.startsAt.toISOString(), opensAt: new Date(a.startsAt.getTime() - ROOM_EARLY_MINUTES * 60_000).toISOString(), closesAt: closesAt.toISOString() });
  }

  // Lo pendiente de firmar o aprobar, y lo respondido en los últimos seis meses.
  const asked = ids.length
    ? await db
        .select()
        .from(portalApprovals)
        .where(and(inArray(portalApprovals.patientId, ids), gte(portalApprovals.requestedAt, new Date(now.getTime() - 180 * 86_400_000))))
        .orderBy(desc(portalApprovals.requestedAt))
    : [];
  const approvals = await describeApprovals(db, asked);
  const emergencies = ids.length
    ? await db
        .select()
        .from(emergencyRequests)
        .where(and(inArray(emergencyRequests.patientId, ids), gte(emergencyRequests.receivedAt, new Date(now.getTime() - 12 * 3_600_000))))
        .orderBy(desc(emergencyRequests.receivedAt))
    : [];
  // Planes que la clínica ofrece y el de cada paciente.
  const offered = settings.plans ? await db.select().from(plans).where(eq(plans.active, true)).orderBy(asc(plans.monthlyPriceMinor)) : [];
  const currency = (await getSetting<{ base?: string }>(db, "currencies"))?.base ?? "USD";
  const member = settings.plans ? await membershipStates(db, ids) : new Map();
  const pending = await db.select().from(portalActions).where(isNull(portalActions.reportedAt));
  const booking = await freeSlots(db, settings.booking, now);

  return {
    protocol: PORTAL_PROTOCOL,
    clinic: { name: c?.name ?? "", phone: c?.phone ?? "", address: c?.address ?? "", emergencyPhone: settings.emergencyPhone || c?.phone || "", ambulance: settings.ambulance, plans: settings.plans },
    booking: { enabled: settings.booking.enabled, allowVirtual: settings.booking.allowVirtual, ...booking },
    invites: access
      // Con el código vencido la invitación sigue sirviendo para quien dejó un correo: puede pedir el suyo allí.
      .filter((row) => row.access.status === "invitado" && row.access.codeHash && row.access.codeExpiresAt && row.patient.active && row.patient.docNumber && (row.access.codeExpiresAt > now || Boolean(row.patient.email)))
      .map((row) => ({ patientId: row.patient.id, document: normalizeDocument(row.patient.docType, row.patient.docNumber), codeHash: row.access.codeHash!, expiresAt: row.access.codeExpiresAt!.toISOString(), email: (row.patient.email ?? "").trim().toLowerCase() })),
    patients: active.map(({ access: a, patient: p }) => ({
      patientId: p.id,
      firstName: p.firstName,
      lastName: p.lastName,
      document: normalizeDocument(p.docType, p.docNumber),
      recordNumber: p.recordNumber,
      email: (p.email ?? "").trim().toLowerCase(),
      checkinSecret: a.checkinSecret,
      appointments: appts
        .filter((x) => x.patientId === p.id)
        .slice(0, 60)
        .map((x) => ({ id: x.id, startsAt: x.startsAt.toISOString(), minutes: x.minutes, doctorName: x.doctorName, status: x.status, modality: x.modality, reason: x.reason ?? "" })),
      labOrders: orders
        .filter((o) => o.patientId === p.id && o.resultedAt)
        .slice(0, 40)
        .map((o) => ({
          id: o.id,
          number: o.number,
          resultedAt: o.resultedAt!.toISOString(),
          notes: o.labNotes,
          items: items.filter((i) => i.orderId === o.id).map((i) => ({ name: i.name, result: i.result, unit: i.unit, reference: i.reference, flag: i.flag })),
        })),
      approvals: asked
        .filter((r) => r.patientId === p.id)
        .flatMap((r) => approvals.get(r.id) ?? [])
        .slice(0, 40),
      membership: ((m) => (m ? { planId: m.planId, planName: m.planName, status: m.status, monthsPaid: m.monthsPaid, paidThrough: m.paidThrough, benefits: m.benefits.map((b: { name: string; detail: string; afterMonths: number; notes: string; unlocked: boolean }) => ({ name: b.name, detail: b.detail, afterMonths: b.afterMonths, notes: b.notes, unlocked: b.unlocked })) } : null))(member.get(p.id)),
      emergencies: emergencies
        .filter((e) => e.patientId === p.id)
        .slice(0, 10)
        .map((e) => ({ id: e.id, requestedAt: e.requestedAt.toISOString(), receivedAt: e.receivedAt.toISOString(), attendedAt: e.attendedAt?.toISOString() ?? null })),
    })),
    revoked: access.filter((row) => row.access.status === "revocado" || !row.patient.active).map((row) => row.patient.id),
    rooms,
    plans: offered.map((plan) => ({
      id: plan.id,
      name: plan.name,
      description: plan.description,
      price: `${formatMoney(plan.monthlyPriceMinor, currency)} al mes`,
      benefits: [...plan.benefits].sort((a, b) => a.afterMonths - b.afterMonths).map((b) => ({ name: b.name, detail: benefitDetail(b), afterMonths: b.afterMonths, notes: b.notes })),
    })),
    results: pending.map((a) => ({ actionId: a.id, ok: a.ok, message: a.message })),
  };
}

/* ───────────── Lo que se baja: lo que pidió el paciente ───────────── */

const fail = (message: string): never => {
  throw new TRPCError({ code: "BAD_REQUEST", message });
};

async function execute(tx: Executor, action: PortalAction, settings: PortalSettings, now: Date): Promise<string> {
  const [row] = await tx
    .select({ status: portalAccess.status, recordNumber: patients.recordNumber, active: patients.active })
    .from(portalAccess)
    .innerJoin(patients, eq(patients.id, portalAccess.patientId))
    .where(eq(portalAccess.patientId, action.patientId))
    .limit(1);
  if (!row || row.status !== "activo" || !row.active) fail("Tu acceso a la app no está activo. Comunícate con la clínica.");
  const recordNumber = row!.recordNumber;

  if (action.type === "appointment.request") {
    const request = appointmentRequestPayload.parse(action.payload);
    const startsAt = new Date(request.startsAt);
    if (!settings.booking.enabled) fail("La clínica no está recibiendo citas por la app en este momento.");
    if (request.modality === "virtual" && !settings.booking.allowVirtual) fail("La clínica no ofrece citas virtuales por la app.");
    if (startsAt.getTime() < now.getTime() + 30 * 60_000) fail("Ese horario ya pasó o está muy cerca. Elige otro.");
    // El horario debe ser uno de los que la clínica ofrece: la app no decide por su cuenta.
    const offered = await freeSlots(tx as Db, settings.booking, new Date(now.getTime() - 2 * 3_600_000));
    if (!offered.slots.some((s) => s.doctorId === request.doctorId && s.startsAt === startsAt.toISOString() && s.minutes === request.minutes)) {
      fail("Ese horario ya no está disponible. Elige otro.");
    }
    try {
      await assertSlotFree(tx, request.doctorId, startsAt, request.minutes);
    } catch {
      fail("Ese horario acaba de ocuparse. Elige otro.");
    }
    if (request.coverage === "plan" && (await membershipStates(tx, [action.patientId])).get(action.patientId)?.status !== "activa") {
      fail("Tu plan no está al día. Pide la cita como particular o ponte al día en la clínica.");
    }
    const [mine] = await tx
      .select({ id: appointments.id })
      .from(appointments)
      .where(and(eq(appointments.patientId, action.patientId), eq(appointments.startsAt, startsAt), inArray(appointments.status, [...BUSY_APPOINTMENT_STATUSES])))
      .limit(1);
    if (mine) fail("Ya tienes una cita a esa hora.");
    const [created] = await tx
      .insert(appointments)
      .values({ patientId: action.patientId, doctorId: request.doctorId, startsAt, durationMinutes: request.minutes, reason: request.reason || null, modality: request.modality, coverage: request.coverage, origin: "app" })
      .returning({ id: appointments.id });
    await audit(tx, { username: APP_USER, action: "portal.appointment_requested", entity: "appointment", entityId: created!.id, detail: { recordNumber, startsAt: startsAt.toISOString(), modality: request.modality } });
    return "Tu cita quedó agendada.";
  }

  if (action.type === "plan.request") {
    if (!settings.plans) fail("La clínica no está ofreciendo planes por la app.");
    const { planId } = planRequestPayload.parse(action.payload);
    const [plan] = await tx.select().from(plans).where(and(eq(plans.id, planId), eq(plans.active, true))).limit(1);
    if (!plan) fail("Ese plan ya no está disponible.");
    const [live] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.patientId, action.patientId), ne(memberships.status, "cancelada"))).limit(1);
    if (live) fail("Ya tienes un plan o una solicitud en curso. Para cambiarlo, comunícate con la clínica.");
    await tx.insert(memberships).values({ patientId: action.patientId, planId, status: "solicitada", origin: "app" });
    await audit(tx, { username: APP_USER, action: "portal.plan_requested", entity: "patient", entityId: action.patientId, detail: { recordNumber, plan: plan!.name } });
    return "Solicitud recibida. El plan empieza cuando pagues la primera mensualidad en la clínica.";
  }

  if (action.type === "ambulance.request") {
    if (!settings.ambulance) fail("La clínica no atiende solicitudes de ambulancia por la app. Llama por teléfono.");
    const request = ambulanceRequestPayload.parse(action.payload);
    await tx
      .insert(emergencyRequests)
      .values({ id: action.id, patientId: action.patientId, lat: request.lat, lng: request.lng, accuracy: request.accuracy, address: request.address, note: request.note, phone: request.phone, requestedAt: new Date(action.createdAt), receivedAt: now })
      .onConflictDoNothing();
    await audit(tx, { username: APP_USER, action: "portal.ambulance_requested", entity: "patient", entityId: action.patientId, detail: { recordNumber, located: request.lat !== null } });
    return "La clínica recibió tu solicitud. Si no te llaman en dos minutos, llama tú.";
  }

  if (action.type === "approval.accept" || action.type === "approval.decline") {
    const accept = action.type === "approval.accept";
    const payload = accept ? approvalAcceptPayload.parse(action.payload) : { ...approvalDeclinePayload.parse(action.payload), hash: null, signerName: null, signature: null };
    const [request] = await tx.select().from(portalApprovals).where(and(eq(portalApprovals.id, payload.approvalId), eq(portalApprovals.patientId, action.patientId))).limit(1);
    if (!request) fail("La solicitud no existe.");
    const r = request!;
    if (r.status === "cancelado") fail("La clínica retiró esta solicitud.");
    if (r.status !== "pendiente") fail("Esta solicitud ya fue respondida.");
    const shown = (await describeApprovals(tx, [r])).get(r.id);
    if (!shown) fail(r.kind === "consentimiento" ? "La clínica anuló este documento." : "La clínica anuló este cobro.");
    const consent = r.kind === "consentimiento";
    if (accept) {
      // Lo firmado tiene que ser exactamente lo que la clínica tiene guardado.
      if (payload.hash !== shown!.hash || payload.hash !== r.hash) fail("El documento cambió desde que lo abriste. Ábrelo de nuevo y revísalo.");
      if (consent && !payload.signature) fail("Falta tu firma.");
    }
    await tx
      .update(portalApprovals)
      .set(accept ? { status: "aprobado", respondedAt: now, signerName: payload.signerName, signature: payload.signature } : { status: "rechazado", respondedAt: now, declineReason: "reason" in payload ? payload.reason : "" })
      .where(eq(portalApprovals.id, r.id));
    await audit(tx, {
      username: APP_USER,
      action: consent ? (accept ? "portal.consent_signed" : "portal.consent_declined") : accept ? "portal.charge_approved" : "portal.charge_declined",
      entity: consent ? "certificate" : "charge",
      entityId: (consent ? r.certificateId : r.chargeId) ?? r.id,
      detail: { recordNumber, number: shown!.number, ...(accept ? { signerName: payload.signerName, hash: r.hash } : {}) },
    });
    return consent ? (accept ? "Tu firma quedó registrada." : "Quedó registrado que no aceptas. La clínica te contactará.") : accept ? "Cobro aprobado." : "Quedó registrado que no apruebas el cobro. La clínica te contactará.";
  }

  const { appointmentId } = appointmentRefPayload.parse(action.payload);
  const [appointment] = await tx.select().from(appointments).where(and(eq(appointments.id, appointmentId), eq(appointments.patientId, action.patientId))).limit(1);
  if (!appointment) fail("La cita no existe.");
  const a = appointment!;
  if (action.type === "appointment.confirm") {
    if (a.status === "confirmada") return "La cita ya estaba confirmada.";
    if (a.status !== "programada") fail("Esa cita ya no se puede confirmar.");
    await tx.update(appointments).set({ status: "confirmada", updatedAt: now }).where(eq(appointments.id, a.id));
    await audit(tx, { username: APP_USER, action: "portal.appointment_confirmed", entity: "appointment", entityId: a.id, detail: { recordNumber } });
    return "Cita confirmada.";
  }
  if (a.status === "cancelada") return "La cita ya estaba cancelada.";
  if (a.status !== "programada" && a.status !== "confirmada") fail("Esa cita ya no se puede cancelar.");
  if (a.startsAt.getTime() < now.getTime()) fail("Esa cita ya pasó.");
  await tx.update(appointments).set({ status: "cancelada", updatedAt: now }).where(eq(appointments.id, a.id));
  await audit(tx, { username: APP_USER, action: "portal.appointment_cancelled", entity: "appointment", entityId: a.id, detail: { recordNumber } });
  return "Cita cancelada.";
}

/** Ejecuta lo pedido por los pacientes. Cada petición se atiende una sola vez, aunque llegue repetida. */
export async function processActions(db: Db, actions: PortalAction[], settings: PortalSettings, now = new Date()): Promise<number> {
  let done = 0;
  for (const action of actions) {
    const [seen] = await db.select({ id: portalActions.id }).from(portalActions).where(eq(portalActions.id, action.id)).limit(1);
    if (seen) continue;
    let ok = true;
    let message: string;
    try {
      message = await db.transaction((tx) => execute(tx, action, settings, now));
    } catch (error) {
      ok = false;
      message = error instanceof TRPCError ? error.message : "No se pudo procesar la solicitud. Comunícate con la clínica.";
      if (!(error instanceof TRPCError)) console.error("App del paciente:", error);
    }
    await db.insert(portalActions).values({ id: action.id, patientId: action.patientId, type: action.type, payload: action.payload, ok, message }).onConflictDoNothing();
    done++;
  }
  return done;
}

/* ───────────── Una ronda de sincronización ───────────── */

export type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface SyncOutcome {
  ok: boolean;
  error: string | null;
  patients: number;
  actions: number;
  activated: number;
}

export async function syncOnce(database: Database, dataDir: string, fetchImpl: Fetch = fetch as unknown as Fetch): Promise<SyncOutcome> {
  const { db } = database;
  const settings = await getPortalSettings(db);
  const outcome: SyncOutcome = { ok: false, error: null, patients: 0, actions: 0, activated: 0 };
  const finish = async (error: string | null) => {
    outcome.ok = error === null;
    outcome.error = error;
    const latest = await getPortalSettings(db);
    await setSetting(db, "portal", { ...latest, lastError: error, ...(error === null ? { lastSyncAt: new Date().toISOString() } : {}) });
    return outcome;
  };
  const key = readPortalKey(dataDir);
  if (!settings.enabled || !settings.url || !key) return finish("La app del paciente no está configurada.");

  // Si se atendió algo, se hace otra ronda enseguida para que el paciente vea la respuesta sin esperar.
  for (let round = 0; round < 2; round++) {
    const body = await buildSyncRequest(db, settings);
    outcome.patients = body.patients.length;
    let response: Awaited<ReturnType<Fetch>>;
    try {
      response = await fetchImpl(`${settings.url.replace(/\/+$/, "")}/api/sync`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      return finish("No se pudo conectar con el servicio de la app. Revisa el internet de la clínica y la dirección configurada.");
    }
    if (response.status === 401 || response.status === 403) return finish("El servicio de la app rechazó la clave de enlace.");
    if (!response.ok) return finish(`El servicio de la app respondió con un error (${response.status}).`);
    const parsed = portalSyncResponse.safeParse(await response.json().catch(() => null));
    if (!parsed.success) return finish("El servicio de la app respondió algo que no se entiende. Puede ser una versión distinta.");

    // Lo que se envió como respuesta ya llegó: no hace falta repetirlo.
    if (body.results.length) {
      await db.update(portalActions).set({ reportedAt: new Date() }).where(inArray(portalActions.id, body.results.map((r) => r.actionId)));
    }
    for (const patientId of parsed.data.activated) {
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(portalAccess).where(eq(portalAccess.patientId, patientId)).limit(1);
        if (!row || row.status !== "invitado") return;
        await tx.update(portalAccess).set({ status: "activo", activatedAt: new Date(), codeHash: null, codeExpiresAt: null }).where(eq(portalAccess.patientId, patientId));
        await audit(tx, { username: APP_USER, action: "portal.activated", entity: "patient", entityId: patientId });
        outcome.activated++;
      });
    }
    const processed = await processActions(db, parsed.data.actions, settings);
    outcome.actions += processed;
    if (processed === 0 && parsed.data.activated.length === 0) break;
  }
  return finish(null);
}

let kick: (() => void) | null = null;
/** Pide una sincronización ya, sin esperar al minuto: para que el paciente vea enseguida lo que la clínica acaba de hacer. */
export function kickPortalSync(): void {
  kick?.();
}

/**
 * Sincroniza cada minuto mientras la app esté configurada y, además, se queda escuchando al
 * servicio: en cuanto un paciente pide algo (una cita, una firma, una ambulancia), sincroniza en
 * el momento en vez de esperar al siguiente minuto. Devuelve cómo detenerlo.
 */
export function startPortalSync(database: Database, dataDir: string): () => void {
  let running = false;
  let stopped = false;
  const ready = async () => {
    const settings = await getPortalSettings(database.db);
    const key = readPortalKey(dataDir);
    return settings.enabled && settings.url && key ? { settings, key } : null;
  };
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const on = await ready();
      if (on) {
        const before = on.settings.lastError;
        const result = await syncOnce(database, dataDir);
        if (result.error && result.error !== before) console.error(`  App del paciente: ${result.error}`);
        if (!result.error && before) console.log("  App del paciente: conexión restablecida.");
      }
    } catch (error) {
      console.error("App del paciente:", error);
    } finally {
      running = false;
    }
  };
  const listen = async () => {
    const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());
    while (!stopped) {
      try {
        const on = await ready();
        if (!on) {
          await pause(30_000);
          continue;
        }
        const response = await fetch(`${on.settings.url.replace(/\/+$/, "")}/api/sync/wait`, { headers: { authorization: `Bearer ${on.key}` }, signal: AbortSignal.timeout(40_000) });
        if (!response.ok) {
          await pause(30_000);
          continue;
        }
        const body = (await response.json().catch(() => null)) as { pending?: boolean } | null;
        if (body?.pending && !stopped) await tick();
      } catch {
        // Sin internet o servicio caído: la sincronización de cada minuto sigue intentando.
        await pause(15_000);
      }
    }
  };
  const timer = setInterval(tick, 60_000);
  timer.unref();
  setTimeout(() => void tick().then(listen), 5_000).unref();
  // Si llega un pedido mientras otra ronda está en curso, se repite al terminar.
  kick = () => setTimeout(() => void tick().then(() => (running ? undefined : tick())), 300).unref();
  return () => {
    stopped = true;
    kick = null;
    clearInterval(timer);
  };
}
