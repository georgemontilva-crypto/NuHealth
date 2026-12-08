import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { count, sql } from "drizzle-orm";
import { APP_VERSION } from "@nuhealth/shared";
import type { Database, Db } from "../db/client";
import { clinic, users } from "../db/schema";
import { audit, type AuditEntry } from "./audit";
import { readSecretFile, writeSecretFile } from "./secrets";
import { getSetting, setSetting } from "./settings";

/*
  Respaldos cifrados.

  Un respaldo es un solo archivo .nhbak:
    línea 1: "NHBAK1"
    línea 2: cabecera en JSON (sin datos de pacientes)
    resto:   contenido comprimido y cifrado con AES-256-GCM + etiqueta de autenticación

  La clave de cifrado sale de la clave de recuperación de la clínica (scrypt). La cabecera
  viaja como dato autenticado: si alguien la altera, el descifrado falla.

  El contenido es una fila por línea en JSON, tal como la entrega PostgreSQL, así que el mismo
  archivo se restaura igual en PostgreSQL instalado o embebido.
*/

const MAGIC = "NHBAK1";
const FILE_PATTERN = /^nuhealth-\d{8}-\d{6}\.nhbak$/;

/** Tablas que entran al respaldo, en el orden en que se restauran. */
export const BACKUP_TABLES = ["clinic", "users", "patients", "appointments", "consultations", "consultation_addenda", "exchange_rates", "services", "beds", "admissions", "admission_notes", "medication_orders", "medication_administrations", "charges", "charge_items", "cash_sessions", "payments", "cash_movements", "lab_tests", "lab_orders", "lab_order_items", "products", "product_lots", "dispensations", "dispensation_items", "stock_movements", "patient_documents", "certificates", "portal_access", "portal_actions", "portal_approvals", "emergency_requests", "plans", "memberships", "membership_payments", "audit_log", "settings"] as const;
/** Tablas que se dejan fuera a propósito: las sesiones abiertas no se restauran. */
export const EXCLUDED_TABLES = ["sessions"] as const;

export class BackupError extends Error {}

/* ───────────── Clave de recuperación ───────────── */

/** Alfabeto sin caracteres que se confunden al leerlos (0/O, 1/I). */
const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const KEY_LENGTH = 24;

/** Clave nueva de 120 bits con formato XXXX-XXXX-XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryKey(): string {
  const bytes = randomBytes(KEY_LENGTH);
  const chars = Array.from(bytes, (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]);
  return (chars.join("").match(/.{4}/g) ?? []).join("-");
}

/** Quita guiones y espacios y valida el formato. Lanza BackupError si la clave no es válida. */
export function normalizeRecoveryKey(input: string): string {
  const clean = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length !== KEY_LENGTH || [...clean].some((c) => !KEY_ALPHABET.includes(c))) {
    throw new BackupError("La clave de recuperación no tiene el formato correcto (24 caracteres).");
  }
  return clean;
}

const keyFile = (dataDir: string) => path.join(dataDir, "backup.key");

/** Devuelve la clave con el formato de guiones estándar. */
function generateRecoveryKeyFrom(input: string): string {
  return (normalizeRecoveryKey(input).match(/.{4}/g) ?? []).join("-");
}

