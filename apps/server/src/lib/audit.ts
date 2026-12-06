import { asc, desc, sql } from "drizzle-orm";
import type { Db, Executor } from "../db/client";
import { auditLog } from "../db/schema";
import { sha256 } from "./security";

export const GENESIS_HASH = "0".repeat(64);

/** JSON con las claves ordenadas, para que el hash no dependa del orden en que la base las devuelve. */
export function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

interface HashedFields {
  at: Date;
  userId: string | null;
  username: string | null;
  action: string;
  entity: string | null;
  entityId: string | null;
  detail: Record<string, unknown> | null;
}

export function entryHash(prevHash: string, e: HashedFields): string {
  return sha256(
    `${prevHash}\n${canonical({
      at: e.at.toISOString(),
      userId: e.userId,
      username: e.username,
      action: e.action,
      entity: e.entity,
      entityId: e.entityId,
      detail: e.detail,
    })}`,
  );
}

export interface AuditEntry {
  user?: { id: string; username: string } | null;
  /** Nombre de usuario cuando no hay sesión (por ejemplo, un inicio de sesión fallido). */
  username?: string;
  action: string;
  entity?: string;
  entityId?: string;
  detail?: Record<string, unknown>;
}

/**
 * Agrega una entrada al registro dentro de la transacción recibida.
 * Un bloqueo de la base ordena las escrituras para que la cadena de hashes no se bifurque.
 */
export async function audit(tx: Executor, entry: AuditEntry): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(727001)`);
  const [last] = await tx.select({ hash: auditLog.hash }).from(auditLog).orderBy(desc(auditLog.id)).limit(1);
  const prevHash = last?.hash ?? GENESIS_HASH;
  const fields: HashedFields = {
    at: new Date(),
    userId: entry.user?.id ?? null,
    username: entry.user?.username ?? entry.username ?? null,
    action: entry.action,
    entity: entry.entity ?? null,
    entityId: entry.entityId ?? null,
    detail: entry.detail ?? null,
  };
  await tx.insert(auditLog).values({ ...fields, prevHash, hash: entryHash(prevHash, fields) });
}

/** Agrega una entrada en su propia transacción. */
export function auditNow(db: Db, entry: AuditEntry): Promise<void> {
  return db.transaction((tx) => audit(tx, entry));
}

export interface ChainCheck {
  ok: boolean;
  entries: number;
  /** Id de la primera entrada que no coincide, si la hay. */
  brokenAt: number | null;
}

/** Recalcula toda la cadena y confirma que ninguna entrada fue alterada o eliminada. */
export async function verifyChain(db: Executor): Promise<ChainCheck> {
  const rows = await db.select().from(auditLog).orderBy(asc(auditLog.id));
  let prev = GENESIS_HASH;
  for (const row of rows) {
    const expected = entryHash(prev, row);
    if (row.prevHash !== prev || row.hash !== expected) {
      return { ok: false, entries: rows.length, brokenAt: row.id };
    }
    prev = row.hash;
  }
  return { ok: true, entries: rows.length, brokenAt: null };
}
