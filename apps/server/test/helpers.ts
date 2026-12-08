import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { config as baseConfig, type Config } from "../src/config";
import { openDatabase, type Database } from "../src/db/client";
import { resolveSession } from "../src/lib/sessions";
import { createCaller } from "../src/router";

/**
 * Entorno de prueba aislado: base propia y carpeta de datos temporal.
 * Por defecto usa PostgreSQL embebido en memoria; con TEST_DATABASE_URL crea una base nueva
 * en ese servidor PostgreSQL y la borra al cerrar.
 */
export interface TestEnv {
  database: Database;
  config: Config;
  serverId: string;
  dataDir: string;
  /** `from`: equipo desde el que se llama (dirección de red, y si es la propia computadora del servidor). */
  callerFor: (token?: string, from?: { ip: string; local?: boolean }) => Promise<ReturnType<typeof createCaller>>;
  close: () => Promise<void>;
}

export const ADMIN = { username: "admin", password: "ClaveSegura2026" };
export const SERVER_ID = "NH-TEST-AAAA-BBBB";

export async function makeEnv(overrides: Partial<Config> = {}, migrationsFolder?: string): Promise<TestEnv> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-prueba-"));
  const config: Config = { ...baseConfig, dataDir, licensePublicKey: null, ...overrides };

  let database: Database;
  let dropDatabase = async () => {};
  const adminUrl = process.env.TEST_DATABASE_URL;
  if (adminUrl) {
    const name = `nuhealth_prueba_${randomBytes(6).toString("hex")}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`create database ${name}`);
    await admin.end();
    const url = new URL(adminUrl);
    url.pathname = `/${name}`;
    database = await openDatabase({ databaseUrl: url.toString(), migrationsFolder });
    dropDatabase = async () => {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      await client.query(`drop database if exists ${name} with (force)`);
      await client.end();
    };
  } else {
    database = await openDatabase({ memory: true, migrationsFolder });
  }

  return {
    database,
    config,
    serverId: SERVER_ID,
    dataDir,
    async callerFor(token, from) {
      const session = token ? await resolveSession(database.db, config, token) : null;
      return createCaller({
        database,
        db: database.db,
        config,
        engine: database.engine,
        serverId: SERVER_ID,
        user: session?.user ?? null,
        sessionId: session?.sessionId ?? null,
        ...(from ? { connection: { secure: true, local: from.local ?? false, ip: from.ip, tls: null } } : {}),
      });
    },
    async close() {
      await database.close();
      await dropDatabase();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Configura la clínica de prueba y devuelve el token del administrador. */
export async function setupClinic(env: TestEnv): Promise<string> {
  const api = await env.callerFor();
  const { token } = await api.system.setup({ clinicName: "Clínica Demo", fullName: "Ana Pérez", ...ADMIN });
  return token;
}

export const SAMPLE_PATIENT = {
  docType: "V" as const,
  docNumber: "12.345.678",
  firstName: "María",
  lastName: "González",
  birthDate: "1990-05-14",
  sex: "F" as const,
  phone: "0414-5551234",
};
