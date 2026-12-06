import { existsSync } from "node:fs";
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

/** Carpeta con la interfaz ya compilada, si existe. */
export function findUiDir(): string | null {
  const candidates = [
    process.env.NUHEALTH_UI_DIR,
    path.join(serverRoot, "..", "desktop", "dist"),
    path.join(serverRoot, "ui"),
  ].filter((p): p is string => Boolean(p));
  return candidates.find((p) => existsSync(path.join(p, "index.html"))) ?? null;
}
