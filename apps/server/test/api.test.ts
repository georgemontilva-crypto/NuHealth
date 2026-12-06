import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config as baseConfig } from "../src/config";
import { openDatabase, type Database } from "../src/db/client";
import { resolveSession } from "../src/lib/sessions";
import { createCaller } from "../src/router";

/**
 * Pruebas de la API completa contra una base real.
 * Por defecto usan PostgreSQL embebido en memoria; con TEST_DATABASE_URL usan un PostgreSQL instalado (base vacía).
 */

const config = { ...baseConfig };
let database: Database;

async function callerFor(token?: string) {
  const session = token ? await resolveSession(database.db, config, token) : null;
  return createCaller({
    db: database.db,
    config,
    engine: database.engine,
    user: session?.user ?? null,
    sessionId: session?.sessionId ?? null,
  });
}

const ADMIN = { username: "admin", password: "ClaveSegura2026" };
const patient = {
  docType: "V" as const,
  docNumber: "12.345.678",
  firstName: "María",
  lastName: "González",
  birthDate: "1990-05-14",
  sex: "F" as const,
  phone: "0414-5551234",
};

let adminToken = "";
let receptionToken = "";
let patientId = "";

beforeAll(async () => {
  database = await openDatabase(
    process.env.TEST_DATABASE_URL ? { databaseUrl: process.env.TEST_DATABASE_URL } : { memory: true },
  );
}, 120_000);

afterAll(async () => {
  await database.close();
});

describe("configuración inicial", () => {
  it("empieza sin configurar", async () => {
    const api = await callerFor();
    expect((await api.system.status()).initialized).toBe(false);
  });

  it("rechaza una contraseña débil", async () => {
    const api = await callerFor();
    await expect(
      api.system.setup({ clinicName: "Clínica Demo", fullName: "Ana Pérez", username: "admin", password: "corta" }),
    ).rejects.toThrow();
  });

  it("crea la clínica y el administrador una sola vez", async () => {
    const api = await callerFor();
    const { token } = await api.system.setup({ clinicName: "Clínica Demo", fullName: "Ana Pérez", ...ADMIN });
    adminToken = token;
    const status = await api.system.status();
    expect(status.initialized).toBe(true);
    expect(status.clinicName).toBe("Clínica Demo");
    await expect(
      api.system.setup({ clinicName: "Otra", fullName: "Otro Admin", username: "otro", password: "ClaveSegura2026" }),
    ).rejects.toThrow(/ya fue configurado/);
  });
});

describe("sesiones", () => {
  it("sin sesión no se puede consultar nada", async () => {
    const api = await callerFor();
    await expect(api.auth.me()).rejects.toThrow(/sesión/);
    await expect(api.patients.list({})).rejects.toThrow(/sesión/);
  });

  it("inicia sesión con la contraseña correcta", async () => {
    const api = await callerFor();
    const { token } = await api.auth.login(ADMIN);
    const me = await (await callerFor(token)).auth.me();
    expect(me.username).toBe("admin");
    expect(me.permissions).toContain("users.manage");
  });

  it("un token inventado no abre sesión", async () => {
    expect(await resolveSession(database.db, config, "token-falso")).toBeNull();
  });

  it("bloquea la cuenta tras cinco intentos fallidos", async () => {
    const admin = await callerFor(adminToken);
    await admin.users.create({ fullName: "Luis Caja", username: "luis", role: "caja", password: "ClaveSegura2026" });
    const api = await callerFor();
    for (let i = 0; i < 5; i++) {
      await expect(api.auth.login({ username: "luis", password: "incorrecta" })).rejects.toThrow(/incorrectos/);
    }
    await expect(api.auth.login({ username: "luis", password: "ClaveSegura2026" })).rejects.toThrow(/bloqueada/);
    const listed = (await admin.users.list()).find((u) => u.username === "luis");
    expect(listed?.locked).toBe(true);
  });

  it("cerrar sesión invalida el token", async () => {
    const { token } = await (await callerFor()).auth.login(ADMIN);
    await (await callerFor(token)).auth.logout();
    expect(await resolveSession(database.db, config, token)).toBeNull();
  });

  it("la sesión caduca por inactividad", async () => {
    const { token } = await (await callerFor()).auth.login(ADMIN);
    await database.db.execute(sql`update sessions set last_seen_at = now() - interval '2 hours'`);
    expect(await resolveSession(database.db, config, token)).toBeNull();
    // La sesión del administrador también caducó: se abre una nueva para el resto de las pruebas.
    adminToken = (await (await callerFor()).auth.login(ADMIN)).token;
  });
});

describe("usuarios y permisos", () => {
  it("un rol sin permiso no administra usuarios", async () => {
    const admin = await callerFor(adminToken);
    await admin.users.create({
      fullName: "Rosa Recepción",
      username: "rosa",
      role: "recepcion",
      password: "ClaveSegura2026",
    });
    receptionToken = (await (await callerFor()).auth.login({ username: "rosa", password: "ClaveSegura2026" })).token;
    const reception = await callerFor(receptionToken);
    await expect(reception.users.list()).rejects.toThrow(/permiso/);
    await expect(reception.audit.list({})).rejects.toThrow(/permiso/);
  });

  it("no permite nombres de usuario repetidos", async () => {
    const admin = await callerFor(adminToken);
    await expect(
      admin.users.create({ fullName: "Rosa Dos", username: "rosa", role: "caja", password: "ClaveSegura2026" }),
    ).rejects.toThrow(/ya existe/);
  });

  it("siempre queda un administrador activo", async () => {
    const admin = await callerFor(adminToken);
    const me = await admin.auth.me();
    await expect(admin.users.update({ id: me.id, role: "medico" })).rejects.toThrow(/al menos un administrador/);
    await expect(admin.users.update({ id: me.id, active: false })).rejects.toThrow(/propia cuenta/);
  });

  it("desactivar un usuario cierra sus sesiones", async () => {
    const admin = await callerFor(adminToken);
    await admin.users.create({ fullName: "Temporal Uno", username: "temp", role: "caja", password: "ClaveSegura2026" });
    const { token } = await (await callerFor()).auth.login({ username: "temp", password: "ClaveSegura2026" });
    const temp = (await admin.users.list()).find((u) => u.username === "temp");
    await admin.users.update({ id: temp!.id, active: false });
    expect(await resolveSession(database.db, config, token)).toBeNull();
    await expect((await callerFor()).auth.login({ username: "temp", password: "ClaveSegura2026" })).rejects.toThrow();
  });
});

