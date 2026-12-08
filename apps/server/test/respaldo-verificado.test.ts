import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { openDatabase } from "../src/db/client";
import { buildBackup, generateRecoveryKey, isRestoreTestDue, parseBackup, restoreBackup, testRestore } from "../src/lib/backup";
import { storeDocument } from "../src/routers/documents";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let patientId = "";

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  patientId = (await (await env.callerFor(adminToken)).patients.create(SAMPLE_PATIENT)).id;
  createApp(env.database, env.config, env.serverId);
}, 120_000);
afterAll(() => env.close());

describe("respaldos verificados", () => {
  it("la prueba de restauración no corre sin respaldos", async () => {
    const admin = await env.callerFor(adminToken);
    const result = await admin.backups.testRestore();
    expect(result).toMatchObject({ ok: false, error: "Los respaldos todavía no están activados." });
  });

  it("restaura el último respaldo en una base temporal y confirma que está completo, sin tocar los datos", async () => {
    const admin = await env.callerFor(adminToken);
    await admin.backups.enable();
    const before = (await admin.patients.list({})).total;
    const result = await admin.backups.testRestore();
    expect(result.ok).toBe(true);
    expect(result.rows).toBeGreaterThan(3);
    expect(result.file).toMatch(/\.nhbak$/);
    expect((await admin.patients.list({})).total).toBe(before);

    const status = await admin.backups.status();
    expect(status.restoreTest).toMatchObject({ file: result.file, error: null });
    const log = (await admin.audit.list({ pageSize: 20 })).items.find((e) => e.action === "backup.restore_tested");
    expect(log?.detail).toMatchObject({ ok: true, automatic: false });
  });

  it("detecta un respaldo dañado", async () => {
    const admin = await env.callerFor(adminToken);
    const status = await admin.backups.status();
    const file = path.join(status.dir, status.files[0]!.name);
    const bytes = fs.readFileSync(file);
    bytes[bytes.length - 40] = bytes[bytes.length - 40]! ^ 0xff;
    fs.writeFileSync(file, bytes);
    const result = await admin.backups.testRestore();
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/alterado|dañado/);
    expect((await admin.backups.status()).restoreTest?.error).toBeTruthy();
    // Un respaldo nuevo vuelve a dejar todo en orden.
    await admin.backups.runNow();
    expect((await admin.backups.testRestore()).ok).toBe(true);
  });

  it("la prueba se repite cada semana", () => {
    const base = { dir: null, auto: true, hour: 12, keep: 30, lastFile: null, lastError: null, lastAttemptAt: null, restoreTestFile: null, restoreTestError: null };
    const now = new Date("2026-03-20T12:00:00Z");
    expect(isRestoreTestDue({ ...base, lastAt: null, restoreTestAt: null }, now)).toBe(false);
    expect(isRestoreTestDue({ ...base, lastAt: "2026-03-20T10:00:00Z", restoreTestAt: null }, now)).toBe(true);
    expect(isRestoreTestDue({ ...base, lastAt: "2026-03-20T10:00:00Z", restoreTestAt: "2026-03-15T10:00:00Z" }, now)).toBe(false);
    expect(isRestoreTestDue({ ...base, lastAt: "2026-03-20T10:00:00Z", restoreTestAt: "2026-03-10T10:00:00Z" }, now)).toBe(true);
  });

  it("un respaldo con muchos adjuntos pesados se arma, se lee y se restaura", async () => {
    const admin = await env.callerFor(adminToken);
    const me = await admin.auth.me();
    const user = { id: me.id, username: me.username, fullName: me.fullName, role: me.role };
    // 12 adjuntos de 3 MB: unos 48 MB en base64, más que un lote de restauración.
    for (let i = 0; i < 12; i++) {
      const bytes = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(3 * 1024 * 1024, 65 + i)]);
      await storeDocument(env.database.db, user, { patientId, kind: "otro", title: `Adjunto ${i + 1}` }, bytes);
    }
    const key = generateRecoveryKey();
    const { bytes, header } = await buildBackup(env.database, key);
    expect(header.tables.patient_documents).toBe(12);
    expect(parseBackup(bytes, key).rows.get("patient_documents")).toHaveLength(12);

    const fresh = await openDatabase({ memory: true });
    try {
      await restoreBackup(fresh, bytes, key);
      const counted = await fresh.db.execute<{ n: number; total: string }>("select count(*)::int as n, sum(size_bytes)::text as total from patient_documents" as never);
      expect(counted.rows[0]).toMatchObject({ n: 12 });
      expect(Number(counted.rows[0]?.total)).toBeGreaterThan(36 * 1024 * 1024);
    } finally {
      await fresh.close();
    }
  }, 180_000);
});
