import path from "node:path";
import { findLicensePublicKey } from "./paths";

try {
  process.loadEnvFile();
} catch {
  // Sin archivo .env: se usan los valores por defecto.
}

export const config = {
  port: Number(process.env.PORT ?? 4400),
  host: process.env.HOST ?? "0.0.0.0",
  databaseUrl: process.env.DATABASE_URL || undefined,
  dataDir: path.resolve(process.env.NUHEALTH_DATA_DIR ?? "data"),
  sessionIdleMinutes: Number(process.env.SESSION_IDLE_MINUTES ?? 30),
  sessionMaxHours: Number(process.env.SESSION_MAX_HOURS ?? 12),
  /**
   * Conexión cifrada en la red local. Activa salvo que se defina NUHEALTH_TLS=off (por ejemplo,
   * cuando otro programa ya pone el HTTPS delante del servidor).
   */
  tls: (process.env.NUHEALTH_TLS ?? "").toLowerCase() !== "off",
  httpsPort: Number(process.env.NUHEALTH_HTTPS_PORT ?? 4443),
  maxFailedLogins: 5,
  lockMinutes: 15,
  /** Fallos seguidos (desde cualquier equipo) que bloquean la cuenta entera: solo pasa en un ataque desde muchos equipos. */
  accountLockAttempts: 40,
  /**
   * Detrás de un proxy (Railway y similares) la dirección de quien se conecta llega en una cabecera.
   * Solo se le cree si esto está activo: en la red de una clínica cualquiera podría inventarla.
   */
  trustProxy: (process.env.NUHEALTH_TRUST_PROXY ?? "") === "1",
  /** Clave pública con la que se verifican las licencias. Sin ella el sistema corre en modo desarrollo. */
  licensePublicKey: findLicensePublicKey(),
  /** Días de prueba desde la instalación cuando todavía no hay licencia. */
  trialDays: 15,
  /** Días de gracia después del vencimiento antes de pasar a solo lectura. */
  graceDays: 15,
};

export type Config = typeof config;