describe("pacientes", () => {
  it("recepción registra un paciente y el documento se normaliza", async () => {
    const reception = await callerFor(receptionToken);
    const created = await reception.patients.create(patient);
    patientId = created.id;
    expect(created.recordNumber).toBeGreaterThan(0);
    const full = await reception.patients.get({ id: patientId });
    expect(full.docNumber).toBe("12345678");
    expect(full.email).toBeNull();
  });

  it("rechaza un documento duplicado", async () => {
    const reception = await callerFor(receptionToken);
    await expect(reception.patients.create({ ...patient, docNumber: "12345678" })).rejects.toThrow(/Ya existe/);
  });

  it("exige documento salvo que se marque sin documento", async () => {
    const reception = await callerFor(receptionToken);
    await expect(reception.patients.create({ ...patient, docNumber: "" })).rejects.toThrow();
    const baby = await reception.patients.create({
      docType: "SD",
      firstName: "Bebé",
      lastName: "González",
      guardianName: "María González",
      guardianDoc: "12345678",
    });
    expect(baby.recordNumber).toBeGreaterThan(0);
  });

  it("busca por nombre, documento y número de historia", async () => {
    const reception = await callerFor(receptionToken);
    expect((await reception.patients.list({ q: "maría gonz" })).total).toBe(1);
    expect((await reception.patients.list({ q: "12.345" })).total).toBe(1);
    expect((await reception.patients.list({ q: "gonzález" })).total).toBe(2);
    expect((await reception.patients.list({ q: "100%_no" })).total).toBe(0);
    expect((await reception.patients.list({})).items.length).toBe(2);
  });

  it("un rol de solo lectura no modifica pacientes", async () => {
    const admin = await callerFor(adminToken);
    await admin.users.create({ fullName: "Pedro Farmacia", username: "pedro", role: "farmacia", password: "ClaveSegura2026" });
    const { token } = await (await callerFor()).auth.login({ username: "pedro", password: "ClaveSegura2026" });
    const pharmacy = await callerFor(token);
    expect((await pharmacy.patients.list({})).total).toBe(2);
    await expect(pharmacy.patients.update({ id: patientId, data: patient })).rejects.toThrow(/permiso/);
  });

  it("actualiza la ficha y registra qué campos cambiaron", async () => {
    const reception = await callerFor(receptionToken);
    await reception.patients.update({ id: patientId, data: { ...patient, allergies: "Penicilina" } });
    const full = await reception.patients.get({ id: patientId });
    expect(full.allergies).toBe("Penicilina");
    const admin = await callerFor(adminToken);
    const log = await admin.audit.list({});
    const entry = log.items.find((e) => e.action === "patient.updated");
    expect(entry?.detail).toMatchObject({ fields: ["allergies"] });
  });
});

describe("auditoría", () => {
  it("registra cada consulta a una ficha", async () => {
    const admin = await callerFor(adminToken);
    const log = await admin.audit.list({ pageSize: 200 });
    const views = log.items.filter((e) => e.action === "patient.viewed" && e.entityId === patientId);
    expect(views.length).toBe(2);
    expect(views[0]?.username).toBe("rosa");
  });

  it("la cadena de hashes está íntegra", async () => {
    const admin = await callerFor(adminToken);
    const check = await admin.audit.verify();
    expect(check.ok).toBe(true);
    expect(check.entries).toBeGreaterThan(10);
  });

  it("la base rechaza modificar o borrar el registro", async () => {
    await expect(database.db.execute(sql`update audit_log set username = 'otro' where id = 1`)).rejects.toThrow();
    await expect(database.db.execute(sql`delete from audit_log where id = 1`)).rejects.toThrow();
    const admin = await callerFor(adminToken);
    expect((await admin.audit.verify()).ok).toBe(true);
  });
});

describe("panel", () => {
  it("resume pacientes, usuarios y actividad según el rol", async () => {
    const admin = await callerFor(adminToken);
    const summary = await admin.dashboard.summary();
    expect(summary.patientsTotal).toBe(2);
    expect(summary.patientsThisMonth).toBe(2);
    expect(summary.registrations).toHaveLength(14);
    expect(summary.registrations.at(-1)?.count).toBe(2);
    expect(summary.eventsToday).toBeGreaterThan(0);
    expect(summary.recentPatients).toHaveLength(2);

    const reception = await callerFor(receptionToken);
    const limited = await reception.dashboard.summary();
    expect(limited.eventsToday).toBeNull();
    expect(limited.recentActivity).toHaveLength(0);
  });

  it("solo el administrador cambia los datos de la clínica", async () => {
    const reception = await callerFor(receptionToken);
    await expect(reception.clinic.update({ name: "Otra" })).rejects.toThrow(/permiso/);
    const admin = await callerFor(adminToken);
    await admin.clinic.update({ name: "Clínica Demo", taxId: "J-12345678-9", phone: "0261-5550000" });
    expect((await admin.clinic.get()).taxId).toBe("J-12345678-9");
  });
});
