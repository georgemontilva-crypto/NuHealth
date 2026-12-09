import { sql } from "drizzle-orm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncOnce } from "../../server/src/lib/portalSync";
import { totpCode, totpStep } from "../../server/src/lib/totp";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "../../server/test/helpers";
import { createPortal } from "../src/app";
import { openStore, type Store } from "../src/db";

/**
 * Prueba de punta a punta: una clínica (NuHealth) y el servicio de la app, hablando por HTTP
 * como en la vida real. La clínica llama; el servicio nunca llama a la clínica.
 */
const KEY = "clave-de-enlace-de-prueba-0123456789";
const PASSWORD = "ClaveSegura2026";

const outbox: { to: string; subject: string; text: string }[] = [];
let clinic: TestEnv;
let store: Store;
let server: http.Server;
let base = "";
let adminToken = "";
let doctorId = "";
let maria = "";
let jose = "";
let mariaCode = "";
let mariaToken = "";

const api = async (path: string, options: { method?: string; token?: string; body?: unknown } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method: options.method ?? (options.body ? "POST" : "GET"),
    headers: { ...(options.body ? { "content-type": "application/json" } : {}), ...(options.token ? { authorization: `Bearer ${options.token}` } : {}) },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
};
const sync = () => syncOnce(clinic.database, clinic.dataDir);

beforeAll(async () => {
  // Con PORTAL_TEST_DATABASE_URL la prueba corre contra un PostgreSQL de verdad, en un esquema propio.
  const url = process.env.PORTAL_TEST_DATABASE_URL;
  if (url) {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query("drop schema if exists app_paciente_prueba cascade; create schema app_paciente_prueba");
    await admin.end();
    store = await openStore({ databaseUrl: `${url}${url.includes("?") ? "&" : "?"}options=-c%20search_path%3Dapp_paciente_prueba` });
  } else {
    store = await openStore({ memory: true });
  }
  server = http.createServer(createPortal(store, { syncKey: KEY, uiDir: null, sessionDays: 30, mailer: async (mail) => void outbox.push(mail) })).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  clinic = await makeEnv();
  adminToken = await setupClinic(clinic);
  const admin = await clinic.callerFor(adminToken);
  doctorId = (await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD, specialty: "Medicina interna" })).id;
  maria = (await admin.patients.create(SAMPLE_PATIENT)).id;
  jose = (await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "9.876.543", firstName: "José", lastName: "Rivas" })).id;
}, 120_000);

afterAll(async () => {
  server.close();
  await clinic.close();
  await store.close();
});

