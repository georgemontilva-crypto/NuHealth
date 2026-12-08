import fs from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { clinic, patients } from "../src/db/schema";
import { audit, verifyChain } from "../src/lib/audit";
import {
  BACKUP_TABLES,
  EXCLUDED_TABLES,
  BackupError,
  buildBackup,
  defaultBackupDir,
  generateRecoveryKey,
  isBackupDue,
  listBackups,
  normalizeRecoveryKey,
  parseBackup,
  partialMigrations,
  readBackupKey,
  readHeader,
  restoreBackup,
  runScheduledBackup,
  schemaTags,
  type BackupSettings,
} from "../src/lib/backup";
import { hashPassword } from "../src/lib/security";
import { migrationsFolder } from "../src/paths";
import { ADMIN, SAMPLE_PATIENT, SERVER_ID, makeEnv, setupClinic, type TestEnv } from "./helpers";

let source: TestEnv;
let adminToken = "";
let recoveryKey = "";
let backupBytes: Buffer;
const extra: TestEnv[] = [];

/** Entorno adicional que se cierra solo al terminar. */
async function freshEnv(...args: Parameters<typeof makeEnv>) {
  const env = await makeEnv(...args);
  extra.push(env);
  return env;
}

beforeAll(async () => {
  source = await makeEnv();
  adminToken = await setupClinic(source);
  const admin = await source.callerFor(adminToken);
  await admin.patients.create(SAMPLE_PATIENT);
  await admin.patients.create({ docType: "V", docNumber: "9876543", firstName: "Carlos", lastName: "Rodríguez" });
}, 120_000);

afterAll(async () => {
  await source.close();
  for (const env of extra) await env.close();
});

describe("clave de recuperación", () => {
  it("tiene 24 caracteres en grupos de 4 y se normaliza al escribirla", () => {
    const key = generateRecoveryKey();
    expect(key).toMatch(/^([A-HJ-NP-Z2-9]{4}-){5}[A-HJ-NP-Z2-9]{4}$/);
    expect(normalizeRecoveryKey(key.toLowerCase().replace(/-/g, " "))).toBe(key.replace(/-/g, ""));
  });

  it("rechaza claves con formato incorrecto", () => {
    expect(() => normalizeRecoveryKey("ABCD-1234")).toThrow(BackupError);
    expect(() => normalizeRecoveryKey("0000-0000-0000-0000-0000-0000")).toThrow(/formato/);
  });
});

