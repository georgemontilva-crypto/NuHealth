import https from "node:https";
import os from "node:os";
import { APP_VERSION } from "@nuhealth/shared";
import { createApp } from "./app";
import { config } from "./config";
import { openDatabase } from "./db/client";
import { users } from "./db/schema";
import { preUpdateBackup, startBackupScheduler } from "./lib/backup";
import { computeServerId } from "./lib/license";
import { logToFile } from "./lib/logfile";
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

const database = await openDatabase({
  databaseUrl: config.databaseUrl,
  dataDir: config.dataDir,
  // Al instalar una versión nueva, antes de cambiar nada en la base se guarda un respaldo de cómo estaba.
  beforeUpdate: async (db, applied) => {
    const file = await preUpdateBackup(db, config.dataDir, applied);
    console.log(file ? `  Respaldo previo a la actualización: ${file}` : "  AVISO: se actualiza sin respaldo previo porque los respaldos no están activados.");
  },
});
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
  server.close();
  secureServer?.close();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
