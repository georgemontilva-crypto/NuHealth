import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Raíz del paquete del servidor: la primera carpeta hacia arriba que contiene `drizzle/`. */
function findServerRoot(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(path.join(dir, "drizzle", "meta", "_journal.json"))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error("No se encontró la carpeta de migraciones (drizzle/).");
}

export const serverRoot = findServerRoot();
export const migrationsFolder = path.join(serverRoot, "drizzle");

/**
 * Clave pública de licencias: variable NUHEALTH_LICENSE_PUBLIC_KEY o archivo license-public.pem
 * junto al servidor. Devuelve null si no hay ninguna (modo desarrollo).
 */
export function findLicensePublicKey(): string | null {
  const fromEnv = process.env.NUHEALTH_LICENSE_PUBLIC_KEY?.trim();
  if (fromEnv) return fromEnv;
  const file = path.join(serverRoot, "license-public.pem");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : null;
}

/** Carpeta con la interfaz ya compilada, si existe. */
export function findUiDir(): string | null {
  const candidates = [
    process.env.NUHEALTH_UI_DIR,
    path.join(serverRoot, "..", "desktop", "dist"),
    path.join(serverRoot, "ui"),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(path.join(p, "index.html"))) ?? null;
}
