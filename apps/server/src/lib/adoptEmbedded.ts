import { count, sql } from "drizzle-orm";
import { existsSync, renameSync } from "node:fs";
import path from "node:path";
import { openDatabase, type Database } from "../db/client";
import { users } from "../db/schema";
import { buildBackup, generateRecoveryKey, restoreBackup } from "./backup";

/**
 * Paso de la base embebida a PostgreSQL completo.
 *
 * Las primeras instalaciones guardaban todo en la base embebida (carpeta `pg`). Al arrancar con
 * PostgreSQL completo y vacío, si esa carpeta tiene una clínica se pasa entera: se saca una copia
 * exacta, se carga en PostgreSQL, se cuenta que no falte nada y la carpeta vieja se conserva con
 * otro nombre por si acaso. Si algo falla, PostgreSQL queda vacío y la carpeta vieja intacta.
 */
export async function adoptEmbeddedData(target: Database, dataDir: string): Promise<{ moved: boolean; rows: number; kept: string | null }> {
  const nothing = { moved: false, rows: 0, kept: null };
  if (target.engine !== "postgres") return nothing;
  const embedded = path.join(dataDir, "pg");
  if (!existsSync(path.join(embedded, "PG_VERSION"))) return nothing;
  const [existing] = await target.db.select({ n: count() }).from(users);
  if ((existing?.n ?? 0) > 0) return nothing;

  const source = await openDatabase({ dataDir });
  let bytes: Buffer;
  let expected: Record<string, number>;
  const key = generateRecoveryKey();
  try {
    const [sourceUsers] = await source.db.select({ n: count() }).from(users);
    if ((sourceUsers?.n ?? 0) === 0) return nothing;
    const backup = await buildBackup(source, key);
    bytes = backup.bytes;
    expected = backup.header.tables;
  } finally {
    await source.close();
  }

  await restoreBackup(target, bytes, key, undefined, { sameInstall: true });
  let rows = 0;
  for (const [table, n] of Object.entries(expected)) {
    const counted = await target.db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table)}`);
    const found = Number(counted.rows[0]?.n ?? 0);
    // El traspaso deja una entrada propia en la auditoría.
    if (found < n || found > n + (table === "audit_log" ? 1 : 0)) {
      throw new Error(`El traspaso a PostgreSQL quedó incompleto: la tabla ${table} tiene ${found} filas y debía tener ${n}.`);
    }
    rows += n;
  }
  const kept = `${embedded}.embebida-${new Date().toISOString().slice(0, 10)}`;
  renameSync(embedded, existsSync(kept) ? `${kept}-${Date.now()}` : kept);
  return { moved: true, rows, kept };
}
