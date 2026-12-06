import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PLANS, type LicenseStatus, type Plan } from "@nuhealth/shared";
import type { Executor } from "../db/client";
import { getSetting, setSetting } from "./settings";

/*
  Licencias firmadas.

  Una licencia es un texto "NH1.<datos>.<firma>": los datos son JSON en base64url y la firma es
  Ed25519. El servidor solo tiene la clave pública, así que puede verificar licencias sin internet
  pero no puede fabricarlas. La clave privada vive con el proveedor.

  Cada licencia está atada al código de un equipo: copiada a otra computadora no es válida.
*/

const PREFIX = "NH1";
const DAY = 86_400_000;
/** Margen para cambios normales de hora (zona horaria, ajuste del reloj). */
const CLOCK_TOLERANCE = 2 * DAY;

export class LicenseError extends Error {}

export interface LicensePayload {
  v: 1;
  /** Identificador de la licencia. */
  id: string;
  clinic: string;
  plan: Plan;
  /** Número de equipos contratados. */
  seats: number;
  /** Código del equipo servidor para el que se emitió. */
  serverId: string;
  issuedAt: string;
  expiresAt: string;
}

/* ───────────── Código del equipo ───────────── */

/** Identificador estable que da el sistema operativo, si se puede leer. */
function machineId(): string | null {
  try {
    if (process.platform === "win32") {
      const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], {
        encoding: "utf8",
        windowsHide: true,
      });
      return out.match(/MachineGuid\s+REG_SZ\s+(\S+)/)?.[1] ?? null;
    }
    if (process.platform === "darwin") {
      const out = execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8" });
      return out.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1] ?? null;
    }
    for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
      if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim() || null;
    }
  } catch {
    // Sin acceso al identificador del sistema: se usa el de la instalación.
  }
  return null;
}

/**
 * Código de este equipo con formato NH-XXXX-XXXX-XXXX. Sale del identificador del sistema
 * operativo; si no se puede leer, de un identificador que se guarda en la carpeta de datos.
 */
