import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Envoltorio nativo de la app del paciente (Android; iPhone usa esta misma configuración).
 * La app lleva la interfaz dentro y habla con el servicio de la clínica por internet:
 * la dirección se fija al compilar, con VITE_API_URL.
 */
const config: CapacitorConfig = {
  appId: "com.nuhealth.paciente",
  appName: "Mi clínica",
  webDir: "dist",
  android: { allowMixedContent: false },
};

export default config;
