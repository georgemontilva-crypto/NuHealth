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
  server = http.createServer(createPortal(store, { syncKey: KEY, uiDir: null, sessionDays: 30 })).listen(0, "127.0.0.1");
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
    await admin.portal.save({ ...settings, enabled: true, url: base, key: "clave-equivocada-0000000000000", emergencyPhone: "0212-5550911", booking: { ...settings.booking, days: [0, 1, 2, 3, 4, 5, 6], from: "07:00", to: "19:00" } });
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

  it("al retirar el acceso, la cuenta y sus datos desaparecen de la nube", async () => {
    const admin = await clinic.callerFor(adminToken);
    await admin.portal.revoke({ patientId: maria });
    await sync();
    expect((await api("/api/me", { token: mariaToken })).status).toBe(401);
    expect((await api("/api/login", { body: { document: "V-12.345.678", password: PASSWORD } })).status).toBe(401);
    for (const table of ["patients", "accounts", "sessions", "actions", "invites"]) {
      expect((await store.query(`select 1 from ${table}`)).rows).toHaveLength(0);
    }
    // Se le puede dar acceso de nuevo, con un código nuevo.
    const invite = await admin.portal.invite({ patientId: maria });
    expect(invite.code).not.toBe(mariaCode);
  });
});