export function computeServerId(dataDir: string): string {
  let source = machineId();
  if (!source) {
    const file = path.join(dataDir, "install.id");
    try {
      source = fs.readFileSync(file, "utf8").trim();
    } catch {
      source = randomBytes(16).toString("hex");
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(file, `${source}\n`);
    }
  }
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const digest = createHash("sha256").update(`nuhealth:${source}`).digest();
  const chars = Array.from(digest.subarray(0, 12), (b) => alphabet[b % alphabet.length]).join("");
  return `NH-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

/* ───────────── Firmar y verificar ───────────── */

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

/** Acepta la clave pública en PEM o en base64 (DER SPKI). */
function loadPublicKey(text: string): KeyObject {
  try {
    return text.includes("BEGIN")
      ? createPublicKey(text)
      : createPublicKey({ key: Buffer.from(text, "base64"), format: "der", type: "spki" });
  } catch {
    throw new LicenseError("La clave pública de licencias configurada en el servidor no es válida.");
  }
}

/** Emite una licencia. Solo la usa el proveedor, que es quien tiene la clave privada. */
export function signLicense(payload: LicensePayload, privateKeyPem: string): string {
  const data = b64url(JSON.stringify(payload));
  const signature = sign(null, Buffer.from(data), createPrivateKey(privateKeyPem));
  return `${PREFIX}.${data}.${b64url(signature)}`;
}

/** Lee los datos de una licencia sin verificar la firma. */
export function decodeLicense(code: string): LicensePayload {
  const [prefix, data, signature] = code.replace(/\s+/g, "").split(".");
  if (prefix !== PREFIX || !data || !signature) throw new LicenseError("El código no tiene el formato de una licencia de NuHealth.");
  try {
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as LicensePayload;
    const valid =
      payload.v === 1 &&
      typeof payload.clinic === "string" &&
      (PLANS as readonly string[]).includes(payload.plan) &&
      typeof payload.serverId === "string" &&
      !Number.isNaN(Date.parse(payload.expiresAt));
    if (!valid) throw new Error("datos");
    return payload;
  } catch {
    throw new LicenseError("El código de licencia está incompleto o dañado.");
  }
}

/** Verifica la firma y devuelve los datos. Lanza LicenseError si la licencia no es auténtica. */
export function verifyLicense(code: string, publicKey: string): LicensePayload {
  const clean = code.replace(/\s+/g, "");
  const payload = decodeLicense(clean);
  const [, data = "", signature = ""] = clean.split(".");
  const authentic = verify(null, Buffer.from(data), loadPublicKey(publicKey), Buffer.from(signature, "base64url"));
  if (!authentic) throw new LicenseError("La firma de la licencia no es válida.");
  return payload;
}

/* ───────────── Estado ───────────── */

export interface LicenseDeps {
  /** Clave pública de verificación; null = modo desarrollo. */
  publicKey: string | null;
  serverId: string;
  trialDays: number;
  graceDays: number;
}

interface InstallInfo {
  installedAt: string;
  /** Última fecha en que el servidor estuvo en uso: sirve para detectar que atrasaron el reloj. */
  lastSeenAt: string;
}

const daysUntil = (target: number, now: number) => Math.max(0, Math.ceil((target - now) / DAY));

/** Calcula en qué estado está la licencia de este equipo. */
export async function licenseStatus(exec: Executor, deps: LicenseDeps, now = new Date()): Promise<LicenseStatus> {
  const base: LicenseStatus = {
    state: "desarrollo",
    readOnly: false,
    serverId: deps.serverId,
    clinic: null,
    plan: null,
    seats: null,
    expiresAt: null,
    daysLeft: null,
    problem: null,
  };
  if (!deps.publicKey) return base;

  const time = now.getTime();
  let install = await getSetting<InstallInfo>(exec, "install");
  if (!install) {
    install = { installedAt: now.toISOString(), lastSeenAt: now.toISOString() };
    await setSetting(exec, "install", install);
  }

  // Reloj atrasado: la fecha actual es anterior a la última vez que se usó el sistema.
  const lastSeen = Date.parse(install.lastSeenAt);
  if (time < lastSeen - CLOCK_TOLERANCE) {
    return {
      ...base,
      state: "reloj",
      readOnly: true,
      problem: "La fecha de este equipo es anterior a la última fecha de uso. Corrige la fecha y la hora.",
    };
  }
  if (time > lastSeen + 10 * 60_000) {
    await setSetting(exec, "install", { ...install, lastSeenAt: now.toISOString() });
  }

  // Licencia instalada.
  let problem: string | null = null;
  const code = await getSetting<string>(exec, "license");
  if (code) {
    try {
      const license = verifyLicense(code, deps.publicKey);
      if (license.serverId !== deps.serverId) throw new LicenseError("La licencia instalada se emitió para otro equipo.");
      const expires = Date.parse(license.expiresAt);
      const info = {
        ...base,
        clinic: license.clinic,
        plan: license.plan,
        seats: license.seats,
        expiresAt: new Date(expires),
      };
      if (time <= expires) return { ...info, state: "activa", daysLeft: daysUntil(expires, time) };
      const graceEnds = expires + deps.graceDays * DAY;
      if (time <= graceEnds) return { ...info, state: "gracia", daysLeft: daysUntil(graceEnds, time) };
      return { ...info, state: "vencida", readOnly: true, daysLeft: 0 };
    } catch (error) {
      problem = error instanceof LicenseError ? error.message : "No se pudo leer la licencia instalada.";
    }
  }

  // Sin licencia válida: periodo de prueba desde la instalación.
  const trialEnds = Date.parse(install.installedAt) + deps.trialDays * DAY;
  if (time <= trialEnds) return { ...base, state: "prueba", daysLeft: daysUntil(trialEnds, time), problem };
  return { ...base, state: "sin_licencia", readOnly: true, daysLeft: 0, problem };
}

/** Mensaje que recibe quien intenta guardar algo con el sistema en solo lectura. */
export function readOnlyMessage(status: LicenseStatus): string {
  switch (status.state) {
    case "reloj":
      return "El sistema está en solo lectura porque la fecha del equipo fue atrasada. Corrige la fecha y la hora.";
    case "vencida":
      return "La licencia venció y el sistema está en solo lectura. Puedes consultar, imprimir y respaldar; para registrar datos, renueva la licencia.";
    default:
      return "El periodo de prueba terminó y el sistema está en solo lectura. Puedes consultar, imprimir y respaldar; para registrar datos, instala una licencia.";
  }
}

/** Valida una licencia para este equipo y la guarda. */
export async function installLicense(exec: Executor, deps: LicenseDeps, code: string): Promise<LicensePayload> {
  if (!deps.publicKey) {
    throw new LicenseError("Este servidor corre en modo desarrollo: no tiene clave pública para verificar licencias.");
  }
  const clean = code.replace(/\s+/g, "");
  const license = verifyLicense(clean, deps.publicKey);
  if (license.serverId !== deps.serverId) {
    throw new LicenseError(`Esta licencia se emitió para otro equipo (${license.serverId}). El código de este equipo es ${deps.serverId}.`);
  }
  await setSetting(exec, "license", clean);
  return license;
}
