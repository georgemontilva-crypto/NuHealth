import { createExpressMiddleware } from "@trpc/server/adapters/express";
import cors from "cors";
import express, { type Express } from "express";
import { MAX_DOCUMENT_BYTES, can } from "@nuhealth/shared";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { auditNow } from "./lib/audit";
import { BackupError, backupPath, effectiveBackupDir, getBackupSettings, restoreBackup } from "./lib/backup";
import { licenseStatus, readOnlyMessage } from "./lib/license";
import { resolveSession } from "./lib/sessions";
import { checkSetupCode, clearSetupCode } from "./lib/setupCode";
import type { TlsMaterial } from "./lib/tls";
import { certificatePage } from "./lib/tlsPage";
import { findUiDir } from "./paths";
import { appRouter } from "./router";
import { DocumentError, loadDocument, storeDocument } from "./routers/documents";
import type { Context } from "./trpc";

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

/** La petición viene de la misma computadora del servidor. */
export function isLoopback(address: string | undefined): boolean {
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export function createApp(database: Database, config: Config, serverId: string, tls: TlsMaterial | null = null): Express {
  const app = express();
  app.disable("x-powered-by");

  /* El certificado de la clínica y cómo instalarlo. Es público: sin él no se puede entrar por la conexión cifrada. */
  if (tls) {
    app.get("/certificado", (_req, res) => {
      res.type("html").send(certificatePage(tls.fingerprint));
    });
    app.get("/certificado/nuhealth-clinica.crt", (_req, res) => {
      res.setHeader("Content-Type", "application/x-x509-ca-cert");
      res.setHeader("Content-Disposition", 'attachment; filename="nuhealth-clinica.crt"');
      res.send(tls.caPem);
    });

    /*
      Desde otro equipo de la red solo se entra cifrado: lo que llegue sin cifrar se manda a la
      dirección segura y nunca se atiende (así ni la contraseña ni la historia viajan en claro).
      Quedan fuera la propia computadora del servidor y las peticiones que ya vienen de un proxy con HTTPS.
    */
    app.use((req, res, next) => {
      if (req.secure || isLoopback(req.socket.remoteAddress) || req.headers["x-forwarded-proto"]) return next();
      const host = req.hostname.includes(":") ? `[${req.hostname}]` : req.hostname;
      const target = `https://${host}:${config.httpsPort}${req.originalUrl}`;
      if (req.method === "GET" || req.method === "HEAD") {
        res.redirect(307, target);
      } else {
        res.status(403).json({ error: `Usa la conexión segura: https://${host}:${config.httpsPort}` });
      }
    });
  }

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    // Detrás de un proxy con HTTPS (por ejemplo en la nube), el navegador debe usar siempre HTTPS.
    if (req.secure || req.headers["x-forwarded-proto"] === "https") {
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

  /* Documentos adjuntos a la ficha. El archivo viaja tal cual; sus datos, en la dirección. */
  const documentFailure = (res: express.Response, error: unknown) => {
    if (error instanceof DocumentError) {
      res.status(error.status).json({ error: error.message });
    } else {
      console.error("Documento:", error);
      res.status(500).json({ error: "No se pudo procesar el documento." });
    }
  };
  app.post("/api/documents", express.raw({ type: () => true, limit: MAX_DOCUMENT_BYTES + 1024 }), async (req, res) => {
    const token = bearerToken(req.headers.authorization);
    const session = token ? await resolveSession(database.db, config, token) : null;
    if (!session) {
      res.status(401).json({ error: "Tu sesión terminó. Inicia sesión de nuevo." });
      return;
    }
    try {
      const license = await licenseStatus(database.db, { publicKey: config.licensePublicKey, serverId, trialDays: config.trialDays, graceDays: config.graceDays });
      if (license.readOnly) throw new DocumentError(readOnlyMessage(license), 403);
      const meta = { patientId: req.query.patientId, kind: req.query.kind, title: req.query.title, notes: req.query.notes ?? "", fileName: req.query.fileName ?? "" };
      res.json(await storeDocument(database.db, session.user, meta, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)));
    } catch (error) {
      documentFailure(res, error);
    }
  });
  app.get("/api/documents/:id", async (req, res) => {
    const token = bearerToken(req.headers.authorization);
    const session = token ? await resolveSession(database.db, config, token) : null;
    if (!session) {
      res.status(401).json({ error: "Tu sesión terminó. Inicia sesión de nuevo." });
      return;
    }
    try {
      const file = await loadDocument(database.db, session.user, req.params.id);
      res.setHeader("Content-Type", file.mimeType);
      res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`);
      res.setHeader("Cache-Control", "no-store");
      // Un adjunto nunca debe poder ejecutar nada en el navegador.
      res.setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
      res.send(file.bytes);
    } catch (error) {
      documentFailure(res, error);
    }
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
    // Igual que la configuración inicial: desde otro equipo se pide el código de instalación.
    const local = isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"];
    if (!local && !(await checkSetupCode(config.dataDir, String(req.headers["x-setup-code"] ?? "")))) {
      res.status(403).json({ error: "El código de instalación no es correcto. Está en la ventana o el registro del servidor." });
      return;
    }
    restoring = true;
    try {
      const header = await restoreBackup(database, req.body, String(req.headers["x-recovery-key"] ?? ""), config.dataDir);
      clearSetupCode(config.dataDir);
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
          connection: {
            secure: req.secure || req.headers["x-forwarded-proto"] === "https",
            local: isLoopback(req.socket.remoteAddress) && !req.headers["x-forwarded-for"],
            ip: (config.trustProxy && String(req.headers["x-forwarded-for"] ?? "").split(",")[0]?.trim()) || req.socket.remoteAddress || "desconocido",
            tls: tls ? { httpsPort: config.httpsPort, fingerprint: tls.fingerprint, hosts: tls.hosts, expiresAt: tls.expiresAt } : null,
          },
        };
      },
    }),
  );

  // Interfaz compilada: permite abrir el sistema desde cualquier navegador de la red local.
  const uiDir = findUiDir();
  if (uiDir) app.use(express.static(uiDir));

  return app;
}