describe("crear respaldos", () => {
  it("el respaldo cubre todas las tablas de la base", async () => {
    const result = await source.database.db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    const known = new Set<string>([...BACKUP_TABLES, ...EXCLUDED_TABLES]);
    const missing = result.rows.map((r) => r.tablename).filter((t) => !known.has(t));
    expect(missing).toEqual([]);
  });

  it("solo quien administra respaldos puede usarlos", async () => {
    const admin = await source.callerFor(adminToken);
    await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: "ClaveSegura2026" });
    const { token } = await (await source.callerFor()).auth.login({ username: "rosa", password: "ClaveSegura2026" });
    const reception = await source.callerFor(token);
    await expect(reception.backups.status()).rejects.toThrow(/permiso/);
    await expect(reception.backups.runNow()).rejects.toThrow(/permiso/);
  });

  it("antes de activarlos no se puede respaldar", async () => {
    const admin = await source.callerFor(adminToken);
    expect((await admin.backups.status()).enabled).toBe(false);
    await expect(admin.backups.runNow()).rejects.toThrow(/no están activados/);
  });

  it("al activarlos entrega la clave y crea el primer respaldo", async () => {
    const admin = await source.callerFor(adminToken);
    const enabled = await admin.backups.enable();
    recoveryKey = enabled.recoveryKey;
    expect(recoveryKey).toMatch(/^([A-Z2-9]{4}-){5}[A-Z2-9]{4}$/);
    expect(readBackupKey(source.dataDir)).toBe(recoveryKey);

    const status = await admin.backups.status();
    expect(status.enabled).toBe(true);
    expect(status.overdue).toBe(false);
    expect(status.files).toHaveLength(1);
    expect(status.files[0]?.name).toBe(enabled.file.name);
    backupBytes = fs.readFileSync(path.join(status.dir, enabled.file.name));

    // Activar de nuevo no cambia la clave.
    expect((await admin.backups.enable()).recoveryKey).toBe(recoveryKey);
  });

  it("el archivo no deja ver datos de pacientes ni de usuarios", () => {
    // La cabecera va sin cifrar y solo trae nombres de tablas y conteos; los datos van después, cifrados.
    const { header, headLength } = readHeader(backupBytes);
    const text = backupBytes.subarray(headLength).toString("latin1");
    for (const secret of ["González", "Gonz", "12345678", "argon2", "admin"]) expect(text).not.toContain(secret);
    expect(JSON.stringify(header)).not.toMatch(/González|12345678|argon2/);
    expect(header.clinic).toBe("Clínica Demo");
    expect(header.tables.patients).toBe(2);
    expect(header.schema).toEqual(schemaTags(migrationsFolder));
  });

  it("con otra clave o con el archivo alterado no se puede leer", () => {
    expect(() => parseBackup(backupBytes, generateRecoveryKey())).toThrow(/no corresponde/);

    const flipped = Buffer.from(backupBytes);
    flipped[flipped.length - 40] = flipped[flipped.length - 40]! ^ 0xff;
    expect(() => parseBackup(flipped, recoveryKey)).toThrow(/alterado/);

    // Cambiar la cabecera (por ejemplo, el nombre de la clínica) también invalida el archivo.
    const forged = Buffer.from(backupBytes.toString("latin1").replace("Demo", "Otra"), "latin1");
    expect(() => parseBackup(forged, recoveryKey)).toThrow(/alterado/);

    expect(() => parseBackup(Buffer.from("esto no es un respaldo"), recoveryKey)).toThrow(/no es un respaldo/);
  });

  it("ver la clave otra vez exige la contraseña y queda auditado", async () => {
    const admin = await source.callerFor(adminToken);
    await expect(admin.backups.revealKey({ password: "incorrecta" })).rejects.toThrow(/contraseña/);
    expect((await admin.backups.revealKey({ password: ADMIN.password })).recoveryKey).toBe(recoveryKey);
    const log = await admin.audit.list({ pageSize: 200 });
    expect(log.items.some((e) => e.action === "backup.key_revealed")).toBe(true);
    expect(log.items.some((e) => e.action === "backup.created")).toBe(true);
  });

  it("conserva solo la cantidad de respaldos configurada", async () => {
    const admin = await source.callerFor(adminToken);
    await admin.backups.configure({ dir: "", auto: true, hour: 12, keep: 3 });
    for (let i = 0; i < 4; i++) await admin.backups.runNow();
    const files = await listBackups(defaultBackupDir(source.dataDir));
    expect(files).toHaveLength(3);
    expect(new Set(files.map((f) => f.name)).size).toBe(3);
  });

  it("rechaza una carpeta de destino en la que no se puede escribir", async () => {
    const admin = await source.callerFor(adminToken);
    const blocked = path.join(source.dataDir, "archivo-no-carpeta");
    fs.writeFileSync(blocked, "x");
    await expect(admin.backups.configure({ dir: path.join(blocked, "sub"), auto: true, hour: 12, keep: 3 })).rejects.toThrow(
      /No se puede escribir/,
    );
  });
});

