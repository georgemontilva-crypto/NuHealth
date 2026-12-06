import { TRPCError } from "@trpc/server";
import { licenseInstallInput } from "@nuhealth/shared";
import { audit } from "../lib/audit";
import { LicenseError, installLicense, licenseStatus } from "../lib/license";
import { authedProcedure, licenseDeps, router, withPermission } from "../trpc";

export const licenseRouter = router({
  /** Estado de la licencia. Lo consulta toda sesión para mostrar el aviso de solo lectura. */
  status: authedProcedure.query(({ ctx }) => licenseStatus(ctx.db, licenseDeps(ctx))),

  install: withPermission("license.manage")
    .input(licenseInstallInput)
    .mutation(async ({ ctx, input }) => {
      try {
        const license = await ctx.db.transaction(async (tx) => {
          const installed = await installLicense(tx, licenseDeps(ctx), input.code);
          await audit(tx, {
            user: ctx.user,
            action: "license.installed",
            detail: { id: installed.id, plan: installed.plan, expiresAt: installed.expiresAt },
          });
          return installed;
        });
        return { clinic: license.clinic, plan: license.plan, expiresAt: new Date(license.expiresAt) };
      } catch (error) {
        if (error instanceof LicenseError) throw new TRPCError({ code: "BAD_REQUEST", message: error.message });
        throw error;
      }
    }),
});
