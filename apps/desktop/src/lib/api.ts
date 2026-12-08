import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createTRPCClient, httpBatchLink, TRPCClientError } from "@trpc/client";
import type { inferRouterOutputs } from "@trpc/server";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { useSyncExternalStore } from "react";
import superjson from "superjson";
import type { AppRouter } from "@nuhealth/server";

export type Outputs = inferRouterOutputs<AppRouter>;

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();

/* ───────────── Dirección del servidor local ───────────── */

const SERVER_KEY = "nuhealth.server";
const TOKEN_KEY = "nuhealth.token";

/** Verdadero cuando la interfaz corre dentro de la app de escritorio (Tauri). */
export const isDesktopApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/**
 * Dirección base del servidor. En el navegador la interfaz la sirve el propio
 * servidor, así que basta una ruta relativa; la app de escritorio necesita la dirección completa.
 */
export function getServerUrl(): string {
  const saved = localStorage.getItem(SERVER_KEY);
  if (saved) return saved;
  return isDesktopApp ? "http://localhost:4400" : "";
}

export function setServerUrl(url: string) {
  const clean = url.trim().replace(/\/+$/, "");
  if (clean) localStorage.setItem(SERVER_KEY, clean);
  else localStorage.removeItem(SERVER_KEY);
}

/* ───────────── Sesión ───────────── */

const listeners = new Set<() => void>();

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set(token: string) {
    localStorage.setItem(TOKEN_KEY, token);
    listeners.forEach((fn) => fn());
  },
  clear() {
    if (localStorage.getItem(TOKEN_KEY) === null) return;
    localStorage.removeItem(TOKEN_KEY);
    listeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};

/** Cierra la sesión en este equipo y deja la app en la pantalla de inicio. */
export function endSession() {
  tokenStore.clear();
  queryClient.clear();
  window.location.hash = "/";
}

export function useToken(): string | null {
  return useSyncExternalStore(tokenStore.subscribe, tokenStore.get);
}

/* ───────────── Errores ───────────── */

function isUnauthorized(error: unknown): boolean {
  return error instanceof TRPCClientError && error.data?.code === "UNAUTHORIZED";
}

/** Convierte cualquier error de la API en un mensaje para mostrar a la persona. */
export function errorMessage(error: unknown): string {
  if (error instanceof TRPCClientError) {
    if (!error.data) return "No se pudo conectar con el servidor local.";
    // Los errores de validación llegan como una lista en JSON; se muestra el primero.
    try {
      const issues = JSON.parse(error.message) as { message?: string }[];
      if (Array.isArray(issues) && issues[0]?.message) return issues[0].message;
    } catch {
      // No era JSON: el mensaje ya es legible.
    }
    return error.message;
  }
  return "Ocurrió un error inesperado.";
}

/* ───────────── Clientes ───────────── */

function handleError(error: unknown) {
  if (isUnauthorized(error) && tokenStore.get()) {
    tokenStore.clear();
    queryClient.clear();
  }
}

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: handleError }),
  mutationCache: new MutationCache({ onError: handleError }),
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: (failures, error) => !(error instanceof TRPCClientError && error.data) && failures < 1,
    },
  },
});

export const trpcClient = createTRPCClient<AppRouter>({
  links: [
    httpBatchLink({
      url: `${getServerUrl()}/trpc`,
      transformer: superjson,
      headers() {
        const token = tokenStore.get();
        return token ? { authorization: `Bearer ${token}` } : {};
      },
    }),
  ],
});

/* ───────────── Respaldos por HTTP ───────────── */

async function failure(response: Response, fallback: string): Promise<Error> {
  try {
    const body = (await response.json()) as { error?: string };
    return new Error(body.error ?? fallback);
  } catch {
    return new Error(fallback);
  }
}

/** Descarga un respaldo cifrado al equipo desde el que se está usando el sistema. */
export async function downloadBackup(name: string): Promise<void> {
  const response = await fetch(`${getServerUrl()}/api/backups/${encodeURIComponent(name)}`, {
    headers: { authorization: `Bearer ${tokenStore.get() ?? ""}` },
  });
  if (!response.ok) throw await failure(response, "No se pudo descargar el respaldo.");
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Restaura un respaldo en una instalación nueva. */
export async function restoreFromFile(file: File, recoveryKey: string, setupCode = ""): Promise<{ clinic: string | null; createdAt: string }> {
  let response: Response;
  try {
    response = await fetch(`${getServerUrl()}/api/restore`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream", "x-recovery-key": recoveryKey.trim(), "x-setup-code": setupCode.trim() },
      body: file,
    });
  } catch {
    throw new Error("No se pudo conectar con el servidor local.");
  }
  if (!response.ok) throw await failure(response, "No se pudo restaurar el respaldo.");
  return (await response.json()) as { clinic: string | null; createdAt: string };
}
