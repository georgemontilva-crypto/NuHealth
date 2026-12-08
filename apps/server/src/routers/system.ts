import { TRPCError } from "@trpc/server";
import { count, sql } from "drizzle-orm";
import { APP_VERSION, setupInput } from "@nuhealth/shared";
import { clinic, users } from "../db/schema";
import { audit } from "../lib/audit";
import { cachedDiskProtection } from "../lib/disk";
import { secretsProtection } from "../lib/secrets";
import { checkSetupCode, clearSetupCode } from "../lib/setupCode";
import { hashPassword } from "../lib/security";
import { createSession } from "../lib/sessions";
import { authedProcedure, publicProcedure, router, withPermission } from "../trpc";

export const systemRouter = router({
  /** Estado general: si ya existe un administrador y cómo se llama la clínica. */
  status: publicProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db.select({ n: count() }).from(users);
    const [c] = await ctx.db.select({ name: clinic.name }).from(clinic).limit(1);
    const initialized = (row?.n ?? 0) > 0;
    return {
      initialized,
      /** La configuración inicial desde este equipo pide el código de instalación. */
      needsSetupCode: !initialized && ctx.connection !== undefined && !ctx.connection.local,
      clinicName: c?.name ?? null,
      version: APP_VERSION,
      engine: ctx.engine,
    };
  }),

  /** Cómo está protegida la conexión: si esta sesión viaja cifrada y por qué direcciones se entra seguro. */
  connection: authedProcedure.query(({ ctx }) => {
    const c = ctx.connection;
    return {
      secure: c?.secure ?? false,
      local: c?.local ?? false,
      tls: c?.tls ?? null,
    };
  }),

  /** Protección de los datos guardados en este equipo: cifrado del disco y cómo se guardan las claves. */
  protection: withPermission("clinic.manage").query(async ({ ctx }) => ({
    disk: await cachedDiskProtection(ctx.config.dataDir),
    /** "windows": protegidas por el sistema; "archivo": un archivo que solo lee la cuenta del servidor. */
    secrets: secretsProtection(),
    platform: process.platform,
  })),

  /** Configuración inicial: crea la clínica y el primer administrador. Solo funciona una vez. */
  setup: publicProcedure.input(setupInput).mutation(async ({ ctx, input }) => {
    // Desde la computadora del servidor no se pide código; desde cualquier otro lugar, sí.
    if (ctx.connection && !ctx.connection.local) {
      const [existing] = await ctx.db.select({ n: count() }).from(users);
      if ((existing?.n ?? 0) === 0 && !(await checkSetupCode(ctx.config.dataDir, input.setupCode))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "El código de instalación no es correcto. Está en la ventana o el registro del servidor." });
      }
    }
    const passwordHash = await hashPassword(input.password);
    const result = await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(727002)`);
      const [row] = await tx.select({ n: count() }).from(users);
      if ((row?.n ?? 0) > 0) {
        throw new TRPCError({ code: "FORBIDDEN", message: "El sistema ya fue configurado." });
      }
      await tx.insert(clinic).values({ id: 1, name: input.clinicName });
      const [admin] = await tx
        .insert(users)
        .values({
          username: input.username,
          fullName: input.fullName,
          role: "admin",
          passwordHash,
          lastLoginAt: new Date(),
        })
        .returning({ id: users.id, username: users.username });
      if (!admin) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo crear el administrador." });
      await audit(tx, {
        user: admin,
        action: "system.setup",
        entity: "clinic",
        entityId: "1",
        detail: { clinicName: input.clinicName },
      });
      const token = await createSession(tx, ctx.config, admin.id);
      return { token };
    });
    clearSetupCode(ctx.config.dataDir);
    return result;
  }),
});