describe("enlace entre la clínica y la app", () => {
  it("sin configurar no sincroniza, y no se activa sin dirección y clave", async () => {
    const admin = await clinic.callerFor(adminToken);
    expect(await sync()).toMatchObject({ ok: false, error: "La app del paciente no está configurada." });
    const settings = await admin.portal.settings();
    await expect(admin.portal.save({ ...settings, enabled: true, url: "", key: "" })).rejects.toThrow(/dirección del servicio y la clave/);
    await expect(admin.portal.invite({ patientId: maria })).rejects.toThrow(/no está activada/);
  });

  it("una clave de enlace equivocada no entra", async () => {
    const admin = await clinic.callerFor(adminToken);
    const settings = await admin.portal.settings();
    await admin.portal.save({ ...settings, autoInvite: false, enabled: true, url: base, key: "clave-equivocada-0000000000000", emergencyPhone: "0212-5550911", booking: { ...settings.booking, days: [0, 1, 2, 3, 4, 5, 6], from: "07:00", to: "19:00" } });
    expect(await sync()).toMatchObject({ ok: false, error: "El servicio de la app rechazó la clave de enlace." });
    expect((await api("/api/sync", { method: "POST", body: {} })).status).toBe(401);

    await admin.portal.save({ ...(await admin.portal.settings()), key: KEY });
    const result = await sync();
    expect(result).toMatchObject({ ok: true, patients: 0 });
    // La clave no se guarda en la base ni se devuelve.
    expect(JSON.stringify(await admin.portal.settings())).not.toContain(KEY);
    expect((await admin.portal.settings()).hasKey).toBe(true);
  });

  it("la clínica entrega un código; con él y su documento el paciente crea su cuenta", async () => {
    const admin = await clinic.callerFor(adminToken);
    expect((await admin.portal.access({ patientId: maria })).status).toBe("sin_acceso");
    const invite = await admin.portal.invite({ patientId: maria });
    mariaCode = invite.code;
    expect(mariaCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await admin.portal.access({ patientId: maria })).status).toBe("invitado");

    // Antes de sincronizar, la app todavía no conoce el código.
    expect((await api("/api/activate", { body: { document: "V-12.345.678", code: mariaCode, password: PASSWORD } })).status).toBe(400);
    await sync();
    // El código en claro nunca sale de la clínica: a la nube llega solo su hash.
    const stored = await store.query<{ code_hash: string; document: string }>("select code_hash, document from invites");
    expect(stored.rows).toHaveLength(1);
    expect(stored.rows[0]?.code_hash).not.toContain(mariaCode.replace("-", ""));
    expect(stored.rows[0]?.document).toBe("V12345678");

    expect((await api("/api/activate", { body: { document: "V-12.345.678", code: "AAAA-AAAA", password: PASSWORD } })).status).toBe(400);
    expect((await api("/api/activate", { body: { document: "V-99.999.999", code: mariaCode, password: PASSWORD } })).status).toBe(400);
    expect((await api("/api/activate", { body: { document: "V-12.345.678", code: mariaCode, password: "corta" } })).status).toBe(400);
    const activated = await api("/api/activate", { body: { document: "v 12345678", code: mariaCode.toLowerCase(), password: PASSWORD } });
    expect(activated.status).toBe(200);
    mariaToken = activated.body.token;
    // El código sirve una sola vez.
    expect((await api("/api/activate", { body: { document: "V-12.345.678", code: mariaCode, password: PASSWORD } })).status).toBe(400);

    // Recién creada, la cuenta aún no tiene datos: llegan cuando la clínica sincroniza.
    expect((await api("/api/me", { token: mariaToken })).body.patient).toBeNull();
    const round = await sync();
    expect(round).toMatchObject({ ok: true, activated: 1, patients: 1 });
    expect((await admin.portal.access({ patientId: maria })).status).toBe("activo");
    const me = await api("/api/me", { token: mariaToken });
    expect(me.body.patient).toMatchObject({ firstName: "María", lastName: "González", recordNumber: 1 });
    expect(me.body.clinic).toMatchObject({ name: "Clínica Demo", emergencyPhone: "0212-5550911" });
  });

  it("solo viajan a la nube los pacientes con la app activa", async () => {
    const rows = await store.query<{ patient_id: string }>("select patient_id from patients");
    expect(rows.rows.map((r) => r.patient_id)).toEqual([maria]);
    expect(JSON.stringify((await store.query("select data from patients")).rows)).not.toContain("Rivas");
  });

  it("entra con documento y contraseña; sin sesión no ve nada; varios fallos frenan", async () => {
    expect((await api("/api/me")).status).toBe(401);
    expect((await api("/api/me", { token: "inventado" })).status).toBe(401);
    expect((await api("/api/login", { body: { document: "V-12.345.678", password: PASSWORD } })).status).toBe(200);
    // La gente escribe el número sin la letra del tipo de documento: también entra.
    expect((await api("/api/login", { body: { document: "12345678", password: PASSWORD } })).status).toBe(200);
    expect((await api("/api/login", { body: { document: "12.345.678", password: "otra-clave-000" } })).status).toBe(401);
    for (let i = 0; i < 8; i++) expect((await api("/api/login", { body: { document: "V-5.555.555", password: "adivinando" } })).status).toBe(401);
    expect((await api("/api/login", { body: { document: "V-5.555.555", password: "adivinando" } })).status).toBe(429);
  });

  it("los resultados aparecen en la app solo cuando el laboratorio los valida", async () => {
    const admin = await clinic.callerFor(adminToken);
    const testId = (await admin.lab.saveTest({ name: "Glicemia", unit: "mg/dL", reference: "70 - 100" })).id!;
    const order = await admin.lab.request({ patientId: maria, items: [{ testId, name: "Glicemia" }], notes: "" });
    const full = await admin.lab.get({ id: order.id });
    const results = { id: order.id, results: full.items.map((i) => ({ itemId: i.id, result: "132", flag: "alto" as const })), labNotes: "Muestra en ayunas." };
    // Cargados pero sin validar: todavía no se publican.
    await admin.lab.saveResults(results);
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.patient.labOrders).toEqual([]);

    await admin.lab.validate(results);
    await sync();
    const labs = (await api("/api/me", { token: mariaToken })).body.patient.labOrders;
    expect(labs).toHaveLength(1);
    expect(labs[0]).toMatchObject({ number: 1, notes: "Muestra en ayunas.", items: [{ name: "Glicemia", result: "132", unit: "mg/dL", reference: "70 - 100", flag: "alto" }] });
  });

  it("el paciente pide una cita en un horario libre y la clínica la agenda", async () => {
    const admin = await clinic.callerFor(adminToken);
    const me = await api("/api/me", { token: mariaToken });
    expect(me.body.booking.doctors).toEqual([{ id: doctorId, name: "Dra. Laura Méndez", specialty: "Medicina interna" }]);
    const slot = me.body.booking.slots[5];
    expect(slot.doctorId).toBe(doctorId);

    // Un horario inventado no pasa.
    expect((await api("/api/actions", { token: mariaToken, body: { type: "appointment.request", payload: { ...slot, startsAt: "2031-01-01T03:00:00.000Z", modality: "presencial" } } })).status).toBe(409);
    const asked = await api("/api/actions", { token: mariaToken, body: { type: "appointment.request", payload: { ...slot, modality: "virtual", reason: "Control de tensión" } } });
    expect(asked).toMatchObject({ status: 200, body: { status: "pendiente" } });
    // Mientras espera respuesta, ese horario no se le ofrece a nadie más.
    const again = await api("/api/me", { token: mariaToken });
    expect(again.body.booking.slots.some((s: any) => s.startsAt === slot.startsAt)).toBe(false);
    expect(again.body.requests[0]).toMatchObject({ type: "appointment.request", status: "pendiente" });

    expect(await sync()).toMatchObject({ ok: true, actions: 1 });
    const agenda = await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) });
    expect(agenda).toHaveLength(1);
    expect(agenda[0]).toMatchObject({ patientId: maria, doctorId, status: "programada", modality: "virtual", origin: "app", reason: "Control de tensión" });
    expect(agenda[0]?.startsAt.toISOString()).toBe(slot.startsAt);

    const after = await api("/api/me", { token: mariaToken });
    expect(after.body.requests[0]).toMatchObject({ status: "aceptada", message: "Tu cita quedó agendada." });
    expect(after.body.patient.appointments).toHaveLength(1);
    expect(after.body.patient.appointments[0]).toMatchObject({ status: "programada", modality: "virtual", doctorName: "Dra. Laura Méndez" });
    // Ese horario ya no está libre.
    expect(after.body.booking.slots.some((s: any) => s.startsAt === slot.startsAt)).toBe(false);
  });

  it("si recepción ocupa el horario antes de sincronizar, la clínica gana y el paciente recibe la explicación", async () => {
    const admin = await clinic.callerFor(adminToken);
    const slot = (await api("/api/me", { token: mariaToken })).body.booking.slots[9];
    await api("/api/actions", { token: mariaToken, body: { type: "appointment.request", payload: { ...slot, modality: "presencial" } } });
    await admin.agenda.create({ patientId: jose, doctorId, startsAt: new Date(slot.startsAt), durationMinutes: 30, reason: "", notes: "" });
    await sync();
    const me = await api("/api/me", { token: mariaToken });
    expect(me.body.requests[0]).toMatchObject({ status: "rechazada" });
    expect(me.body.requests[0].message).toMatch(/Elige otro/);
    expect(me.body.patient.appointments).toHaveLength(1);
  });

  it("el paciente confirma y cancela su cita desde la app; no puede tocar citas ajenas", async () => {
    const admin = await clinic.callerFor(adminToken);
    const mine = (await api("/api/me", { token: mariaToken })).body.patient.appointments[0];
    const agenda = await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) });
    const others = agenda.find((a) => a.patientId === jose)!;
    expect((await api("/api/actions", { token: mariaToken, body: { type: "appointment.cancel", payload: { appointmentId: others.id } } })).status).toBe(409);

    await api("/api/actions", { token: mariaToken, body: { type: "appointment.confirm", payload: { appointmentId: mine.id } } });
    expect((await api("/api/actions", { token: mariaToken, body: { type: "appointment.confirm", payload: { appointmentId: mine.id } } })).status).toBe(409);
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.patient.appointments[0].status).toBe("confirmada");

    await api("/api/actions", { token: mariaToken, body: { type: "appointment.cancel", payload: { appointmentId: mine.id } } });
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.patient.appointments[0].status).toBe("cancelada");
    const log = (await admin.audit.list({ pageSize: 100 })).items.filter((e) => e.action.startsWith("portal.appointment")).map((e) => [e.action, e.username]);
    expect(log).toEqual([
      ["portal.appointment_cancelled", "app-del-paciente"],
      ["portal.appointment_confirmed", "app-del-paciente"],
      ["portal.appointment_requested", "app-del-paciente"],
    ]);
  });

  it("una petición repetida por la red no se ejecuta dos veces", async () => {
    const admin = await clinic.callerFor(adminToken);
    const before = (await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) })).length;
    // La nube olvida que ya recibió las respuestas: vuelve a entregar las mismas peticiones.
    await store.query("update actions set resolved_at = null, ok = null");
    await sync();
    expect((await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) })).length).toBe(before);
  });

  it("recepción comprueba la identidad con el código de la app, sin internet", async () => {
    const admin = await clinic.callerFor(adminToken);
    const secret = (await api("/api/me", { token: mariaToken })).body.patient.checkinSecret;
    const code = totpCode(secret, totpStep());
    await expect(admin.portal.checkin({ patientId: maria, code: "000000" })).rejects.toThrow(/no coincide/);
    await expect(admin.portal.checkin({ patientId: jose, code })).rejects.toThrow(/no tiene la app activa/);
    await expect(admin.portal.checkin({ patientId: maria, code })).resolves.toEqual({ ok: true });
    // El mismo código no vale dos veces.
    await expect(admin.portal.checkin({ patientId: maria, code })).rejects.toThrow(/no coincide/);
  });

  it("si la clínica se queda sin internet sigue trabajando, y al volver se pone al día", async () => {
    const offline = await syncOnce(clinic.database, clinic.dataDir, async () => {
      throw new Error("sin red");
    });
    expect(offline).toMatchObject({ ok: false });
    expect(offline.error).toMatch(/No se pudo conectar/);
    const admin = await clinic.callerFor(adminToken);
    expect((await admin.portal.settings()).lastError).toMatch(/No se pudo conectar/);
    await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "333" });
    expect(await sync()).toMatchObject({ ok: true });
    expect((await admin.portal.settings()).lastError).toBeNull();
  });

  it("el paciente firma un consentimiento desde la app y la firma queda en el documento", async () => {
    const admin = await clinic.callerFor(adminToken);
    const body = "Yo, María González, declaro que me explicaron el procedimiento de endoscopia digestiva, sus riesgos y alternativas, y autorizo que se realice.";
    const cert = await admin.certificates.issue({ patientId: maria, kind: "consentimiento", title: "Consentimiento informado", body, restFrom: null, restDays: null });
    const constancia = await admin.certificates.issue({ patientId: maria, kind: "constancia", title: "Constancia de asistencia", body: "Se hace constar que asistió a consulta.", restFrom: null, restDays: null });
    await expect(admin.portal.requestApproval({ certificateId: constancia.id })).rejects.toThrow(/no existe/);

    const offer = await admin.portal.approvals({ patientId: maria });
    expect(offer.consents.map((c) => c.id)).toEqual([cert.id]);
    const request = await admin.portal.requestApproval({ certificateId: cert.id });
    await expect(admin.portal.requestApproval({ certificateId: cert.id })).rejects.toThrow(/esperando su respuesta/);
    expect((await admin.portal.approvals({ patientId: maria })).consents).toEqual([]);
    await sync();

    const shown = (await api("/api/me", { token: mariaToken })).body.patient.approvals;
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ id: request.id, kind: "consentimiento", title: "Consentimiento informado", body, status: "pendiente", by: "Ana Pérez" });
    const signature = `data:image/png;base64,${Buffer.from("firma de prueba").toString("base64")}`;
    const sign = (payload: Record<string, unknown>) => api("/api/actions", { token: mariaToken, body: { type: "approval.accept", payload: { approvalId: request.id, signerName: "María González", ...payload } } });
    // Sin firma, con otra huella o con algo que no es una imagen, no pasa.
    expect((await sign({ hash: shown[0].hash })).status).toBe(409);
    expect((await sign({ hash: "0".repeat(64), signature })).status).toBe(409);
    expect((await sign({ hash: shown[0].hash, signature: "data:text/html;base64,PHNjcmlwdD4=" })).status).toBe(400);
    expect((await sign({ hash: shown[0].hash, signature })).status).toBe(200);
    expect((await sign({ hash: shown[0].hash, signature })).status).toBe(409);
    await sync();

    const after = (await api("/api/me", { token: mariaToken })).body;
    expect(after.patient.approvals[0]).toMatchObject({ status: "aprobado" });
    expect(after.requests[0]).toMatchObject({ type: "approval.accept", status: "aceptada", message: "Tu firma quedó registrada." });
    expect(after.requests[0].payload.signature).toBeNull();
    const doc = await admin.certificates.get({ id: cert.id });
    expect(doc.appSignature).toMatchObject({ signerName: "María González", image: signature });
    const mine = (await admin.portal.approvals({ patientId: maria })).requests[0];
    expect(mine).toMatchObject({ status: "aprobado", signerName: "María González" });
    // Una firma registrada no se borra ni se cambia, ni desde la aplicación ni directo en la base.
    await expect(admin.portal.cancelApproval({ id: request.id })).rejects.toThrow(/ya respondió/);
    await expect(clinic.database.db.execute(sql`update portal_approvals set signer_name = 'Otra persona'`)).rejects.toThrow();
    await expect(clinic.database.db.execute(sql`delete from portal_approvals`)).rejects.toThrow();
  });

  it("si la clínica anula el documento antes de la firma, la app ya no lo ofrece y la firma tardía no vale", async () => {
    const admin = await clinic.callerFor(adminToken);
    const cert = await admin.certificates.issue({ patientId: maria, kind: "consentimiento", title: "Consentimiento de anestesia", body: "Autorizo la anestesia general explicada por el equipo médico.", restFrom: null, restDays: null });
    const request = await admin.portal.requestApproval({ certificateId: cert.id });
    await sync();
    const shown = (await api("/api/me", { token: mariaToken })).body.patient.approvals.find((a: any) => a.id === request.id);
    // El paciente firma en su teléfono, pero la clínica anula el documento antes de sincronizar.
    await api("/api/actions", { token: mariaToken, body: { type: "approval.accept", payload: { approvalId: request.id, hash: shown.hash, signerName: "María González", signature: "data:image/png;base64,AAAA" } } });
    await admin.certificates.void({ id: cert.id, reason: "Se cambió el procedimiento" });
    await sync();
    const me = (await api("/api/me", { token: mariaToken })).body;
    expect(me.requests[0]).toMatchObject({ status: "rechazada", message: "La clínica anuló este documento." });
    expect(me.patient.approvals.some((a: any) => a.id === request.id)).toBe(false);
    expect((await admin.certificates.get({ id: cert.id })).appSignature).toBeNull();
  });

  it("el paciente ve un cobro con su detalle y lo aprueba o no desde la app", async () => {
    const admin = await clinic.callerFor(adminToken);
    await admin.billing.configure({ base: "USD", accepted: ["VES"] });
    const consulta = (await admin.billing.saveService({ name: "Consulta de medicina interna", priceMinor: 4000 })).id!;
    const eco = (await admin.billing.saveService({ name: "Ecografía abdominal", priceMinor: 6500 })).id!;
    const first = await admin.billing.create({ patientId: maria, items: [{ serviceId: consulta, description: "Consulta de medicina interna", quantity: 1, unitPriceMinor: 4000 }, { serviceId: eco, description: "Ecografía abdominal", quantity: 2, unitPriceMinor: 6500 }], notes: "" });
    const second = await admin.billing.create({ patientId: maria, items: [{ serviceId: eco, description: "Ecografía abdominal", quantity: 1, unitPriceMinor: 6500 }], notes: "" });
    expect((await admin.portal.approvals({ patientId: maria })).charges).toHaveLength(2);
    const a = await admin.portal.requestApproval({ chargeId: first.id });
    const b = await admin.portal.requestApproval({ chargeId: second.id });
    await sync();

    const list = (await api("/api/me", { token: mariaToken })).body.patient.approvals;
    const mine = list.find((x: any) => x.id === a.id);
    expect(mine).toMatchObject({ kind: "cobro", status: "pendiente", body: "" });
    expect(mine.charge.items).toHaveLength(2);
    expect(mine.charge.items[1]).toMatchObject({ description: "Ecografía abdominal", quantity: 2 });
    expect(mine.charge.total).toMatch(/170/);
    // Aprobar un cobro no necesita firma dibujada; rechazarlo lleva el motivo.
    expect((await api("/api/actions", { token: mariaToken, body: { type: "approval.accept", payload: { approvalId: a.id, hash: mine.hash, signerName: "María González" } } })).status).toBe(200);
    expect((await api("/api/actions", { token: mariaToken, body: { type: "approval.decline", payload: { approvalId: b.id, reason: "No pedí esa ecografía" } } })).status).toBe(200);
    await sync();

    const staff = (await admin.portal.approvals({ patientId: maria })).requests;
    expect(staff.find((r) => r.id === a.id)).toMatchObject({ status: "aprobado", signerName: "María González" });
    expect(staff.find((r) => r.id === b.id)).toMatchObject({ status: "rechazado", declineReason: "No pedí esa ecografía" });
    // El rechazado se puede volver a pedir; el aprobado, no.
    expect((await admin.portal.approvals({ patientId: maria })).charges.map((c) => c.id)).toEqual([second.id]);
    const log = (await admin.audit.list({ pageSize: 100 })).items.map((e) => e.action);
    expect(log).toEqual(expect.arrayContaining(["portal.consent_signed", "portal.charge_approved", "portal.charge_declined", "portal.approval_requested"]));
  });

  it("cita virtual: el paciente y el profesional se encuentran en la sala, y nadie más entra", async () => {
    const admin = await clinic.callerFor(adminToken);
    const laura = await clinic.callerFor((await (await clinic.callerFor()).auth.login({ username: "laura", password: PASSWORD })).token);
    const soon = new Date(Date.now() + 5 * 60_000);
    const virtual = await admin.agenda.create({ patientId: maria, doctorId, startsAt: soon, durationMinutes: 30, modality: "virtual", reason: "", notes: "" });
    const later = await admin.agenda.create({ patientId: maria, doctorId, startsAt: new Date(Date.now() + 3 * 86_400_000), durationMinutes: 30, modality: "virtual", reason: "", notes: "" });
    const inPerson = await admin.agenda.create({ patientId: maria, doctorId, startsAt: new Date(Date.now() + 2 * 86_400_000), durationMinutes: 30, reason: "", notes: "" });
    await expect(laura.portal.videoLink({ appointmentId: inPerson.id })).rejects.toThrow(/presencial/);
    const { url } = await laura.portal.videoLink({ appointmentId: virtual.id });
    const key = url.split("/").pop()!;
    expect(url).toBe(`${base}/#sala/${virtual.id}/${key}`);
    // La clave no viaja a la nube ni sale en la agenda: allá solo está su huella.
    await sync();
    expect(JSON.stringify((await store.query("select value from meta where key = 'rooms'")).rows)).not.toContain(key);
    expect(JSON.stringify(await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) }))).not.toContain(key);

    const call = async (path: string, who: { token?: string; key?: string }, body?: unknown) => {
      const res = await fetch(`${base}/api/call/${path}`, {
        method: body ? "POST" : "GET",
        headers: { ...(who.token ? { authorization: `Bearer ${who.token}` } : {}), ...(who.key ? { "x-sala-clave": who.key } : {}), ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any> };
    };
    const patient = { token: mariaToken };
    const doctor = { key };
    expect((await call(virtual.id, {})).status).toBe(401);
    expect((await call(virtual.id, { key: "clave-inventada-000000000000" })).status).toBe(404);
    expect((await call(inPerson.id, patient)).status).toBe(404);
    expect(await call(virtual.id, patient)).toMatchObject({ status: 200, body: { role: "paciente", open: true, doctorName: "Dra. Laura Méndez", patientName: "", peerPresent: false } });
    expect(await call(virtual.id, doctor)).toMatchObject({ status: 200, body: { role: "medico", open: true, patientName: "María González" } });
    expect((await call(virtual.id, doctor)).body.iceServers).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);
    // La sala de una cita lejana existe, pero todavía no deja entrar.
    expect(await call(later.id, patient)).toMatchObject({ status: 200, body: { open: false } });
    expect((await call(`${later.id}/send`, patient, { data: { t: "hola" } })).status).toBe(409);

    // El paciente saluda; el profesional lo recibe, incluso si ya estaba esperando.
    const waiting = call(`${virtual.id}/poll`, doctor);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect((await call(virtual.id, patient)).body.peerPresent).toBe(true);
    await call(`${virtual.id}/send`, patient, { data: { t: "hola" } });
    expect((await waiting).body.messages).toEqual([{ t: "hola" }]);
    await call(`${virtual.id}/send`, doctor, { data: { t: "oferta", sdp: "v=0" } });
    await call(`${virtual.id}/send`, doctor, { data: { t: "ice", c: { candidate: "x" } } });
    expect((await call(`${virtual.id}/poll`, patient)).body.messages).toEqual([{ t: "oferta", sdp: "v=0" }, { t: "ice", c: { candidate: "x" } }]);

    // Al cancelar la cita, la sala deja de existir.
    await admin.agenda.setStatus({ id: virtual.id, status: "cancelada" });
    await sync();
    expect((await call(virtual.id, doctor)).status).toBe(404);
    expect((await call(virtual.id, patient)).status).toBe(404);
  });

  it("ambulancia: la solicitud llega a la clínica con la ubicación y queda registrado quién la atendió", async () => {
    const admin = await clinic.callerFor(adminToken);
    const where = { lat: 10.4806, lng: -66.9036, accuracy: 18, note: "Dolor fuerte en el pecho", phone: "0414-5550123" };
    // Mientras la clínica no lo active, la app no acepta solicitudes: solo queda llamar.
    expect((await api("/api/me", { token: mariaToken })).body.clinic.ambulance).toBe(false);
    expect((await api("/api/actions", { token: mariaToken, body: { type: "ambulance.request", payload: where } })).status).toBe(409);
    await admin.portal.save({ ...(await admin.portal.settings()), key: "", ambulance: true });
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.clinic.ambulance).toBe(true);

    // Sin ubicación ni dirección no hay a dónde ir.
    expect((await api("/api/actions", { token: mariaToken, body: { type: "ambulance.request", payload: { note: "Ayuda" } } })).status).toBe(400);
    // La clínica está escuchando: se entera en el momento, sin esperar al minuto.
    const listening = fetch(`${base}/api/sync/wait`, { headers: { authorization: `Bearer ${KEY}` } }).then((r) => r.json());
    await new Promise((resolve) => setTimeout(resolve, 150));
    const started = Date.now();
    expect((await api("/api/actions", { token: mariaToken, body: { type: "ambulance.request", payload: where } })).status).toBe(200);
    expect(await listening).toEqual({ pending: true });
    expect(Date.now() - started).toBeLessThan(2000);
    expect((await fetch(`${base}/api/sync/wait`, { headers: { authorization: "Bearer otra-clave" } })).status).toBe(401);
    await sync();

    const open = await admin.portal.emergencies();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ firstName: "María", lastName: "González", lat: 10.4806, lng: -66.9036, accuracy: 18, note: "Dolor fuerte en el pecho", phone: "0414-5550123", attendedAt: null });
    const me = (await api("/api/me", { token: mariaToken })).body;
    expect(me.requests[0]).toMatchObject({ type: "ambulance.request", status: "aceptada" });
    expect(me.patient.emergencies[0]).toMatchObject({ id: open[0]!.id, attendedAt: null });

    await expect(admin.portal.attendEmergency({ id: open[0]!.id, outcome: "" })).rejects.toThrow();
    await admin.portal.attendEmergency({ id: open[0]!.id, outcome: "Ambulancia enviada; se llamó al paciente" });
    await expect(admin.portal.attendEmergency({ id: open[0]!.id, outcome: "Otra vez" })).rejects.toThrow(/ya fue atendida/);
    await expect(clinic.database.db.execute(sql`update emergency_requests set note = 'cambiada'`)).rejects.toThrow();
    await expect(clinic.database.db.execute(sql`delete from emergency_requests`)).rejects.toThrow();
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.patient.emergencies[0].attendedAt).not.toBeNull();
    const log = (await admin.audit.list({ pageSize: 100 })).items.map((e) => e.action);
    expect(log).toEqual(expect.arrayContaining(["portal.ambulance_requested", "portal.ambulance_attended"]));

    // Sin ubicación pero con dirección escrita también llega.
    expect((await api("/api/actions", { token: mariaToken, body: { type: "ambulance.request", payload: { address: "Av. Libertador, edificio Sol, piso 3" } } })).status).toBe(200);
    await sync();
    expect((await admin.portal.emergencies())[0]).toMatchObject({ lat: null, address: "Av. Libertador, edificio Sol, piso 3", attendedAt: null });
  });

  it("planes de salud: el paciente lo solicita, paga en Caja y los beneficios se habilitan con los meses pagados", async () => {
    const admin = await clinic.callerFor(adminToken);
    const benefits = [
      { name: "Consultas de medicina general", kind: "incluido" as const, limitPerYear: 12, afterMonths: 0 },
      { name: "Exámenes de laboratorio", kind: "descuento" as const, percent: 30, afterMonths: 1 },
      { name: "Hospitalización", kind: "descuento" as const, percent: 20, afterMonths: 6 },
    ];
    await expect(admin.plans.save({ name: "Plan Familiar", monthlyPriceMinor: 2500, benefits: [{ name: "Laboratorio", kind: "descuento" }] })).rejects.toThrow(/porcentaje/);
    const plan = await admin.plans.save({ name: "Plan Esencial", description: "Atención del día a día.", monthlyPriceMinor: 2500, benefits });
    await sync();
    // Mientras la clínica no los ofrezca en la app, no aparecen.
    expect((await api("/api/me", { token: mariaToken })).body.plans).toEqual([]);
    await admin.portal.save({ ...(await admin.portal.settings()), key: "", plans: true });
    await sync();

    const offered = (await api("/api/me", { token: mariaToken })).body.plans;
    expect(offered).toHaveLength(1);
    expect(offered[0]).toMatchObject({ id: plan.id, name: "Plan Esencial" });
    expect(offered[0].price).toMatch(/25,00 al mes/);
    expect(offered[0].benefits.map((b: any) => [b.name, b.detail, b.afterMonths])).toEqual([
      ["Consultas de medicina general", "Incluido · hasta 12 veces al año", 0],
      ["Exámenes de laboratorio", "30 % de descuento", 1],
      ["Hospitalización", "20 % de descuento", 6],
    ]);

    expect((await api("/api/actions", { token: mariaToken, body: { type: "plan.request", payload: { planId: plan.id } } })).status).toBe(200);
    await sync();
    expect((await admin.plans.requests()).map((r) => [r.firstName, r.planName, r.origin])).toEqual([["María", "Plan Esencial", "app"]]);
    let mine = (await api("/api/me", { token: mariaToken })).body.patient.membership;
    expect(mine).toMatchObject({ planName: "Plan Esencial", status: "solicitada", monthsPaid: 0, paidThrough: null });
    expect(mine.benefits.every((b: any) => !b.unlocked)).toBe(true);
    expect((await api("/api/actions", { token: mariaToken, body: { type: "plan.request", payload: { planId: plan.id } } })).status).toBe(409);

    // Sin pagar no puede agendar por el plan.
    const slot = (await api("/api/me", { token: mariaToken })).body.booking.slots[20];
    expect((await api("/api/actions", { token: mariaToken, body: { type: "appointment.request", payload: { ...slot, modality: "presencial", coverage: "plan" } } })).status).toBe(409);

    // La mensualidad se carga a Caja; cuenta cuando queda pagada.
    const bill = await admin.plans.charge({ patientId: maria, months: 2 });
    await expect(admin.plans.charge({ patientId: maria, months: 1 })).rejects.toThrow(/sin pagar/);
    expect(await admin.plans.membership({ patientId: maria })).toMatchObject({ status: "solicitada", monthsPaid: 0, monthsPending: 2 });
    await admin.billing.pay({ chargeId: bill.id, currency: "USD", amountMinor: 5000, method: "efectivo" });
    const state = await admin.plans.membership({ patientId: maria });
    expect(state).toMatchObject({ status: "activa", monthsPaid: 2, monthsPending: 0 });
    expect(state!.benefits.map((b) => b.unlocked)).toEqual([true, true, false]);
    expect((await admin.plans.requests())).toEqual([]);
    await sync();
    mine = (await api("/api/me", { token: mariaToken })).body.patient.membership;
    expect(mine).toMatchObject({ status: "activa", monthsPaid: 2 });
    expect(mine.paidThrough > new Date(Date.now() + 50 * 86_400_000).toISOString().slice(0, 10)).toBe(true);
    expect(mine.benefits.map((b: any) => b.unlocked)).toEqual([true, true, false]);

    // Ya al día, agenda por el plan y la clínica lo ve en la cita.
    expect((await api("/api/actions", { token: mariaToken, body: { type: "appointment.request", payload: { ...slot, modality: "presencial", coverage: "plan" } } })).status).toBe(200);
    await sync();
    const booked = (await admin.agenda.list({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 20 * 86_400_000) })).find((a) => a.startsAt.toISOString() === slot.startsAt);
    expect(booked).toMatchObject({ coverage: "plan", origin: "app" });

    // Con seis meses pagados se habilita lo que tiene plazo de espera.
    const more = await admin.plans.charge({ patientId: maria, months: 4 });
    await admin.billing.pay({ chargeId: more.id, currency: "USD", amountMinor: 10000, method: "efectivo" });
    expect((await admin.plans.membership({ patientId: maria }))!.benefits.map((b) => b.unlocked)).toEqual([true, true, true]);

    await admin.plans.cancel({ patientId: maria, reason: "Lo pidió el paciente" });
    await sync();
    expect((await api("/api/me", { token: mariaToken })).body.patient.membership).toBeNull();
  });

  it("la app instalada en el teléfono puede llamar al servicio; otras páginas no", async () => {
    const preflight = await fetch(`${base}/api/me`, { method: "OPTIONS", headers: { origin: "https://localhost", "access-control-request-method": "GET", "access-control-request-headers": "authorization" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://localhost");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    const fromApp = await fetch(`${base}/api/me`, { headers: { origin: "capacitor://localhost", authorization: `Bearer ${mariaToken}` } });
    expect(fromApp.status).toBe(200);
    expect(fromApp.headers.get("access-control-allow-origin")).toBe("capacitor://localhost");
    const fromElsewhere = await fetch(`${base}/api/me`, { headers: { origin: "https://otra-pagina.example", authorization: `Bearer ${mariaToken}` } });
    expect(fromElsewhere.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("al registrar un paciente sale con su código, y con su correo crea la cuenta y recupera la contraseña", async () => {
    const admin = await clinic.callerFor(adminToken);
    expect((await api("/api/config")).body).toEqual({ emailAccess: true });
    // Con el acceso automático apagado, registrar no entrega código.
    expect((await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "4.000.001" })).app).toBeNull();
    await admin.portal.save({ ...(await admin.portal.settings()), key: "", autoInvite: true });
    const ana = await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "5.111.222", firstName: "Ana", lastName: "Torres", email: "Ana.Torres@Correo.com" });
    expect(ana.app?.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(ana.app?.byEmail).toBe(true);
    expect((await admin.portal.access({ patientId: ana.id })).status).toBe("invitado");
    await sync();

    // Pide el código por correo, sin pasar por recepción.
    outbox.length = 0;
    expect((await api("/api/email-code", { body: { document: "5111222" } })).body).toEqual({ ok: true });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe("ana.torres@correo.com");
    const code = /\b(\d{6})\b/.exec(outbox[0]!.text)![1]!;
    expect(outbox[0]!.subject).toContain(code);
    // Un documento que no existe recibe la misma respuesta y ningún correo.
    expect((await api("/api/email-code", { body: { document: "V-77.777.777" } })).body).toEqual({ ok: true });
    expect(outbox).toHaveLength(1);
    // En la nube el código queda solo como huella.
    expect(JSON.stringify((await store.query("select * from email_codes")).rows)).not.toContain(code);

    expect((await api("/api/email-activate", { body: { document: "V-5.111.222", code: "000000", password: PASSWORD } })).status).toBe(400);
    const activated = await api("/api/email-activate", { body: { document: "5.111.222", code, password: PASSWORD } });
    expect(activated.status).toBe(200);
    expect((await api("/api/email-activate", { body: { document: "V-5.111.222", code, password: PASSWORD } })).status).toBe(400);
    await sync();
    expect((await admin.portal.access({ patientId: ana.id })).status).toBe("activo");
    expect((await api("/api/me", { token: activated.body.token })).body.patient).toMatchObject({ firstName: "Ana", lastName: "Torres" });

    // Olvidó la contraseña: otro código al correo, y la sesión anterior deja de valer.
    outbox.length = 0;
    await api("/api/email-code", { body: { document: "V-5.111.222" } });
    const again = /\b(\d{6})\b/.exec(outbox[0]!.text)![1]!;
    const reset = await api("/api/email-activate", { body: { document: "V-5.111.222", code: again, password: "OtraClave2027x" } });
    expect(reset.status).toBe(200);
    expect((await api("/api/me", { token: activated.body.token })).status).toBe(401);
    expect((await api("/api/login", { body: { document: "V-5.111.222", password: "OtraClave2027x" } })).status).toBe(200);
    expect((await api("/api/login", { body: { document: "V-5.111.222", password: PASSWORD } })).status).toBe(401);

    // No se pueden pedir códigos sin parar.
    await api("/api/email-code", { body: { document: "V-5.111.222" } });
    expect((await api("/api/email-code", { body: { document: "V-5.111.222" } })).status).toBe(429);

    // Sin correo en la ficha no hay correo que enviar; y al retirar el acceso, tampoco.
    await admin.portal.revoke({ patientId: ana.id });
    await sync();
    expect((await api("/api/login", { body: { document: "V-5.111.222", password: "OtraClave2027x" } })).status).toBe(401);
  });

  it("el código de activación vale escribiendo el documento sin la letra, y el código con o sin guion", async () => {
    const admin = await clinic.callerFor(adminToken);
    const luis = await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "23858926", firstName: "Luis", lastName: "Paredes", email: "" });
    const code = luis.app!.code;
    await sync();
    expect((await store.query<{ document: string }>("select document from invites where patient_id = $1", [luis.id])).rows[0]?.document).toBe("V23858926");
    const created = await api("/api/activate", { body: { document: "23858926", code: code.replace("-", "").toLowerCase(), password: PASSWORD } });
    expect(created.status).toBe(200);
    await sync();
    expect((await api("/api/me", { token: created.body.token })).body.patient).toMatchObject({ firstName: "Luis", document: "V23858926" });
    expect((await api("/api/login", { body: { document: "23.858.926", password: PASSWORD } })).status).toBe(200);
    expect((await api("/api/login", { body: { document: "V-23858926", password: PASSWORD } })).status).toBe(200);

    // Dos pacientes con el mismo número y distinta letra: ahí sí hay que escribirla.
    const otro = await admin.patients.create({ ...SAMPLE_PATIENT, docType: "E", docNumber: "23858926", firstName: "Otto", lastName: "Meyer", email: "" });
    await sync();
    expect((await api("/api/activate", { body: { document: "23858926", code: otro.app!.code, password: PASSWORD } })).status).toBe(400);
    expect((await api("/api/activate", { body: { document: "E-23858926", code: otro.app!.code, password: PASSWORD } })).status).toBe(200);
  });

  it("al retirar el acceso, la cuenta y sus datos desaparecen de la nube", async () => {
    const admin = await clinic.callerFor(adminToken);
    await admin.portal.revoke({ patientId: maria });
    await sync();
    expect((await api("/api/me", { token: mariaToken })).status).toBe(401);
    expect((await api("/api/login", { body: { document: "V-12.345.678", password: PASSWORD } })).status).toBe(401);
    for (const table of ["patients", "accounts", "sessions", "actions"]) {
      expect((await store.query(`select 1 from ${table} where patient_id = $1`, [maria])).rows).toHaveLength(0);
    }
    expect((await store.query("select 1 from invites where patient_id = $1", [maria])).rows).toHaveLength(0);
    // Se le puede dar acceso de nuevo, con un código nuevo.
    const invite = await admin.portal.invite({ patientId: maria });
    expect(invite.code).not.toBe(mariaCode);
  });
});
