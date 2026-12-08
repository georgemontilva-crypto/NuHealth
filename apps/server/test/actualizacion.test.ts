import { sql } from "drizzle-orm";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db/client";
import { clinic, patients } from "../src/db/schema";
import { ensureBackupKey, listBackups, defaultBackupDir, partialMigrations, preUpdateBackup, readHeader, restoreBackup, schemaTags } from "../src/lib/backup";
import { hashPassword } from "../src/lib/security";
import { migrationsFolder } from "../src/paths";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-actualizacion-"));
afterAll(() => fs.rmSync(dataDir, { recursive: true, force: true }));

describe("actualizar a una versión nueva", () => {
  it("antes de migrar guarda un respaldo de la base tal como estaba, restaurable", async () => {
    // Instalación en una versión anterior (hasta la caja), con datos y respaldos activados.
    const all = schemaTags(migrationsFolder);
    const oldTags = all.slice(0, 5);
    const oldFolder = partialMigrations(migrationsFolder, oldTags);
    const old = await openDatabase({ dataDir, migrationsFolder: oldFolder });
    await old.db.insert(clinic).values({ id: 1, name: "Clínica Vieja" });
    await old.db.execute(sql`insert into users (username, full_name, role, password_hash) values ('admin', 'Ana Pérez', 'admin', ${await hashPassword("ClaveSegura2026")})`);
    await old.db.insert(patients).values({ docType: "V", docNumber: "111", firstName: "Paciente", lastName: "Antiguo" });
    await old.close();
    const { key } = ensureBackupKey(dataDir);

    // Se instala la versión nueva: al abrir, respalda y luego migra.
    const calls: number[] = [];
    let backupName: string | null = null;
    const updated = await openDatabase({
      dataDir,
      beforeUpdate: async (db, applied) => {
        calls.push(applied);
        // En este punto la base sigue en la versión vieja: todavía no existe hospitalización.
        const tables = await db.db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
        expect(tables.rows.map((r) => r.tablename)).not.toContain("admissions");
        backupName = await preUpdateBackup(db, dataDir, applied);
      },
    });
    try {
      expect(calls).toEqual([5]);
      const after = await updated.db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
      expect(after.rows.map((r) => r.tablename)).toContain("admissions");

      const [file] = await listBackups(defaultBackupDir(dataDir));
      expect(file?.name).toBe(backupName);
      const bytes = fs.readFileSync(path.join(defaultBackupDir(dataDir), file!.name));
      expect(readHeader(bytes).header.schema).toEqual(oldTags);
      expect(readHeader(bytes).header.tables.admissions).toBeUndefined();

      // Ese respaldo devuelve la clínica completa en un equipo limpio.
      const fresh = await openDatabase({ memory: true });
      try {
        await restoreBackup(fresh, bytes, key);
        const rows = await fresh.db.execute<{ last_name: string }>(sql`select last_name from patients`);
        expect(rows.rows.map((r) => r.last_name)).toEqual(["Antiguo"]);
      } finally {
        await fresh.close();
      }
    } finally {
      await updated.close();
    }

    // Arrancar otra vez sin nada que migrar no vuelve a respaldar.
    const again = await openDatabase({ dataDir, beforeUpdate: async (_db, applied) => void calls.push(applied) });
    await again.close();
    expect(calls).toEqual([5]);
  }, 180_000);

  it("una instalación nueva no dispara el respaldo previo, y un fallo del respaldo no impide arrancar", async () => {
    const calls: number[] = [];
    const fresh = await openDatabase({ memory: true, beforeUpdate: async (_db, applied) => void calls.push(applied) });
    await fresh.close();
    expect(calls).toEqual([]);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-actualizacion-falla-"));
    try {
      const oldFolder = partialMigrations(migrationsFolder, schemaTags(migrationsFolder).slice(0, 3));
      await (await openDatabase({ dataDir: dir, migrationsFolder: oldFolder })).close();
      const updated = await openDatabase({
        dataDir: dir,
        beforeUpdate: async () => {
          throw new Error("disco desconectado");
        },
      });
      const tables = await updated.db.execute<{ tablename: string }>(sql`select tablename from pg_tables where schemaname = 'public'`);
      expect(tables.rows.map((r) => r.tablename)).toContain("admissions");
      await updated.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180_000);
});
