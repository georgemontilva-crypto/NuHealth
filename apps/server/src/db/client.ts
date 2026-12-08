import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { drizzle as drizzleLite } from "drizzle-orm/pglite";
import { migrate as migrateLite } from "drizzle-orm/pglite/migrator";
import pg from "pg";
import { migrationsFolder } from "../paths";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
/** Transacción abierta sobre la base. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Cualquier cosa sobre la que se puede consultar: la base o una transacción. */
export type Executor = Db | Tx;

export type Engine = "postgres" | "embebido";

export interface Database {
  db: Db;
  engine: Engine;
  /** Carpeta de migraciones con la que se abrió la base. */
  migrationsFolder: string;
  /** Aplica las migraciones pendientes de la carpeta indicada (por defecto, la de la base). */
  migrate: (folder?: string) => Promise<void>;
  close: () => Promise<void>;
}

export interface DatabaseOptions {
  /** Cadena de conexión a un PostgreSQL instalado. */
  databaseUrl?: string;
  /** Carpeta de datos para la base embebida. */
  dataDir?: string;
  /** Base embebida en memoria (pruebas). */
  memory?: boolean;
  /** Carpeta de migraciones alternativa (pruebas de versiones anteriores). */
  migrationsFolder?: string;
  /**
   * Se llama antes de aplicar migraciones cuando la base ya tiene datos de una versión anterior
   * (una actualización). `applied` es cuántas migraciones tenía. Sirve para respaldar antes de cambiar nada.
   */
  beforeUpdate?: (database: Database, applied: number) => Promise<void>;
}

/** Cuántas migraciones tiene aplicadas la base (0 si está recién creada). */
async function appliedMigrations(run: (query: string) => Promise<{ rows: unknown[] }>): Promise<number> {
  try {
    const result = await run("select count(*)::int as n from drizzle.__drizzle_migrations");
    return Number((result.rows[0] as { n?: number } | undefined)?.n ?? 0);
  } catch {
    return 0;
  }
}

function countJournal(folder: string): number {
  try {
    return (JSON.parse(readFileSync(path.join(folder, "meta", "_journal.json"), "utf8")) as { entries: unknown[] }).entries.length;
  } catch {
    return 0;
  }
}

async function runBeforeUpdate(database: Database, options: DatabaseOptions, applied: number) {
  if (!options.beforeUpdate || applied === 0 || applied >= countJournal(database.migrationsFolder)) return;
  try {
    await options.beforeUpdate(database, applied);
  } catch (error) {
    // La actualización sigue: dejar el servidor apagado sería peor. Pero queda dicho bien claro.
    console.error("AVISO: no se pudo hacer el respaldo previo a la actualización:", error instanceof Error ? error.message : error);
  }
}

/**
 * Abre la base de datos y aplica las migraciones pendientes.
 * Con `databaseUrl` se conecta a PostgreSQL; sin ella usa PostgreSQL embebido (PGlite).
 */
export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  const folder = options.migrationsFolder ?? migrationsFolder;

  if (options.databaseUrl) {
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 10 });
    const db = drizzlePg(pool, { schema });
    const migrate = (target = folder) => migratePg(db, { migrationsFolder: target });
    const database: Database = { db, engine: "postgres", migrationsFolder: folder, migrate, close: () => pool.end() };
    await runBeforeUpdate(database, options, await appliedMigrations((query) => pool.query(query)));
    await migrate();
    return database;
  }

  let client: PGlite;
  if (options.memory) {
    client = new PGlite();
  } else {
    const dir = path.join(options.dataDir ?? path.resolve("data"), "pg");
    mkdirSync(dir, { recursive: true });
    client = new PGlite(dir);
  }
  const lite = drizzleLite(client, { schema });
  const migrate = (target = folder) => migrateLite(lite, { migrationsFolder: target });
  const database: Database = {
    db: lite as unknown as Db,
    engine: "embebido",
    migrationsFolder: folder,
    migrate,
    close: () => client.close(),
  };
  await runBeforeUpdate(database, options, await appliedMigrations((query) => client.query(query)));
  await migrate();
  return database;
}

export { schema };
