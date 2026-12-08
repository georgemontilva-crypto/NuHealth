// Arma la carpeta que el instalador copia a la computadora de la clínica: el servidor en un solo
// archivo, el programa que lo ejecuta (Node), la interfaz, las migraciones y el catálogo CIE-10.
// Queda en apps/desktop/src-tauri/servidor y no necesita nada más para funcionar.
//
//   npm run build && node apps/server/package.mjs
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..");
const out = process.env.NUHEALTH_PACKAGE_DIR ?? path.join(here, "..", "desktop", "src-tauri", "servidor");
const modules = path.join(root, "node_modules");

// Se conserva el archivo de marcador que mantiene la carpeta en el repositorio.
for (const entry of existsSync(out) ? readdirSync(out) : []) {
  if (entry !== "LEEME.txt") rmSync(path.join(out, entry), { recursive: true, force: true });
}
mkdirSync(out, { recursive: true });

// 1. Servidor. Todo va dentro del archivo salvo lo que trae binarios o archivos propios,
//    que se copia tal cual más abajo.
const external = ["@electric-sql/pglite", "@node-rs/argon2", "pg-native", "pg-cloudflare"];
await build({
  absWorkingDir: here,
  entryPoints: ["src/index.ts"],
  outfile: path.join(out, "index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external,
  minify: false,
  legalComments: "none",
  logLevel: "warning",
  // Varias dependencias son CommonJS: necesitan `require`, `__filename` y `__dirname`.
  banner: {
    js: [
      'import { createRequire as __nhCreateRequire } from "node:module";',
      'import { fileURLToPath as __nhFileURLToPath } from "node:url";',
      'import { dirname as __nhDirname } from "node:path";',
      "const require = __nhCreateRequire(import.meta.url);",
      "const __filename = __nhFileURLToPath(import.meta.url);",
      "const __dirname = __nhDirname(__filename);",
    ].join("\n"),
  },
});

// 2. Dependencias con binarios: la base embebida y el cifrado de contraseñas (el de este sistema operativo).
const copyModule = (name) => cpSync(path.join(modules, name), path.join(out, "node_modules", name), { recursive: true, dereference: true });
copyModule("@electric-sql/pglite");
copyModule("@node-rs/argon2");
const natives = readdirSync(path.join(modules, "@node-rs")).filter((name) => name.startsWith(`argon2-${process.platform}-`));
if (natives.length === 0) throw new Error(`No está instalado el binario de argon2 para ${process.platform}.`);
for (const name of natives) copyModule(`@node-rs/${name}`);

// 3. Migraciones, catálogo CIE-10, interfaz y clave pública de licencias (si existe).
cpSync(path.join(here, "drizzle"), path.join(out, "drizzle"), { recursive: true });
cpSync(path.join(here, "catalog"), path.join(out, "catalog"), { recursive: true });
const ui = path.join(here, "..", "desktop", "dist");
if (!existsSync(path.join(ui, "index.html"))) throw new Error("Falta la interfaz compilada: ejecuta primero `npm run build`.");
cpSync(ui, path.join(out, "ui"), { recursive: true });
if (existsSync(path.join(here, "license-public.pem"))) cpSync(path.join(here, "license-public.pem"), path.join(out, "license-public.pem"));

// 4. PostgreSQL completo (solo Windows): el instalador lo deja como servicio para que la clínica no
//    dependa de la base embebida. Se toma de una instalación oficial de PostgreSQL en esta máquina
//    (variable NUHEALTH_PG_DIR, o PGROOT en las máquinas de GitHub).
if (process.platform === "win32") {
  const pgRoot = process.env.NUHEALTH_PG_DIR ?? process.env.PGROOT;
  if (pgRoot && existsSync(path.join(pgRoot, "bin", "postgres.exe"))) {
    const pgOut = path.join(out, "pgsql");
    const skip = /\.(pdb|lib)$|stackbuilder|pgbench|pg_regress|ecpg/i;
    for (const part of ["bin", "lib", "share"]) {
      cpSync(path.join(pgRoot, part), path.join(pgOut, part), { recursive: true, filter: (source) => !skip.test(source) && !/[\\/]share[\\/]doc/.test(source) });
    }
    // Bibliotecas de Visual C++ junto a los programas: así arranca aunque el equipo no las tenga instaladas.
    const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"]) {
      if (existsSync(path.join(system32, dll)) && !existsSync(path.join(pgOut, "bin", dll))) cpSync(path.join(system32, dll), path.join(pgOut, "bin", dll));
    }
    console.log(`PostgreSQL incluido desde ${pgRoot}`);
  } else if (process.env.NUHEALTH_REQUIRE_PG) {
    throw new Error("No se encontró PostgreSQL para incluir en el instalador (define NUHEALTH_PG_DIR).");
  } else {
    console.log("Aviso: no se encontró PostgreSQL; el instalador usará la base embebida.");
  }
}

// 5. Scripts de instalación y el programa que ejecuta el servidor.
cpSync(path.join(here, "windows"), out, { recursive: true });
cpSync(process.execPath, path.join(out, process.platform === "win32" ? "node.exe" : "node"));
writeFileSync(path.join(out, "package.json"), JSON.stringify({ name: "nuhealth-servidor", private: true, type: "module" }, null, 2));

console.log(`Servidor empaquetado en ${out}`);