describe("respaldo automático", () => {
  const base: BackupSettings = {
    dir: null,
    auto: true,
    hour: 12,
    keep: 30,
    lastAt: null,
    lastFile: null,
    lastError: null,
    lastAttemptAt: null,
    restoreTestAt: null,
    restoreTestFile: null,
    restoreTestError: null,
  };
  const at = (iso: string) => new Date(iso);

  it("toca una vez al día a partir de la hora configurada", () => {
    expect(isBackupDue(base, at("2026-12-07T11:59:00"))).toBe(false);
    expect(isBackupDue(base, at("2026-12-07T12:00:00"))).toBe(true);
    expect(isBackupDue({ ...base, lastAt: at("2026-12-07T12:01:00").toISOString() }, at("2026-12-07T18:00:00"))).toBe(false);
    expect(isBackupDue({ ...base, lastAt: at("2026-12-06T12:01:00").toISOString() }, at("2026-12-07T12:30:00"))).toBe(true);
    expect(isBackupDue({ ...base, auto: false }, at("2026-12-07T15:00:00"))).toBe(false);
  });

  it("tras un fallo espera media hora antes de reintentar", () => {
    const failed = { ...base, lastAttemptAt: at("2026-12-07T12:00:00").toISOString(), lastError: "disco" };
    expect(isBackupDue(failed, at("2026-12-07T12:10:00"))).toBe(false);
    expect(isBackupDue(failed, at("2026-12-07T12:31:00"))).toBe(true);
  });

  it("crea el respaldo del día y no lo repite", async () => {
    const tomorrowNoon = new Date();
    tomorrowNoon.setDate(tomorrowNoon.getDate() + 1);
    tomorrowNoon.setHours(13, 0, 0, 0);
    // Hoy ya hay respaldo: no toca.
    expect(await runScheduledBackup(source.database, source.dataDir, new Date())).toBeNull();
    // Mañana después de la hora configurada: toca.
    const file = await runScheduledBackup(source.database, source.dataDir, tomorrowNoon);
    expect(file?.name).toMatch(/\.nhbak$/);
    const admin = await source.callerFor(adminToken);
    const log = await admin.audit.list({ pageSize: 200 });
    const entry = log.items.find((e) => e.action === "backup.created");
    expect(entry?.detail).toMatchObject({ automatic: true });
    expect(entry?.username).toBeNull();
  });
});

describe("restaurar", () => {
  it("no restaura sobre un sistema que ya tiene datos", async () => {
    await expect(restoreBackup(source.database, backupBytes, recoveryKey)).rejects.toThrow(/ya tiene datos/);
  });

  it("no toca la base si la clave es incorrecta", async () => {
    const target = await freshEnv();
    await expect(restoreBackup(target.database, backupBytes, generateRecoveryKey())).rejects.toThrow(/no corresponde/);
    expect((await (await target.callerFor()).system.status()).initialized).toBe(false);
  });

  it("restaura todo en una instalación nueva", async () => {
    const target = await freshEnv();
    const header = await restoreBackup(target.database, backupBytes, recoveryKey.toLowerCase(), target.dataDir);
    expect(header.clinic).toBe("Clínica Demo");

    // Mismas cuentas y mismos pacientes.
    const { token } = await (await target.callerFor()).auth.login(ADMIN);
    const admin = await target.callerFor(token);
    const list = await admin.patients.list({});
    expect(list.total).toBe(2);
    expect(list.items.map((p) => p.docNumber).sort()).toEqual(["12345678", "9876543"]);

    // El número de historia sigue donde iba.
    const created = await admin.patients.create({ docType: "V", docNumber: "555", firstName: "Nuevo", lastName: "Paciente" });
    expect(created.recordNumber).toBe(3);

    // La auditoría llega íntegra y deja constancia de la restauración.
    const check = await admin.audit.verify();
    expect(check.ok).toBe(true);
    const log = await admin.audit.list({ pageSize: 200 });
    expect(log.items.some((e) => e.action === "backup.restored")).toBe(true);
    expect(log.items.some((e) => e.action === "system.setup")).toBe(true);

    // La misma clave sigue sirviendo en el equipo nuevo, y las sesiones viejas no se restauran.
    expect(readBackupKey(target.dataDir)).toBe(recoveryKey);
    expect((await admin.backups.runNow()).name).toMatch(/\.nhbak$/);
    const sessions = await target.database.db.execute<{ n: number }>(sql`select count(*)::int as n from sessions`);
    expect(sessions.rows[0]?.n).toBe(1);
  });

  it("restaura un respaldo de una versión anterior y aplica las migraciones que faltan", async () => {
    // Sistema "viejo": solo con la primera migración (sin tabla de ajustes).
    const oldFolder = partialMigrations(migrationsFolder, ["0000_inicial"]);
    const old = await freshEnv({}, oldFolder);
    const { db } = old.database;
    await db.insert(clinic).values({ id: 1, name: "Clínica Antigua" });
    // Con SQL directo: la tabla de usuarios de esa versión no tenía las columnas que se agregaron después.
    const inserted = await db.execute<{ id: string; username: string }>(
      sql`insert into users (username, full_name, role, password_hash)
          values ('vieja', 'Admin Antigua', 'admin', ${await hashPassword(ADMIN.password)}) returning id, username`,
    );
    const admin = inserted.rows[0]!;
    await db.insert(patients).values({ docType: "V", docNumber: "111", firstName: "Paciente", lastName: "Antiguo" });
    await db.transaction((tx) => audit(tx, { user: admin, action: "patient.created", entity: "patient" }));

    const key = generateRecoveryKey();
    const { header, bytes } = await buildBackup(old.database, key);
    expect(header.schema).toEqual(["0000_inicial"]);
    expect(header.tables.settings).toBeUndefined();

    const target = await freshEnv();
    await restoreBackup(target.database, bytes, key, target.dataDir);
    const tables = await target.database.db.execute<{ tablename: string }>(
      sql`select tablename from pg_tables where schemaname = 'public'`,
    );
    expect(tables.rows.map((r) => r.tablename)).toEqual(expect.arrayContaining(["settings", "appointments"]));

    const { token } = await (await target.callerFor()).auth.login({ username: "vieja", password: ADMIN.password });
    const api = await target.callerFor(token);
    expect((await api.clinic.get()).name).toBe("Clínica Antigua");
    expect((await api.patients.list({})).total).toBe(1);
    expect((await verifyChain(target.database.db)).ok).toBe(true);
    expect((await api.backups.enable()).file.name).toMatch(/\.nhbak$/);
  });

  it("rechaza un respaldo hecho con una versión más nueva", async () => {
    const oldFolder = partialMigrations(migrationsFolder, ["0000_inicial"]);
    const old = await freshEnv({}, oldFolder);
    await expect(restoreBackup(old.database, backupBytes, recoveryKey)).rejects.toThrow(/versión más nueva/);
  });
});

