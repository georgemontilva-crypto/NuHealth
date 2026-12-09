import { PGlite } from "@electric-sql/pglite";
import { mkdirSync } from "node:fs";
import pg from "pg";

/**
 * Base de datos del servicio de la app. Es propia y está separada de la base de la clínica:
 * aquí solo vive lo que la clínica decide publicar para los pacientes que tienen cuenta.
 * En producción es PostgreSQL (DATABASE_URL); sin esa variable usa una base embebida para desarrollo.
 */
export interface Sql {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Store extends Sql {
  tx<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const SCHEMA = `
create table if not exists meta (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
create table if not exists invites (
  patient_id uuid primary key,
  document text not null,
  code_hash text not null,
  expires_at timestamptz not null
);
create index if not exists invites_document_idx on invites (document);
alter table invites add column if not exists email text not null default '';
create table if not exists email_codes (
  document text primary key,
  patient_id uuid not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0
);
create table if not exists patients (
  patient_id uuid primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create table if not exists accounts (
  patient_id uuid primary key,
  document text not null unique,
  password_hash text not null,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);
create table if not exists sessions (
  token_hash text primary key,
  patient_id uuid not null references accounts (patient_id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create table if not exists actions (
  id uuid primary key,
  patient_id uuid not null,
  type text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  ok boolean,
  message text not null default '',
  resolved_at timestamptz
);
create index if not exists actions_pending_idx on actions (resolved_at) where resolved_at is null;
create index if not exists actions_patient_idx on actions (patient_id, created_at desc);
`;

export async function openStore(options: { databaseUrl?: string; dataDir?: string; memory?: boolean } = {}): Promise<Store> {
  if (options.databaseUrl) {
    const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 10 });
    await pool.query(SCHEMA);
    return {
      query: (text, params) => pool.query(text, params) as never,
      async tx(work) {
        const client = await pool.connect();
        try {
          await client.query("begin");
          const result = await work({ query: (text, params) => client.query(text, params) as never });
          await client.query("commit");
          return result;
        } catch (error) {
          await client.query("rollback").catch(() => undefined);
          throw error;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  if (!options.memory && options.dataDir) mkdirSync(options.dataDir, { recursive: true });
  const lite = options.memory || !options.dataDir ? new PGlite() : new PGlite(options.dataDir);
  await lite.exec(SCHEMA);
  return {
    query: (text, params) => lite.query(text, params) as never,
    tx: (work) => lite.transaction((tx) => work({ query: (text, params) => tx.query(text, params) as never })) as never,
    close: () => lite.close(),
  };
}
