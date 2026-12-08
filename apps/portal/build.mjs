// Empaqueta el servicio de la app del paciente en dist/index.mjs.
import { build } from "esbuild";

await build({
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  packages: "external",
  // El contrato compartido es TypeScript del propio repositorio: va dentro del archivo.
  plugins: [
    {
      name: "compartido",
      setup(b) {
        b.onResolve({ filter: /^@nuhealth\/shared$/ }, () => ({ path: new URL("../../packages/shared/src/index.ts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1") }));
      },
    },
  ],
});
console.log("Servicio compilado en dist/index.mjs");
