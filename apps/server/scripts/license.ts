/*
  Herramienta del proveedor para emitir licencias de NuHealth.

    npx tsx apps/server/scripts/license.ts keygen
    npx tsx apps/server/scripts/license.ts issue --clinic "Centro Médico X" --server NH-XXXX-XXXX-XXXX --plan clinica --days 365 --seats 10
    npx tsx apps/server/scripts/license.ts inspect <código>

  La clave privada se guarda fuera del repositorio (por defecto en la carpeta .nuhealth del
  usuario). Quien tenga esa clave puede emitir licencias: no se sube a GitHub ni se comparte.
*/
import { generateKeyPairSync, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLANS, type Plan } from "@nuhealth/shared";
import { decodeLicense, signLicense } from "../src/lib/license";
import { serverRoot } from "../src/paths";

const PRIVATE_KEY = path.join(os.homedir(), ".nuhealth", "license-private.pem");
const PUBLIC_KEY = path.join(serverRoot, "license-public.pem");

function fail(message: string): never {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

function flags(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg?.startsWith("--")) out[arg.slice(2)] = args[++i] ?? "";
  }
  return out;
}

const [command, ...rest] = process.argv.slice(2);

if (command === "keygen") {
  if (fs.existsSync(PRIVATE_KEY)) {
    fail(`Ya existe una clave privada en ${PRIVATE_KEY}.\n  Si la reemplazas, las licencias ya emitidas dejan de ser válidas. Bórrala a mano si de verdad quieres otra.`);
  }
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  fs.mkdirSync(path.dirname(PRIVATE_KEY), { recursive: true });
  fs.writeFileSync(PRIVATE_KEY, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  fs.writeFileSync(PUBLIC_KEY, publicKey.export({ type: "spki", format: "pem" }));
  console.log(`
  Clave privada: ${PRIVATE_KEY}
    Guárdala en un lugar seguro y haz una copia. No la subas a GitHub.

  Clave pública: ${PUBLIC_KEY}
    Súbela al repositorio: con ella cada servidor verifica las licencias.
`);
} else if (command === "issue") {
  const f = flags(rest);
  const keyPath = f.key || PRIVATE_KEY;
  if (!fs.existsSync(keyPath)) fail(`No se encontró la clave privada en ${keyPath}. Ejecuta primero: npx tsx apps/server/scripts/license.ts keygen`);
  if (!f.clinic) fail('Falta --clinic "Nombre de la clínica".');
  if (!/^NH-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(f.server ?? "")) {
    fail("Falta --server con el código del equipo (formato NH-XXXX-XXXX-XXXX). Se ve en Ajustes → Licencia.");
  }
  const plan = (f.plan || "consultorio") as Plan;
  if (!PLANS.includes(plan)) fail(`--plan debe ser uno de: ${PLANS.join(", ")}.`);
  const days = Number(f.days || 365);
  const seats = Number(f.seats || 1);
  if (!Number.isInteger(days) || days < 1) fail("--days debe ser un número entero de días.");
  if (!Number.isInteger(seats) || seats < 1) fail("--seats debe ser un número entero de equipos.");

  const now = new Date();
  const code = signLicense(
    {
      v: 1,
      id: randomUUID(),
      clinic: f.clinic,
      plan,
      seats,
      serverId: f.server as string,
      issuedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + days * 86_400_000).toISOString(),
    },
    fs.readFileSync(keyPath, "utf8"),
  );
  console.log(`\n  Licencia para ${f.clinic} · plan ${plan} · ${seats} equipo(s) · ${days} días\n\n${code}\n`);
} else if (command === "inspect") {
  const code = rest[0];
  if (!code) fail("Uso: npx tsx apps/server/scripts/license.ts inspect <código>");
  console.log(decodeLicense(code));
} else {
  console.log(`
  Uso:
    npx tsx apps/server/scripts/license.ts keygen
    npx tsx apps/server/scripts/license.ts issue --clinic "Nombre" --server NH-XXXX-XXXX-XXXX [--plan consultorio|centro|clinica] [--days 365] [--seats 1]
    npx tsx apps/server/scripts/license.ts inspect <código>
`);
}