describe("por HTTP", () => {
  it("descarga con sesión de administrador y restaura en un servidor nuevo", async () => {
    const sourceServer = createApp(source.database, source.config, SERVER_ID).listen(0);
    const target = await freshEnv();
    const targetServer = createApp(target.database, target.config, SERVER_ID).listen(0);
    const url = (server: typeof sourceServer, route: string) => `http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`;
    try {
      const name = (await listBackups(defaultBackupDir(source.dataDir)))[0]!.name;

      const anonymous = await fetch(url(sourceServer, `/api/backups/${name}`));
      expect(anonymous.status).toBe(403);
      const traversal = await fetch(url(sourceServer, `/api/backups/${encodeURIComponent("../backup.key")}`), {
        headers: { authorization: `Bearer ${adminToken}` },
      });
      expect(traversal.status).toBe(404);

      const download = await fetch(url(sourceServer, `/api/backups/${name}`), { headers: { authorization: `Bearer ${adminToken}` } });
      expect(download.status).toBe(200);
      const file = Buffer.from(await download.arrayBuffer());

      const wrong = await fetch(url(targetServer, "/api/restore"), {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-recovery-key": generateRecoveryKey() },
        body: file,
      });
      expect(wrong.status).toBe(400);
      expect(((await wrong.json()) as { error: string }).error).toMatch(/no corresponde/);

      const restored = await fetch(url(targetServer, "/api/restore"), {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-recovery-key": recoveryKey },
        body: file,
      });
      expect(restored.status).toBe(200);
      expect(((await restored.json()) as { clinic: string }).clinic).toBe("Clínica Demo");

      // Ya hay datos: una segunda restauración se rechaza.
      const again = await fetch(url(targetServer, "/api/restore"), {
        method: "POST",
        headers: { "content-type": "application/octet-stream", "x-recovery-key": recoveryKey },
        body: file,
      });
      expect(again.status).toBe(400);
      expect((await (await target.callerFor()).system.status()).initialized).toBe(true);
    } finally {
      sourceServer.close();
      targetServer.close();
    }
  });
});
