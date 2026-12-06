import { createExpressMiddleware } from "@trpc/server/adapters/express";
import cors from "cors";
import express, { type Express } from "express";
import { can } from "@nuhealth/shared";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { auditNow } from "./lib/audit";
import { BackupError, backupPath, effectiveBackupDir, getBackupSettings, restoreBackup } from "./lib/backup";
import { resolveSession } from "./lib/sessions";
import { findUiDir } from "./paths";
import { appRouter } from "./router";
import type { Context } from "./trpc";

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

export function createApp(database: Database, config: Config, serverId: string): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    // Detrás de un proxy con HTTPS (por ejemplo en la nube), el navegador debe usar siempre HTTPS.
    if (req.headers["x-forwarded-proto"] === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=15552000");
    }
    next();
  });

  // La sesión viaja en la cabecera Authorization, no en cookies, así que aceptar
  // cualquier origen de la red local no expone la sesión a otras páginas.
  app.use(cors({ origin: true, maxAge: 600 }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  /* Descarga de un respaldo. El archivo está cifrado: sin la clave de recuperación no se puede leer. */
  app.get("/api/backups/:name", async (req, res) => {
    const token = bearerToken(req.headers.authorization);
    const session = token ? await resolveSession(database.db, config, token) : null;
    if (!session || !can(session.user.role, "backups.manage")) {
      res.status(403).json({ error: "No tienes permiso para descargar respaldos." });
      return;
    }
    const dir = effectiveBackupDir(config.dataDir, await getBackupSettings(database.db));
    const file = await backupPath(dir, req.params.name);
    if (!file) {
      res.status(404).json({ error: "El respaldo no existe." });
      return;
    }
    await auditNow(database.db, { user: session.user, action: "backup.downloaded", detail: { file: req.params.name } });
    res.download(file, req.params.name);
  });

  /* Restauración en una instalación nueva. Solo funciona mientras no exista ningún usuario. */
  let restoring = false;
  app.post("/api/restore", express.raw({ type: "application/octet-stream", limit: "512mb" }), async (req, res) => {
    if (restoring) {
      res.status(409).json({ error: "Ya hay una restauración en curso." });
      return;
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: "No se recibió ningún archivo de respaldo." });
      return;
    }
    restoring = true;
    try {
      const header = await restoreBackup(database, req.body, String(req.headers["x-recovery-key"] ?? ""), config.dataDir);
      res.json({ ok: true, clinic: header.clinic, createdAt: header.createdAt });
    } catch (error) {
      if (error instanceof BackupError) {
        res.status(400).json({ error: error.message });
      } else {
        console.error("Restauración fallida:", error);
        res.status(500).json({ error: "No se pudo restaurar el respaldo. Revisa el registro del servidor." });
      }
    } finally {
      restoring = false;
    }
  });

  app.use(
    "/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext: async ({ req }): Promise<Context> => {
        const token = bearerToken(req.headers.authorization);
        const session = token ? await resolveSession(database.db, config, token) : null;
        return {
          database,
          db: database.db,
          config,
          engine: database.engine,
          serverId,
          user: session?.user ?? null,
          sessionId: session?.sessionId ?? null,
        };
      },
    }),
  );

  // Interfaz compilada: permite abrir el sistema desde cualquier navegador de la red local.
  const uiDir = findUiDir();
  if (uiDir) app.use(express.static(uiDir));

  return app;
}
