import { createExpressMiddleware } from "@trpc/server/adapters/express";
import cors from "cors";
import express, { type Express } from "express";
import type { Config } from "./config";
import type { Database } from "./db/client";
import { resolveSession } from "./lib/sessions";
import { findUiDir } from "./paths";
import { appRouter } from "./router";
import type { Context } from "./trpc";

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

export function createApp(database: Database, config: Config): Express {
  const app = express();
  app.disable("x-powered-by");

  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    next();
  });

  // La sesión viaja en la cabecera Authorization, no en cookies, así que aceptar
  // cualquier origen de la red local no expone la sesión a otras páginas.
  app.use(cors({ origin: true, maxAge: 600 }));

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    "/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext: async ({ req }): Promise<Context> => {
        const token = bearerToken(req.headers.authorization);
        const session = token ? await resolveSession(database.db, config, token) : null;
        return {
          db: database.db,
          config,
          engine: database.engine,
          user: session?.user ?? null,
          sessionId: session?.sessionId ?? null,
        };
      },
    }),
  );

  // Interfaz compilada: permite abrir el sistema desde cualquier navegador de la red local.
  const uiDir = findUiDir();
  if (uiDir) app.use(express.static(uiDir));

  return app;
}
