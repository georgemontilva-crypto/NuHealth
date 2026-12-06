import { mkdirSync } from "node:fs";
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
  close: () => Promise<void>;
}

export interface DatabaseOptions {
  /** Cadena de conexión a un PostgreSQL instalado. */
  databaseUrl?: string;
  /** Carpeta de datos para la base embebida. */
  dataDir?: string;
  /** Base embebida en memoria (pruebas). */
  memory?: boolean;
}

/**
 * Abre la base de datos y aplica las migraciones pendientes.
 * Con `databaseUrl` se conecta a PostgreSQL; sin ella usa PostgreSQL embebido (PGlite).
 */
export async function openDatabase(options: DatabaseOptions): Promise<Database> {
  if (options.databaseUrl) {
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 10 });
    const db = drizzlePg(pool, { schema });
    await migratePg(db, { migrationsFolder });
    return { db, engine: "postgres", close: () => pool.end() };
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
  await migrateLite(lite, { migrationsFolder });
  return {
    db: lite as unknown as Db,
    engine: "embebido",
    close: () => client.close(),
  };
}

export { schema };
