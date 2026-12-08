import { randomInt } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Código de instalación. Mientras la clínica no está configurada, cualquiera que llegue a la
 * dirección del servidor podría crear al administrador. Por eso, desde otro equipo (o desde
 * internet) la configuración inicial y la restauración piden este código, que solo ve quien
 * tiene acceso al servidor: sale en su ventana o registro y queda en la carpeta de datos.
 * En la propia computadora del servidor no hace falta.
 */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const fileOf = (dataDir: string) => path.join(dataDir, "codigo-de-instalacion.txt");

const clean = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Devuelve el código vigente, creándolo si no existe. Formato XXXX-XXXX. */
export function setupCode(dataDir: string): string {
  const file = fileOf(dataDir);
  if (existsSync(file)) {
    const saved = clean(readFileSync(file, "utf8"));
    if (saved.length === 8) return `${saved.slice(0, 4)}-${saved.slice(4)}`;
  }
  const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(file, `${code.slice(0, 4)}-${code.slice(4)}\n`, { mode: 0o600 });
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Compara sin importar guiones, espacios ni mayúsculas. Un intento fallido tarda a propósito. */
export async function checkSetupCode(dataDir: string, given: string | undefined): Promise<boolean> {
  const ok = clean(given ?? "") === clean(setupCode(dataDir));
  if (!ok) await new Promise((resolve) => setTimeout(resolve, 700));
  return ok;
}

/** Una vez configurada la clínica el código ya no sirve para nada. */
export function clearSetupCode(dataDir: string): void {
  rmSync(fileOf(dataDir), { force: true });
}
