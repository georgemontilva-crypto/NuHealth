import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { format } from "node:util";

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Instalado como servicio, el servidor no tiene una ventana donde mostrar sus mensajes: se guardan
 * en un archivo. Al pasar de 5 MB el archivo se renombra a ".anterior" y se empieza uno nuevo.
 */
export function logToFile(file: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const write = (level: string, args: unknown[]) => {
    try {
      if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, `${file}.anterior`);
      const text = format(...args);
      if (text.trim()) appendFileSync(file, `${new Date().toISOString()} ${level} ${text}\n`);
    } catch {
      // Un disco lleno o un archivo bloqueado no deben tumbar el servidor.
    }
  };
  for (const [name, level] of [["log", "INFO "], ["warn", "AVISO"], ["error", "ERROR"]] as const) {
    const original = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      write(level, args);
      original(...args);
    };
  }
  process.on("uncaughtException", (error) => {
    write("ERROR", ["Error no controlado:", error]);
    process.exit(1);
  });
}
