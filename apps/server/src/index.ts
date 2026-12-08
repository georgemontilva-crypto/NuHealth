import https from "node:https";
import os from "node:os";
import { APP_VERSION } from "@nuhealth/shared";
import { createApp } from "./app";
import { config } from "./config";
import { openDatabase } from "./db/client";
import { users } from "./db/schema";
import { adoptEmbeddedData } from "./lib/adoptEmbedded";
import { preUpdateBackup, startBackupScheduler } from "./lib/backup";
import { computeServerId } from "./lib/license";
import { logToFile } from "./lib/logfile";
import { startPortalSync } from "./lib/portalSync";
import { setupCode } from "./lib/setupCode";
import { ensureTls, type TlsMaterial } from "./lib/tls";
import { findUiDir } from "./paths";

function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((net) => net.family === "IPv4" && !net.internal)
    .map((net) => net.address);
}

if (process.env.NUHEALTH_LOG_FILE) logToFile(process.env.NUHEALTH_LOG_FILE);

/**
 * Al encender el equipo, el servidor puede arrancar antes de que PostgreSQL termine de levantar.
 * Se espera hasta dos minutos en vez de darse por vencido.
 */
async function openWhenReady(options: Parameters<typeof openDatabase>[0]) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await openDatabase(options);
    } catch (error) {
      const text = `${(error as { code?: string }).code ?? ""} ${error instanceof Error ? error.message : ""}`;
      const waiting = Boolean(options.databaseUrl) && /ECONNREFUSED|ECONNRESET|57P03|starting up|ETIMEDOUT/.test(text);
      if (!waiting || attempt >= 60) throw error;
      if (attempt === 1) console.log("  Esperando a que PostgreSQL termine de arrancar...");
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

const database = await openWhenReady({
  databaseUrl: config.databaseUrl,
  dataDir: config.dataDir,
  // Al instalar una versión nueva, antes de cambiar nada en la base se guarda un respaldo de cómo estaba.
  beforeUpdate: async (db, applied) => {
    const file = await preUpdateBackup(db, config.dataDir, applied);
    console.log(file ? `  Respaldo previo a la actualización: ${file}` : "  AVISO: se actualiza sin respaldo previo porque los respaldos no están activados.");
  },
});
// Instalación que venía con la base embebida y ahora tiene PostgreSQL completo: se pasan los datos.
try {
  const adopted = await adoptEmbeddedData(database, config.dataDir);
  if (adopted.moved) console.log(`  Datos pasados a PostgreSQL completo (${adopted.rows} registros). La base anterior quedó en ${adopted.kept}`);
} catch (error) {
  console.error("No se pudieron pasar los datos de la base embebida a PostgreSQL:", error);
  process.exit(1);
}
const serverId = computeServerId(config.dataDir);
let tls: TlsMaterial | null = null;
if (config.tls) {
  try {
    tls = await ensureTls(config.dataDir, undefined, os.hostname() || "clínica");
  } catch (error) {
    // Sin certificado el sistema sigue funcionando, pero se avisa: la red local queda sin cifrar.
    console.error("No se pudo preparar la conexión cifrada:", error);
  }
}
const app = createApp(database, config, serverId, tls);
const stopPortal = startPortalSync(database, config.dataDir);
const stopBackups = startBackupScheduler(database, config.dataDir, openDatabase);

const [firstUser] = await database.db.select({ id: users.id }).from(users).limit(1);
const pendingSetupCode = firstUser ? null : setupCode(config.dataDir);

const server = app.listen(config.port, config.host, () => {
  console.log(`\nNuHealth ${APP_VERSION} · servidor local`);
  console.log(`  Base de datos: ${database.engine === "postgres" ? "PostgreSQL" : `PostgreSQL embebido (${config.dataDir})`}`);
  console.log(`  Código equipo: ${serverId}`);
  console.log(`  Licencias:     ${config.licensePublicKey ? "verificación activa" : "modo desarrollo (sin clave pública)"}`);
  console.log(`  En esta PC:    http://localhost:${config.port}`);
  for (const ip of lanAddresses()) {
    console.log(tls ? `  En la red:     https://${ip}:${config.httpsPort}` : `  En la red:     http://${ip}:${config.port}  (sin cifrar)`);
  }
  if (tls) {
    const first = lanAddresses()[0] ?? "localhost";
    console.log(`  Certificado:   http://${first}:${config.port}/certificado  (instalarlo una vez en cada equipo)`);
  }
  if (pendingSetupCode) console.log(`  Sin configurar. Código de instalación (para configurar desde otro equipo): ${pendingSetupCode}`);
  if (!findUiDir()) console.log("  Interfaz:      en desarrollo se abre en http://localhost:5173");
  console.log("");
});

const secureServer = tls ? https.createServer({ key: tls.keyPem, cert: tls.certPem, minVersion: "TLSv1.2" }, app).listen(config.httpsPort, config.host) : null;
secureServer?.on("error", (error) => console.error(`No se pudo abrir el puerto seguro ${config.httpsPort}:`, error.message));

async function shutdown() {
  stopBackups();
  stopPortal();
  server.close();
  secureServer?.close();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
