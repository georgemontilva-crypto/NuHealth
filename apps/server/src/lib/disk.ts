import { execFile } from "node:child_process";
import path from "node:path";

/**
 * Cifrado del disco donde viven los datos. NuHealth no cifra la base por su cuenta: usa el del
 * sistema operativo (BitLocker en Windows, FileVault en Mac), que protege todo el equipo si se lo
 * roban. Aquí solo se averigua si está activo, para avisar cuando no.
 */
export type DiskState = "protegido" | "en_proceso" | "sin_proteger" | "desconocido";

export interface DiskProtection {
  state: DiskState;
  /** Unidad o volumen revisado, si se pudo saber. */
  volume: string | null;
  /** Nombre del cifrado del sistema: "BitLocker", "FileVault"... */
  tool: string | null;
}

export type Runner = (command: string, args: string[]) => Promise<string | null>;

const run: Runner = (command, args) =>
  new Promise((resolve) => {
    execFile(command, args, { timeout: 20_000, windowsHide: true }, (error, stdout) => resolve(error ? null : String(stdout)));
  });

/**
 * BitLocker según el propio Windows. Se pregunta de dos formas: la primera necesita permisos de
 * administrador (los tiene el servicio); la segunda funciona con cualquier usuario.
 * Valores de la segunda: 1 y 6 cifrado, 3 cifrando, 5 suspendido (la clave queda expuesta), 2 sin cifrar.
 */
export function parseBitLocker(output: string | null): DiskState {
  const text = (output ?? "").trim().toLowerCase();
  if (!text) return "desconocido";
  const [source, value] = text.split("=").map((part) => part.trim());
  if (source === "volumen") {
    // ProtectionStatus: On/Off (o 1/0). VolumeStatus distingue si todavía está cifrando.
    const [protection, volume] = (value ?? "").split("|").map((part) => part.trim());
    if (volume?.includes("encryptioninprogress")) return "en_proceso";
    if (protection === "on" || protection === "1") return "protegido";
    if (protection === "off" || protection === "0") return "sin_proteger";
    return "desconocido";
  }
  if (source === "propiedad") {
    if (value === "1" || value === "6") return "protegido";
    if (value === "3") return "en_proceso";
    if (value === "2" || value === "4" || value === "5") return "sin_proteger";
  }
  return "desconocido";
}

const BITLOCKER_SCRIPT = (drive: string) =>
  [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$v = Get-BitLockerVolume -MountPoint '${drive}'`,
    "if ($v) { Write-Output ('volumen=' + $v.ProtectionStatus + '|' + $v.VolumeStatus); exit }",
    `$p = (New-Object -ComObject Shell.Application).NameSpace('${drive}').Self.ExtendedProperty('System.Volume.BitLockerProtection')`,
    "if ($p -ne $null) { Write-Output ('propiedad=' + $p) }",
  ].join("; ");

/** FileVault: "FileVault is On." / "FileVault is Off." / "Encryption in progress". */
export function parseFileVault(output: string | null): DiskState {
  const text = (output ?? "").toLowerCase();
  if (text.includes("in progress")) return "en_proceso";
  if (text.includes("filevault is on")) return "protegido";
  if (text.includes("filevault is off")) return "sin_proteger";
  return "desconocido";
}

export async function diskProtection(dataDir: string, platform: NodeJS.Platform = process.platform, runner: Runner = run): Promise<DiskProtection> {
  if (platform === "win32") {
    const drive = path.win32.parse(path.win32.resolve(dataDir)).root.replace(/\\$/, "");
    if (!/^[A-Za-z]:$/.test(drive)) return { state: "desconocido", volume: null, tool: "BitLocker" };
    const output = await runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", BITLOCKER_SCRIPT(drive)]);
    return { state: parseBitLocker(output), volume: drive.toUpperCase(), tool: "BitLocker" };
  }
  if (platform === "darwin") {
    return { state: parseFileVault(await runner("fdesetup", ["status"])), volume: null, tool: "FileVault" };
  }
  return { state: "desconocido", volume: null, tool: null };
}

let cached: { at: number; dataDir: string; value: DiskProtection } | null = null;

/** Igual que `diskProtection`, pero pregunta al sistema como mucho cada cinco minutos. */
export async function cachedDiskProtection(dataDir: string): Promise<DiskProtection> {
  if (cached && cached.dataDir === dataDir && Date.now() - cached.at < 5 * 60_000) return cached.value;
  const value = await diskProtection(dataDir);
  cached = { at: Date.now(), dataDir, value };
  return value;
}
