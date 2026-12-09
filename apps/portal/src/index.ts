import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPortal } from "./app";
import { parseIceServers } from "./call";
import { openStore } from "./db";
import { mailerFromEnv } from "./mail";

try {
  process.loadEnvFile();
} catch {
  // Sin archivo .env se usan las variables del entorno.
}

const here = path.dirname(fileURLToPath(import.meta.url));
const uiDir = [path.join(here, "..", "..", "paciente", "dist"), path.join(here, "..", "paciente", "dist"), path.join(here, "ui")].find((dir) => existsSync(path.join(dir, "index.html"))) ?? null;

const syncKey = (process.env.PORTAL_SYNC_KEY ?? "").trim();
if (syncKey && syncKey.length < 24) {
  console.error("PORTAL_SYNC_KEY es muy corta: usa al menos 24 caracteres al azar.");
  process.exit(1);
}

const store = await openStore({ databaseUrl: process.env.DATABASE_URL, dataDir: path.resolve(process.env.PORTAL_DATA_DIR ?? "data-portal") });
const port = Number(process.env.PORT ?? 4500);
const iceServers = parseIceServers(process.env.PORTAL_ICE_SERVERS);
const mailer = mailerFromEnv(process.env);
const app = createPortal(store, { syncKey: syncKey || null, uiDir, sessionDays: 30, iceServers, mailer, appOrigins: process.env.PORTAL_APP_ORIGINS ? process.env.PORTAL_APP_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean) : undefined });
const server = app.listen(port, "0.0.0.0", () => {
  console.log(`\nApp del paciente · servicio en el puerto ${port}`);
  console.log(`  Base de datos: ${process.env.DATABASE_URL ? "PostgreSQL" : "embebida (solo para desarrollo)"}`);
  console.log(syncKey ? "  Clave de enlace configurada." : "  FALTA la clave de enlace (PORTAL_SYNC_KEY): la clínica no podrá sincronizar.");
  console.log(iceServers.some((s) => [s.urls].flat().some((u) => u.startsWith("turn"))) ? "  Videollamadas: con servidor de relevo (TURN)." : "  Videollamadas: sin servidor de relevo (TURN); en algunas redes móviles no conectarán.");
  console.log(mailer ? "  Correo configurado: los pacientes pueden crear su cuenta y recuperar su contraseña por correo." : "  Sin correo (RESEND_API_KEY y PORTAL_EMAIL_FROM): la cuenta se crea solo con el código de la clínica.");
  if (!uiDir) console.log("  La app web no está compilada: ejecuta `npm run build -w @nuhealth/portal`.");
});

const shutdown = async () => {
  server.close();
  await store.close().catch(() => undefined);
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
