// Compila todo lo que el servidor necesita para funcionar solo:
//   1. La interfaz (apps/desktop/dist), que el servidor entrega a los navegadores.
//   2. El servidor en un solo archivo (dist/index.mjs).
// Las dependencias de npm quedan externas; solo se incluye el código propio y @nuhealth/shared.
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// 1. Interfaz. Se puede omitir con NUHEALTH_SKIP_UI=1 cuando ya está compilada.
if (!process.env.NUHEALTH_SKIP_UI) {
  const desktop = path.join(here, "..", "desktop");
  const require = createRequire(path.join(desktop, "package.json"));
  const vite = path.join(path.dirname(require.resolve("vite/package.json")), "bin", "vite.js");
  execFileSync(process.execPath, [vite, "build"], { cwd: desktop, stdio: "inherit" });
}

// 2. Servidor.
const pkg = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith("@nuhealth/"));

await build({
  absWorkingDir: here,
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external,
  sourcemap: true,
  logLevel: "info",
});
