import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Varias pruebas levantan dos bases embebidas completas y cifran contraseñas con Argon2:
    // tardan unos segundos y con la carga de las demás pasan del límite por defecto (5 s).
    testTimeout: 20_000,
  },
});
