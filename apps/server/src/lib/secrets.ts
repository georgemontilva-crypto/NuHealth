import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Claves que el servidor guarda en disco (la de los respaldos y las de la conexión cifrada).
 *
 * En Windows se guardan protegidas por el propio sistema (DPAPI, ámbito del equipo): el archivo
 * copiado a otra computadora, a un pendrive o a una carpeta sincronizada no se puede abrir.
 * No reemplaza al cifrado del disco: quien se lleve la computadora entera sin BitLocker puede
 * recuperar las claves del sistema. En otros sistemas el archivo queda solo con permisos de dueño.
 */
export interface Protector {
  name: "windows" | "archivo";
  protect: (plain: Buffer) => Buffer;
  unprotect: (stored: Buffer) => Buffer;
}

const PREFIX = "NHDPAPI1:";

/** Texto fijo que ata lo protegido a NuHealth: otro programa del mismo equipo no lo abre por accidente. */
const ENTROPY = Buffer.from("NuHealth/claves/v1").toString("base64");

function powershell(operation: "Protect" | "Unprotect", data: Buffer): Buffer {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Security",
    "$data = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())",
    `$entropy = [Convert]::FromBase64String('${ENTROPY}')`,
    `$out = [System.Security.Cryptography.ProtectedData]::${operation}($data, $entropy, [System.Security.Cryptography.DataProtectionScope]::LocalMachine)`,
    "[Console]::Out.Write([Convert]::ToBase64String($out))",
  ].join("; ");
  const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], {
    input: data.toString("base64"),
    encoding: "utf8",
    windowsHide: true,
    timeout: 30_000,
  });
  if (result.error || result.status !== 0 || !result.stdout.trim()) {
    throw new Error(`Windows no pudo ${operation === "Protect" ? "proteger" : "abrir"} la clave: ${(result.stderr || result.error?.message || "sin respuesta").trim().slice(0, 300)}`);
  }
  return Buffer.from(result.stdout.trim(), "base64");
}

const windowsProtector: Protector = {
  name: "windows",
  protect: (plain) => powershell("Protect", plain),
  unprotect: (stored) => powershell("Unprotect", stored),
};

const fileProtector: Protector = { name: "archivo", protect: (plain) => plain, unprotect: (stored) => stored };

let protector: Protector = process.platform === "win32" ? windowsProtector : fileProtector;
const cache = new Map<string, { mtimeMs: number; size: number; value: string }>();

/** Solo para pruebas: cambia cómo se protegen las claves. Devuelve una función que lo deja como estaba. */
export function useProtector(next: Protector): () => void {
  const previous = protector;
  protector = next;
  cache.clear();
  return () => {
    protector = previous;
    cache.clear();
  };
}

/** Cómo se están protegiendo las claves en este equipo. */
export function secretsProtection(): Protector["name"] {
  return protector.name;
}

let warned = false;

/** Guarda una clave. Si Windows no logra protegerla, se guarda igual (con aviso) para no dejar el sistema sin funcionar. */
export function writeSecretFile(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  let content = text;
  if (protector.name === "windows") {
    try {
      content = `${PREFIX}${protector.protect(Buffer.from(text, "utf8")).toString("base64")}\n`;
    } catch (error) {
      if (!warned) console.error("Las claves se guardan sin la protección de Windows:", error instanceof Error ? error.message : error);
      warned = true;
    }
  }
  writeFileSync(file, content, { mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    // En Windows los permisos de archivo no se manejan así.
  }
  cache.delete(file);
}

/** Dice si un archivo de clave está guardado con la protección de Windows. */
export function isProtectedFile(file: string): boolean {
  try {
    return readFileSync(file, "utf8").startsWith(PREFIX);
  } catch {
    return false;
  }
}

/**
 * Lee una clave, o null si el archivo no existe. Una clave guardada antes sin protección
 * (instalaciones anteriores) se protege al leerla. Lanza un error si el archivo está protegido
 * por otra computadora: no hay forma de abrirlo aquí.
 */
export function readSecretFile(file: string): string | null {
  if (!existsSync(file)) return null;
  const stat = statSync(file);
  const cached = cache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;

  const raw = readFileSync(file, "utf8");
  let value: string;
  if (raw.startsWith(PREFIX)) {
    value = protector.unprotect(Buffer.from(raw.slice(PREFIX.length).trim(), "base64")).toString("utf8");
  } else {
    value = raw;
    if (protector.name === "windows" && raw.trim()) {
      writeSecretFile(file, raw);
    }
  }
  const after = statSync(file);
  cache.set(file, { mtimeMs: after.mtimeMs, size: after.size, value });
  return value;
}
