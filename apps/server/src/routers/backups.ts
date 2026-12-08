import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { backupConfigInput, secondFactorCode } from "@nuhealth/shared";
import { users } from "../db/schema";
import { openDatabase } from "../db/client";
import { confirmWithSecondFactor } from "../lib/secondFactor";
import { audit } from "../lib/audit";
import {
  BackupError,
  OVERDUE_DAYS,
  assertWritableDir,
  createBackupFile,
  defaultBackupDir,
  effectiveBackupDir,
  ensureBackupKey,
  getBackupSettings,
  isOverdue,
  listBackups,
  readBackupKey,
  testRestore,
} from "../lib/backup";
import { verifyPassword } from "../lib/security";
import { setSetting } from "../lib/settings";
import { router, withPermission } from "../trpc";

const manage = withPermission("backups.manage");

/** Convierte los errores esperados de respaldo en errores que la interfaz muestra tal cual. */
function asTrpcError(error: unknown): never {
  if (error instanceof BackupError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
  throw error;
}

export const backupsRouter = router({
  status: manage.query(async ({ ctx }) => {
    const s = await getBackupSettings(ctx.db);
    const dir = effectiveBackupDir(ctx.config.dataDir, s);
    const enabled = readBackupKey(ctx.config.dataDir) !== null;
    return {
      enabled,
      dir,
      customDir: s.dir,
      defaultDir: defaultBackupDir(ctx.config.dataDir),
      auto: s.auto,
      hour: s.hour,
      keep: s.keep,
      lastAt: s.lastAt ? new Date(s.lastAt) : null,
      lastError: s.lastError,
      overdue: enabled && isOverdue(s),
      restoreTest: s.restoreTestAt ? { at: new Date(s.restoreTestAt), file: s.restoreTestFile, error: s.restoreTestError } : null,
      overdueDays: OVERDUE_DAYS,
      files: (await listBackups(dir)).slice(0, 30),
    };
  }),

  /**
   * Activa los respaldos: genera la clave de recuperación y hace el primer respaldo.
   * La clave se devuelve aquí para que la clínica la imprima y la guarde fuera del equipo.
   */
  enable: manage.mutation(async ({ ctx }) => {
    const { key, created } = ensureBackupKey(ctx.config.dataDir);
    if (created) {
      await ctx.db.transaction((tx) => audit(tx, { user: ctx.user, action: "backup.enabled" }));
    }
    const file = await createBackupFile(ctx.database, ctx.config.dataDir, ctx.user).catch(asTrpcError);
    return { recoveryKey: key, file };
  }),

  /** Vuelve a mostrar la clave de recuperación. Pide la contraseña y queda en la auditoría. */
  revealKey: manage.input(z.object({ password: z.string().min(1).max(128), code: secondFactorCode })).mutation(async ({ ctx, input }) => {
    const [user] = await ctx.db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, ctx.user.id)).limit(1);
    if (!user || !(await verifyPassword(user.hash, input.password))) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "La contraseña no es correcta." });
    }
    await ctx.db.transaction((tx) => confirmWithSecondFactor(tx, ctx.user.id, input.code));
    const key = readBackupKey(ctx.config.dataDir);
    if (!key) throw new TRPCError({ code: "BAD_REQUEST", message: "Los respaldos todavía no están activados." });
    await ctx.db.transaction((tx) => audit(tx, { user: ctx.user, action: "backup.key_revealed" }));
    return { recoveryKey: key };
  }),

  configure: manage.input(backupConfigInput).mutation(async ({ ctx, input }) => {
    const current = await getBackupSettings(ctx.db);
    const dir = input.dir || null;
    await assertWritableDir(dir ?? defaultBackupDir(ctx.config.dataDir)).catch(asTrpcError);
    await ctx.db.transaction(async (tx) => {
      await setSetting(tx, "backup", { ...current, dir, auto: input.auto, hour: input.hour, keep: input.keep });
      await audit(tx, {
        user: ctx.user,
        action: "backup.configured",
        detail: { dir, auto: input.auto, hour: input.hour, keep: input.keep },
      });
    });
    return { ok: true };
  }),

  /** Restaura el último respaldo en una base temporal para comprobar que sirve. No toca los datos de la clínica. */
  testRestore: manage.mutation(({ ctx }) => testRestore(ctx.database, ctx.config.dataDir, ctx.user, openDatabase)),

  runNow: manage.mutation(({ ctx }) => createBackupFile(ctx.database, ctx.config.dataDir, ctx.user).catch(asTrpcError)),
});
