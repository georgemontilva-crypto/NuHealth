import { generateKeyPairSync, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeServerId, decodeLicense, signLicense, verifyLicense, type LicensePayload } from "../src/lib/license";
import { setSetting } from "../src/lib/settings";
import { SAMPLE_PATIENT, SERVER_ID, makeEnv, setupClinic, type TestEnv } from "./helpers";

const DAY = 86_400_000;
const pem = (pair: ReturnType<typeof generateKeyPairSync>) => ({
  publicKey: pair.publicKey.export({ type: "spki", format: "pem" }) as string,
  privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }) as string,
});
const vendor = pem(generateKeyPairSync("ed25519"));
const impostor = pem(generateKeyPairSync("ed25519"));

function license(overrides: Partial<LicensePayload> = {}, daysFromNow = 365): LicensePayload {
  const now = Date.now();
  return {
    v: 1,
    id: randomUUID(),
    clinic: "Clínica Demo",
    plan: "clinica",
    seats: 10,
    serverId: SERVER_ID,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + daysFromNow * DAY).toISOString(),
    ...overrides,
  };
}

let env: TestEnv;
let adminToken = "";
let n = 0;
/** Crea un paciente distinto cada vez: sirve para comprobar si el sistema acepta escrituras. */
const writePatient = async () =>
  (await env.callerFor(adminToken)).patients.create({ ...SAMPLE_PATIENT, docNumber: String(1000 + n++) });
const setInstall = (installedDaysAgo: number, lastSeenDaysFromNow = 0) =>
  setSetting(env.database.db, "install", {
    installedAt: new Date(Date.now() - installedDaysAgo * DAY).toISOString(),
    lastSeenAt: new Date(Date.now() + lastSeenDaysFromNow * DAY).toISOString(),
  });

