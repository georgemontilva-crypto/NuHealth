import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { config as baseConfig } from "../src/config";
import { openDatabase, type Database } from "../src/db/client";
import { adoptEmbeddedData } from "../src/lib/adoptEmbedded";
import { verifyChain } from "../src/lib/audit";
import { resolveSession } from "../src/lib/sessions";
import { createCaller } from "../src/router";
import { SAMPLE_PATIENT } from "./helpers";

const adminUrl = process.env.TEST_DATABASE_URL;
const caller = async (database: Database, dataDir: string, token?: string) => {
  const config = { ...baseConfig, dataDir, licensePublicKey: null };
  const session = token ? await resolveSession(database.db, config, token) : null;
  return createCaller({ database, db: database.db, config, engine: database.engine, serverId: "NH-TEST-AAAA-BBBB", user: session?.user ?? null, sessionId: session?.sessionId ?? null });
};

describe("paso de la base embebida a PostgreSQL completo", () => {
  it("con la base embebida no hay nada que pasar", async () => {
    const memory = await openDatabase({ memory: true });
    expect(await adoptEmbeddedData(memory, os.tmpdir())).toEqual({ moved: false, rows: 0, kept: null });
    await memory.close();
  });

  // Necesita un PostgreSQL de verdad: corre cuando se define TEST_DATABASE_URL (en la integración continua).
  it.runIf(adminUrl)("pasa la clínica completa, conserva la instalación y deja la base vieja guardada", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-motor-"));
    const name = `nuhealth_motor_${randomBytes(5).toString("hex")}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`create database ${name}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${name}`;
    try {
      // Clínica funcionando sobre la base embebida.
      const embedded = await openDatabase({ dataDir });
      const { token } = await (await caller(embedded, dataDir)).system.setup({ clinicName: "Clínica Demo", fullName: "Ana Pérez", username: "admin", password: "ClaveSegura2026" });
      const api = await caller(embedded, dataDir, token);
      const patient = await api.patients.create({ ...SAMPLE_PATIENT, allergies: "Penicilina" });
      const bed = await api.inpatient.saveBed({ name: "Cama 1" });
      const installedBefore = (await embedded.db.execute<{ value: unknown }>("select value from settings where key = 'install'" as never)).rows[0]?.value;
      await embedded.close();

      // Llega la versión con PostgreSQL completo.
      const postgres = await openDatabase({ databaseUrl: url.toString() });
      try {
        const result = await adoptEmbeddedData(postgres, dataDir);
        expect(result.moved).toBe(true);
        expect(result.rows).toBeGreaterThan(3);
        expect(fs.existsSync(path.join(dataDir, "pg"))).toBe(false);
        expect(fs.existsSync(result.kept!)).toBe(true);

        const login = await (await caller(postgres, dataDir)).auth.login({ username: "admin", password: "ClaveSegura2026" });
        const moved = await caller(postgres, dataDir, login.token);
        expect((await moved.patients.get({ id: patient.id })).allergies).toBe("Penicilina");
        expect((await moved.inpatient.beds()).map((b) => b.id)).toEqual([bed.id]);
        expect((await moved.system.status()).engine).toBe("postgres");
        expect((await verifyChain(postgres.db)).ok).toBe(true);
        // Mismo equipo: no empieza un periodo de prueba nuevo.
        const installedAfter = (await postgres.db.execute<{ value: unknown }>("select value from settings where key = 'install'" as never)).rows[0]?.value;
        expect(installedAfter).toEqual(installedBefore);
        // La numeración sigue donde iba.
        expect((await moved.patients.create({ ...SAMPLE_PATIENT, docNumber: "555" })).recordNumber).toBe(2);
        // Arrancar otra vez no repite el traspaso.
        expect((await adoptEmbeddedData(postgres, dataDir)).moved).toBe(false);
      } finally {
        await postgres.close();
      }
    } finally {
      await admin.query(`drop database if exists ${name} with (force)`);
      await admin.end();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  }, 180_000);
});
