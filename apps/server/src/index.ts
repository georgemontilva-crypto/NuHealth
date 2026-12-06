import os from "node:os";
import { APP_VERSION } from "@nuhealth/shared";
import { createApp } from "./app";
import { config } from "./config";
import { openDatabase } from "./db/client";
import { startBackupScheduler } from "./lib/backup";
import { computeServerId } from "./lib/license";
import { findUiDir } from "./paths";

function lanAddresses(): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((net) => net.family === "IPv4" && !net.internal)
    .map((net) => net.address);
}

const database = await openDatabase({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const serverId = computeServerId(config.dataDir);
const app = createApp(database, config, serverId);
const stopBackups = startBackupScheduler(database, config.dataDir);

const server = app.listen(config.port, config.host, () => {
  console.log(`\nNuHealth ${APP_VERSION} · servidor local`);
  console.log(`  Base de datos: ${database.engine === "postgres" ? "PostgreSQL" : `PostgreSQL embebido (${config.dataDir})`}`);
  console.log(`  Código equipo: ${serverId}`);
  console.log(`  Licencias:     ${config.licensePublicKey ? "verificación activa" : "modo desarrollo (sin clave pública)"}`);
  console.log(`  En esta PC:    http://localhost:${config.port}`);
  for (const ip of lanAddresses()) console.log(`  En la red:     http://${ip}:${config.port}`);
  if (!findUiDir()) console.log("  Interfaz:      en desarrollo se abre en http://localhost:5173");
  console.log("");
});

async function shutdown() {
  stopBackups();
  server.close();
  await database.close();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