beforeAll(async () => {
  env = await makeEnv({ licensePublicKey: vendor.publicKey });
  adminToken = await setupClinic(env);
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("firma", () => {
  it("una licencia firmada por el proveedor se verifica", () => {
    const payload = license();
    const code = signLicense(payload, vendor.privateKey);
    expect(code.startsWith("NH1.")).toBe(true);
    expect(verifyLicense(code, vendor.publicKey)).toEqual(payload);
    // Tolera los saltos de línea que agregan los programas de mensajería al pegarla.
    expect(verifyLicense(code.replace(/(.{40})/g, "$1\n"), vendor.publicKey)).toEqual(payload);
  });

  it("rechaza una licencia firmada con otra clave", () => {
    const forged = signLicense(license(), impostor.privateKey);
    expect(() => verifyLicense(forged, vendor.publicKey)).toThrow(/firma/);
  });

  it("rechaza una licencia con los datos cambiados", () => {
    const [prefix, , signature] = signLicense(license({ plan: "consultorio" }), vendor.privateKey).split(".");
    const better = Buffer.from(JSON.stringify(license({ plan: "clinica", seats: 99 }))).toString("base64url");
    expect(() => verifyLicense(`${prefix}.${better}.${signature}`, vendor.publicKey)).toThrow(/firma/);
    expect(() => decodeLicense("cualquier cosa")).toThrow(/formato/);
  });

  it("el código del equipo es estable y tiene el formato esperado", () => {
    const id = computeServerId(env.dataDir);
    expect(id).toMatch(/^NH-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(computeServerId(env.dataDir)).toBe(id);
  });
});

describe("estados", () => {
  it("sin clave pública corre en modo desarrollo y no restringe nada", async () => {
    const dev = await makeEnv();
    try {
      const token = await setupClinic(dev);
      const api = await dev.callerFor(token);
      expect((await api.license.status()).state).toBe("desarrollo");
      await api.patients.create(SAMPLE_PATIENT);
      await expect(api.license.install({ code: signLicense(license(), vendor.privateKey) })).rejects.toThrow(/modo desarrollo/);
    } finally {
      await dev.close();
    }
  });

  it("una instalación nueva empieza en periodo de prueba", async () => {
    const status = await (await env.callerFor(adminToken)).license.status();
    expect(status).toMatchObject({ state: "prueba", readOnly: false, daysLeft: 15, serverId: SERVER_ID });
    await writePatient();
  });

  it("al terminar la prueba queda en solo lectura, pero se puede consultar y respaldar", async () => {
    await setInstall(20);
    const admin = await env.callerFor(adminToken);
    expect(await admin.license.status()).toMatchObject({ state: "sin_licencia", readOnly: true });

    await expect(writePatient()).rejects.toThrow(/solo lectura/);
    await expect(admin.users.create({ fullName: "Otro Usuario", username: "otro", role: "caja", password: "ClaveSegura2026" })).rejects.toThrow(
      /solo lectura/,
    );
    await expect(admin.clinic.update({ name: "Nuevo nombre" })).rejects.toThrow(/solo lectura/);

    // Lo que nunca se bloquea: consultar, verificar la auditoría y sacar los datos.
    expect((await admin.patients.list({})).total).toBe(1);
    expect((await admin.audit.verify()).ok).toBe(true);
    expect((await admin.backups.enable()).file.name).toMatch(/\.nhbak$/);
    expect((await admin.dashboard.summary()).license).toMatchObject({ state: "sin_licencia", readOnly: true });
  });

  it("rechaza instalar una licencia de otro equipo o falsificada", async () => {
    const admin = await env.callerFor(adminToken);
    const other = signLicense(license({ serverId: "NH-OTRO-OTRO-OTRO" }), vendor.privateKey);
    await expect(admin.license.install({ code: other })).rejects.toThrow(/otro equipo/);
    await expect(admin.license.install({ code: signLicense(license(), impostor.privateKey) })).rejects.toThrow(/firma/);
    expect((await admin.license.status()).state).toBe("sin_licencia");
  });

  it("solo el administrador instala licencias", async () => {
    await setInstall(1);
    const admin = await env.callerFor(adminToken);
    await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: "ClaveSegura2026" });
    const { token } = await (await env.callerFor()).auth.login({ username: "rosa", password: "ClaveSegura2026" });
    const reception = await env.callerFor(token);
    await expect(reception.license.install({ code: signLicense(license(), vendor.privateKey) })).rejects.toThrow(/permiso/);
    expect((await reception.license.status()).state).toBe("prueba");
    await setInstall(20);
  });

  it("con una licencia válida vuelve a funcionar completo", async () => {
    const admin = await env.callerFor(adminToken);
    const installed = await admin.license.install({ code: signLicense(license({ plan: "centro", seats: 5 }, 30), vendor.privateKey) });
    expect(installed.plan).toBe("centro");
    expect(await admin.license.status()).toMatchObject({
      state: "activa",
      readOnly: false,
      plan: "centro",
      seats: 5,
      clinic: "Clínica Demo",
      daysLeft: 30,
    });
    await writePatient();
    const log = await admin.audit.list({ pageSize: 200 });
    expect(log.items.some((e) => e.action === "license.installed")).toBe(true);
  });

  it("vencida hace poco sigue funcionando en gracia", async () => {
    const admin = await env.callerFor(adminToken);
    await admin.license.install({ code: signLicense(license({}, -5), vendor.privateKey) });
    expect(await admin.license.status()).toMatchObject({ state: "gracia", readOnly: false, daysLeft: 10 });
    await writePatient();
  });

  it("pasada la gracia queda en solo lectura", async () => {
    const admin = await env.callerFor(adminToken);
    await admin.license.install({ code: signLicense(license({}, -20), vendor.privateKey) });
    expect(await admin.license.status()).toMatchObject({ state: "vencida", readOnly: true });
    await expect(writePatient()).rejects.toThrow(/licencia venció/);
    // Renovar la reactiva.
    await admin.license.install({ code: signLicense(license(), vendor.privateKey) });
    await writePatient();
  });

  it("una licencia de otro equipo que ya estaba guardada no cuenta, y lo explica", async () => {
    // Es lo que pasa al restaurar un respaldo en una computadora distinta.
    const admin = await env.callerFor(adminToken);
    const good = signLicense(license(), vendor.privateKey);
    await setSetting(env.database.db, "license", signLicense(license({ serverId: "NH-VIEJ-OOOO-PCPC" }), vendor.privateKey));
    await setInstall(2);
    const status = await admin.license.status();
    expect(status).toMatchObject({ state: "prueba", readOnly: false, plan: null });
    expect(status.problem).toMatch(/otro equipo/);
    await admin.license.install({ code: good });
    expect((await admin.license.status()).state).toBe("activa");
  });

  it("detecta que atrasaron el reloj del equipo", async () => {
    const admin = await env.callerFor(adminToken);
    // Un día de diferencia es normal (cambio de hora, ajuste del reloj).
    await setInstall(30, 1);
    expect((await admin.license.status()).state).toBe("activa");
    // Varios días hacia atrás no.
    await setInstall(30, 6);
    expect(await admin.license.status()).toMatchObject({ state: "reloj", readOnly: true });
    await expect(writePatient()).rejects.toThrow(/fecha del equipo/);
    await setInstall(30, 0);
    expect((await admin.license.status()).state).toBe("activa");
  });
});