/** Clave guardada en el servidor para los respaldos automáticos, o null si no se han activado. */
export function readBackupKey(dataDir: string): string | null {
  try {
    return readSecretFile(keyFile(dataDir))?.trim() || null;
  } catch (error) {
    // Protegida por otra computadora (carpeta de datos copiada): aquí no se puede abrir.
    console.error("No se pudo leer la clave de respaldo:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Crea la clave si no existe. `created` indica si se acaba de generar. */
export function ensureBackupKey(dataDir: string): { key: string; created: boolean } {
  const existing = readBackupKey(dataDir);
  if (existing) return { key: existing, created: false };
  const key = generateRecoveryKey();
  writeSecretFile(keyFile(dataDir), `${key}\n`);
  return { key, created: true };
}

function deriveKey(recoveryKey: string, salt: Buffer): Buffer {
  return scryptSync(normalizeRecoveryKey(recoveryKey), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
}

/* ───────────── Migraciones ───────────── */

interface Journal {
  entries: { idx: number; tag: string; when: number }[];
  [key: string]: unknown;
}

function readJournal(folder: string): Journal {
  return JSON.parse(fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf8")) as Journal;
}

/** Nombres de las migraciones de una carpeta, en orden. Identifican la versión del esquema. */
export function schemaTags(folder: string): string[] {
  return readJournal(folder).entries.map((e) => e.tag);
}

/** Copia temporal de la carpeta de migraciones que solo contiene las primeras `tags`. */
export function partialMigrations(folder: string, tags: string[]): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-migraciones-"));
  fs.mkdirSync(path.join(tmp, "meta"));
  const journal = readJournal(folder);
  journal.entries = journal.entries.filter((e) => tags.includes(e.tag));
  fs.writeFileSync(path.join(tmp, "meta", "_journal.json"), JSON.stringify(journal));
  for (const tag of tags) fs.copyFileSync(path.join(folder, `${tag}.sql`), path.join(tmp, `${tag}.sql`));
  return tmp;
}

/* ───────────── Crear ───────────── */

export interface BackupHeader {
  v: 1;
  app: string;
  createdAt: string;
  clinic: string | null;
  /** Migraciones aplicadas cuando se creó el respaldo. */
  schema: string[];
  /** Filas por tabla. */
  tables: Record<string, number>;
  salt: string;
  iv: string;
}

async function existingTables(db: Db): Promise<Set<string>> {
  const result = await db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
  return new Set(result.rows.map((r) => r.tablename));
}

/** Arma el respaldo en memoria a partir de una lectura consistente de la base. */
export async function buildBackup(database: Database, recoveryKey: string, schema: string[] = schemaTags(database.migrationsFolder)): Promise<{ header: BackupHeader; bytes: Buffer }> {
  // Los adjuntos pueden pesar mucho: se junta en bloques de bytes y no en una sola cadena de texto,
  // que tiene un tamaño máximo.
  const chunks: Buffer[] = [];
  const tables: Record<string, number> = {};
  let clinicName: string | null = null;

  await database.db.transaction(
    async (tx) => {
      const present = await existingTables(tx as unknown as Db);
      for (const table of BACKUP_TABLES) {
        if (!present.has(table)) continue;
        const result = await tx.execute<{ j: string }>(sql`select row_to_json(t)::text as j from ${sql.identifier(table)} t`);
        tables[table] = result.rows.length;
        for (const row of result.rows) chunks.push(Buffer.from(`${table}\t${row.j}\n`, "utf8"));
      }
      const [c] = await tx.select({ name: clinic.name }).from(clinic).limit(1);
      clinicName = c?.name ?? null;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const header: BackupHeader = {
    v: 1,
    app: APP_VERSION,
    createdAt: new Date().toISOString(),
    clinic: clinicName,
    schema,
    tables,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
  };
  const head = Buffer.from(`${MAGIC}\n${JSON.stringify(header)}\n`, "utf8");

  const cipher = createCipheriv("aes-256-gcm", deriveKey(recoveryKey, salt), iv);
  cipher.setAAD(head);
  const body = Buffer.concat([cipher.update(gzipSync(Buffer.concat(chunks))), cipher.final()]);

  return { header, bytes: Buffer.concat([head, body, cipher.getAuthTag()]) };
}

/* ───────────── Leer ───────────── */

export interface ParsedBackup {
  header: BackupHeader;
  /** Filas en JSON agrupadas por tabla. */
  rows: Map<string, string[]>;
}

/** Lee solo la cabecera (no necesita la clave). */
export function readHeader(bytes: Buffer): { header: BackupHeader; headLength: number } {
  const first = bytes.indexOf(0x0a);
  const second = first < 0 ? -1 : bytes.indexOf(0x0a, first + 1);
  if (first < 0 || second < 0 || bytes.subarray(0, first).toString("utf8") !== MAGIC) {
    throw new BackupError("El archivo no es un respaldo de NuHealth.");
  }
  try {
    const header = JSON.parse(bytes.subarray(first + 1, second).toString("utf8")) as BackupHeader;
    if (header.v !== 1 || !Array.isArray(header.schema)) throw new Error("cabecera");
    return { header, headLength: second + 1 };
  } catch {
    throw new BackupError("El respaldo está dañado: no se pudo leer su cabecera.");
  }
}

/** Descifra y valida un respaldo completo. */
export function parseBackup(bytes: Buffer, recoveryKey: string): ParsedBackup {
  const { header, headLength } = readHeader(bytes);
  if (bytes.length < headLength + 16) throw new BackupError("El respaldo está incompleto.");

  const key = deriveKey(recoveryKey, Buffer.from(header.salt, "base64"));
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(header.iv, "base64"));
  decipher.setAAD(bytes.subarray(0, headLength));
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));

  let plain: Buffer;
  try {
    plain = gunzipSync(Buffer.concat([decipher.update(bytes.subarray(headLength, bytes.length - 16)), decipher.final()]));
  } catch {
    throw new BackupError("La clave de recuperación no corresponde a este respaldo, o el archivo fue alterado.");
  }

  const rows = new Map<string, string[]>();
  // Renglón por renglón sobre los bytes: el contenido completo puede no caber en una sola cadena.
  for (let start = 0; start < plain.length; ) {
    let end = plain.indexOf(0x0a, start);
    if (end < 0) end = plain.length;
    const line = plain.toString("utf8", start, end);
    start = end + 1;
    if (!line) continue;
    const tab = line.indexOf("\t");
    const table = line.slice(0, tab);
    if (!(BACKUP_TABLES as readonly string[]).includes(table)) {
      throw new BackupError(`El respaldo contiene una tabla desconocida: ${table}.`);
    }
    const list = rows.get(table) ?? [];
    list.push(line.slice(tab + 1));
    rows.set(table, list);
  }
  return { header, rows };
}

/* ───────────── Restaurar ───────────── */

async function resetSequences(db: Db) {
  const columns = await db.execute<{ table_name: string; column_name: string }>(
    sql`select table_name, column_name from information_schema.columns
        where table_schema = 'public' and column_default like 'nextval(%'`,
  );
  for (const { table_name, column_name } of columns.rows) {
    const max = await db.execute<{ m: string | number | null }>(
      sql`select max(${sql.identifier(column_name)}) as m from ${sql.identifier(table_name)}`,
    );
    const value = Number(max.rows[0]?.m ?? 0);
    if (value > 0) {
      await db.execute(
        sql`select setval(pg_get_serial_sequence(${`"${table_name}"`}, ${column_name})::regclass, ${value}::bigint, true)`,
      );
    }
  }
}

/**
 * Restaura un respaldo en un sistema recién instalado.
 *
 * Solo funciona si todavía no hay usuarios: nunca sobrescribe una clínica en uso.
 * Acepta respaldos de versiones anteriores: recrea el esquema de la versión del respaldo,
 * carga los datos y después aplica las migraciones que falten.
 */
export async function restoreBackup(
  database: Database,
  bytes: Buffer,
  recoveryKey: string,
  dataDir?: string,
  /** `sameInstall`: los datos vuelven al mismo equipo (cambio de motor de base de datos), así que no empieza un periodo de prueba nuevo. */
  options: { sameInstall?: boolean } = {},
): Promise<BackupHeader> {
  const { db } = database;
  // Se valida todo el archivo antes de tocar la base.
  const backup = parseBackup(bytes, recoveryKey);

  const current = schemaTags(database.migrationsFolder);
  const older = backup.header.schema;
  if (older.length > current.length || older.some((tag, i) => current[i] !== tag)) {
    throw new BackupError("Este respaldo se creó con una versión más nueva de NuHealth. Actualiza el sistema y vuelve a intentarlo.");
  }

  const [row] = await db.select({ n: count() }).from(users);
  if ((row?.n ?? 0) > 0) {
    throw new BackupError("Este sistema ya tiene datos. Un respaldo solo se restaura en una instalación nueva.");
  }

  // Esquema limpio en la versión exacta del respaldo.
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`create schema public`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  const partial = older.length < current.length ? partialMigrations(database.migrationsFolder, older) : null;
  try {
    await database.migrate(partial ?? database.migrationsFolder);
  } finally {
    if (partial) fs.rmSync(partial, { recursive: true, force: true });
  }

  await db.transaction(async (tx) => {
    for (const table of BACKUP_TABLES) {
      const rows = backup.rows.get(table) ?? [];
      // Lotes de hasta 500 filas o unos 16 MB: una tabla con adjuntos no debe viajar en un solo envío.
      for (let i = 0; i < rows.length; ) {
        const group: string[] = [];
        let size = 0;
        while (i < rows.length && group.length < 500 && (group.length === 0 || size + rows[i]!.length <= 16 * 1024 * 1024)) {
          size += rows[i]!.length;
          group.push(rows[i]!);
          i++;
        }
        const batch = `[${group.join(",")}]`;
        await tx.execute(
          sql`insert into ${sql.identifier(table)} select * from json_populate_recordset(null::${sql.identifier(table)}, ${batch}::json)`,
        );
      }
    }
    await resetSequences(tx as unknown as Db);
  });

  // Migraciones posteriores a la versión del respaldo.
  await database.migrate();

  await db.transaction(async (tx) => {
    if (options.sameInstall) {
      await audit(tx, { action: "system.engine_migrated", detail: { to: database.engine } });
      return;
    }
    // El equipo es nuevo: empieza un periodo de prueba mientras se emite la licencia para este equipo.
    const now = new Date().toISOString();
    await setSetting(tx, "install", { installedAt: now, lastSeenAt: now });
    await audit(tx, {
      action: "backup.restored",
      detail: { createdAt: backup.header.createdAt, fromSchema: older.at(-1) ?? null },
    });
  });

  // La misma clave de recuperación sigue protegiendo los respaldos de este equipo.
  if (dataDir && !readBackupKey(dataDir)) {
    writeSecretFile(keyFile(dataDir), `${generateRecoveryKeyFrom(recoveryKey)}\n`);
  }
  return backup.header;
}

/* ───────────── Ajustes y archivos ───────────── */

export interface BackupSettings {
  /** Carpeta de destino; null = carpeta por defecto. */
  dir: string | null;
  auto: boolean;
  /** Hora del día (0-23) a partir de la cual se hace el respaldo automático. */
  hour: number;
  /** Cantidad de respaldos que se conservan. */
  keep: number;
  lastAt: string | null;
  lastFile: string | null;
  lastError: string | null;
  lastAttemptAt: string | null;
  /** Última prueba de restauración: cuándo, sobre qué archivo y cómo salió. */
  restoreTestAt: string | null;
  restoreTestFile: string | null;
  restoreTestError: string | null;
}

const DEFAULT_SETTINGS: BackupSettings = {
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

export async function getBackupSettings(db: Db): Promise<BackupSettings> {
  return { ...DEFAULT_SETTINGS, ...((await getSetting<Partial<BackupSettings>>(db, "backup")) ?? {}) };
}

export const defaultBackupDir = (dataDir: string) => path.join(dataDir, "respaldos");

export function effectiveBackupDir(dataDir: string, s: BackupSettings): string {
  return s.dir ?? defaultBackupDir(dataDir);
}

/** Tiempo máximo que se espera a un disco antes de darlo por desconectado. */
const DISK_TIMEOUT_MS = 8_000;

/**
 * Las operaciones de disco corren fuera del hilo principal y con límite de tiempo: una unidad
 * de red caída o un disco externo que no responde no deben congelar el servidor.
 */
async function withDiskTimeout<T>(work: Promise<T>, dir: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new BackupError(`La carpeta "${dir}" no responde. Revisa que el disco esté conectado.`)),
      DISK_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Confirma que se puede escribir en la carpeta. Lanza BackupError si no. */
export async function assertWritableDir(dir: string): Promise<void> {
  const probe = path.join(dir, `.nuhealth-prueba-${process.pid}`);
  const check = (async () => {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.writeFile(probe, "ok");
    await fs.promises.rm(probe, { force: true });
  })();
  try {
    await withDiskTimeout(check, dir);
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError(`No se puede escribir en la carpeta "${dir}". Revisa que exista y que el disco esté conectado.`);
  }
}

export interface BackupFile {
  name: string;
  size: number;
  createdAt: Date;
}

/** Respaldos de una carpeta, del más nuevo al más viejo. Si la carpeta no responde, devuelve una lista vacía. */
export async function listBackups(dir: string): Promise<BackupFile[]> {
  const read = (async () => {
    const names = (await fs.promises.readdir(dir)).filter((name) => FILE_PATTERN.test(name));
    const files = await Promise.all(
      names.map(async (name) => {
        const stat = await fs.promises.stat(path.join(dir, name));
        return { name, size: stat.size, createdAt: stat.mtime };
      }),
    );
    return files.sort((a, b) => b.name.localeCompare(a.name));
  })();
  try {
    return await withDiskTimeout(read, dir);
  } catch {
    return [];
  }
}

/** Ruta de un respaldo por nombre, o null si el nombre no es válido o el archivo no existe. */
export async function backupPath(dir: string, name: string): Promise<string | null> {
  if (!FILE_PATTERN.test(name)) return null;
  const file = path.join(dir, name);
  try {
    await withDiskTimeout(fs.promises.access(file), dir);
    return file;
  } catch {
    return null;
  }
}

function fileStamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/**
 * Crea un respaldo en la carpeta configurada, borra los más viejos que sobren y deja
 * constancia en los ajustes y en la auditoría. Si falla, registra el error y lo relanza.
 */
export async function createBackupFile(
  database: Database,
  dataDir: string,
  by: AuditEntry["user"] | null,
): Promise<BackupFile> {
  const { db } = database;
  const current = await getBackupSettings(db);
  const now = new Date();
  try {
    const key = readBackupKey(dataDir);
    if (!key) throw new BackupError("Los respaldos todavía no están activados.");
    const dir = effectiveBackupDir(dataDir, current);
    await assertWritableDir(dir);

    const { bytes } = await buildBackup(database, key);
    const taken = new Set((await listBackups(dir)).map((f) => f.name));
    let name = `nuhealth-${fileStamp(now)}.nhbak`;
    // Dos respaldos en el mismo segundo no deben pisarse.
    for (let extra = 1; taken.has(name); extra++) {
      name = `nuhealth-${fileStamp(new Date(now.getTime() + extra * 1000))}.nhbak`;
    }
    const tmp = path.join(dir, `${name}.tmp`);
    await withDiskTimeout(
      (async () => {
        await fs.promises.writeFile(tmp, bytes);
        await fs.promises.rename(tmp, path.join(dir, name));
      })(),
      dir,
    );

    // Se vuelve a leer del disco y se descifra entero: un archivo que no abre no cuenta como respaldo.
    try {
      const written = await withDiskTimeout(fs.promises.readFile(path.join(dir, name)), dir);
      const check = parseBackup(written, key);
      for (const [table, expected] of Object.entries(check.header.tables)) {
        if ((check.rows.get(table)?.length ?? 0) !== expected) throw new BackupError(`faltan datos de la tabla ${table}`);
      }
    } catch (error) {
      await fs.promises.rm(path.join(dir, name), { force: true }).catch(() => undefined);
      throw new BackupError(`El respaldo se escribió pero no se pudo volver a leer (${error instanceof Error ? error.message : "error"}). Revisa el disco de destino.`);
    }

    for (const old of (await listBackups(dir)).slice(current.keep)) {
      await fs.promises.rm(path.join(dir, old.name), { force: true }).catch(() => undefined);
    }

    await db.transaction(async (tx) => {
      await setSetting(tx, "backup", {
        ...current,
        lastAt: now.toISOString(),
        lastFile: name,
        lastError: null,
        lastAttemptAt: now.toISOString(),
      });
      await audit(tx, {
        user: by ?? undefined,
        action: "backup.created",
        detail: { file: name, bytes: bytes.length, automatic: !by },
      });
    });
    return { name, size: bytes.length, createdAt: now };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Error desconocido";
    await db
      .transaction(async (tx) => {
        await setSetting(tx, "backup", { ...current, lastError: message, lastAttemptAt: now.toISOString() });
        await audit(tx, { user: by ?? undefined, action: "backup.failed", detail: { error: message, automatic: !by } });
      })
      .catch(() => undefined);
    throw error;
  }
}

/**
 * Respaldo previo a una actualización: se hace con la base todavía en la versión anterior, antes de
 * aplicar ninguna migración. Si la versión nueva diera problemas, este archivo devuelve la clínica
 * al punto exacto en que estaba. Devuelve el nombre del archivo, o null si los respaldos no están activados.
 */
export async function preUpdateBackup(database: Database, dataDir: string, applied: number): Promise<string | null> {
  const key = readBackupKey(dataDir);
  if (!key) return null;
  const tables = await existingTables(database.db);
  // La tabla de ajustes llegó en la segunda versión: sin ella se usa la carpeta por defecto.
  const settings = tables.has("settings") ? await getBackupSettings(database.db) : DEFAULT_SETTINGS;
  const dir = effectiveBackupDir(dataDir, settings);
  await assertWritableDir(dir);
  const { bytes } = await buildBackup(database, key, schemaTags(database.migrationsFolder).slice(0, applied));
  const name = `nuhealth-${fileStamp(new Date())}.nhbak`;
  await withDiskTimeout(fs.promises.writeFile(path.join(dir, name), bytes), dir);
  parseBackup(await withDiskTimeout(fs.promises.readFile(path.join(dir, name)), dir), key);
  return name;
}

/** Cada cuántos días se prueba sola la restauración del último respaldo. */
export const RESTORE_TEST_DAYS = 7;

export interface RestoreTest {
  ok: boolean;
  file: string | null;
  /** Filas recuperadas en total. */
  rows: number;
  error: string | null;
}

/**
 * Prueba de verdad que el último respaldo sirve: lo restaura completo en una base temporal en
 * memoria (no toca los datos de la clínica) y cuenta que cada tabla tenga lo que el respaldo dice.
 * Un respaldo que nunca se probó es una suposición.
 */
export async function testRestore(database: Database, dataDir: string, by: AuditEntry["user"] | null, open: (options: { memory: true }) => Promise<Database>): Promise<RestoreTest> {
  const { db } = database;
  const settings = await getBackupSettings(db);
  const now = new Date();
  let file: string | null = null;
  let result: RestoreTest;
  try {
    const key = readBackupKey(dataDir);
    if (!key) throw new BackupError("Los respaldos todavía no están activados.");
    const dir = effectiveBackupDir(dataDir, settings);
    const [latest] = await listBackups(dir);
    if (!latest) throw new BackupError("No hay ningún respaldo en la carpeta de destino.");
    file = latest.name;
    const bytes = await withDiskTimeout(fs.promises.readFile(path.join(dir, latest.name)), dir);

    const scratch = await open({ memory: true });
    let rows = 0;
    try {
      const header = await restoreBackup(scratch, bytes, key);
      for (const [table, expected] of Object.entries(header.tables)) {
        const counted = await scratch.db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`);
        const found = counted.rows[0]?.n ?? 0;
        // La restauración agrega su propio rastro (una entrada de auditoría y un ajuste).
        const extra = table === "audit_log" || table === "settings" ? 1 : 0;
        if (found < expected || found > expected + extra) throw new BackupError(`la tabla ${table} tiene ${found} filas y el respaldo dice ${expected}`);
        rows += expected;
      }
    } finally {
      await scratch.close();
    }
    result = { ok: true, file, rows, error: null };
  } catch (error) {
    result = { ok: false, file, rows: 0, error: error instanceof Error ? error.message : "Error desconocido" };
  }
  await db
    .transaction(async (tx) => {
      const latestSettings = { ...DEFAULT_SETTINGS, ...((await getSetting<Partial<BackupSettings>>(tx, "backup")) ?? {}) };
      await setSetting(tx, "backup", { ...latestSettings, restoreTestAt: now.toISOString(), restoreTestFile: result.file, restoreTestError: result.error });
      await audit(tx, { user: by ?? undefined, action: "backup.restore_tested", detail: { file: result.file, ok: result.ok, ...(result.error ? { error: result.error } : { rows: result.rows }), automatic: !by } });
    })
    .catch(() => undefined);
  return result;
}

/** Toca probar la restauración: nunca se ha probado, o la última prueba ya tiene más de una semana. */
export function isRestoreTestDue(s: BackupSettings, now = new Date()): boolean {
  if (!s.lastAt) return false;
  if (!s.restoreTestAt) return true;
  return now.getTime() - new Date(s.restoreTestAt).getTime() > RESTORE_TEST_DAYS * 86_400_000;
}

/** Días sin respaldo a partir de los cuales el sistema avisa. */
export const OVERDUE_DAYS = 3;

export function isOverdue(s: BackupSettings, now = new Date()): boolean {
  if (!s.lastAt) return true;
  return now.getTime() - new Date(s.lastAt).getTime() > OVERDUE_DAYS * 86_400_000;
}

/* ───────────── Respaldo automático ───────────── */

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Decide si toca el respaldo automático de hoy. */
export function isBackupDue(s: BackupSettings, now: Date): boolean {
  if (!s.auto) return false;
  if (s.lastAt && sameDay(new Date(s.lastAt), now)) return false;
  // Tras un fallo se reintenta cada media hora, no cada minuto.
  if (s.lastAttemptAt && now.getTime() - new Date(s.lastAttemptAt).getTime() < 30 * 60_000) return false;
  return now.getHours() >= s.hour;
}

/** Hace el respaldo del día si corresponde. Devuelve el archivo creado o null. */
export async function runScheduledBackup(database: Database, dataDir: string, now = new Date()): Promise<BackupFile | null> {
  if (!readBackupKey(dataDir)) return null;
  const [row] = await database.db.select({ n: count() }).from(users);
  if ((row?.n ?? 0) === 0) return null;
  if (!isBackupDue(await getBackupSettings(database.db), now)) return null;
  return createBackupFile(database, dataDir, null);
}

/** Revisa cada minuto si toca respaldar. Devuelve una función para detenerlo. */
export function startBackupScheduler(database: Database, dataDir: string, open?: (options: { memory: true }) => Promise<Database>): () => void {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      const file = await runScheduledBackup(database, dataDir);
      if (file) console.log(`  Respaldo automático creado: ${file.name}`);
      // Después del respaldo del día, una vez por semana se prueba que de verdad se puede restaurar.
      if (open && readBackupKey(dataDir) && isRestoreTestDue(await getBackupSettings(database.db))) {
        const test = await testRestore(database, dataDir, null, open);
        if (test.ok) console.log(`  Prueba de restauración correcta: ${test.file}`);
        else console.error(`  Prueba de restauración fallida: ${test.error}`);
      }
    } catch (error) {
      console.error("  Respaldo automático fallido:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  }, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
