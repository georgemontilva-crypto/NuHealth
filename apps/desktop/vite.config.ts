import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Rutas relativas: la misma compilación sirve dentro de Tauri y desde el servidor local.
  base: "./",
  clearScreen: false,
  server: {
    port: 5173,
    strictPort: true,
    host: true,
    proxy: {
      "/trpc": "http://localhost:4400",
    },
  },
});
