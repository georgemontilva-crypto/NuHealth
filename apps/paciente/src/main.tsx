import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Instalable y con arranque sin conexión. En desarrollo y en la app nativa (que ya lleva todo dentro) no se registra.
if (import.meta.env.PROD && !import.meta.env.VITE_API_URL && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  });
}
