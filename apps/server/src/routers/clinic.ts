import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { clinicInput } from "@nuhealth/shared";
import { clinic } from "../db/schema";
import { audit } from "../lib/audit";
import { authedProcedure, requireLicense, router, withPermission } from "../trpc";

export const clinicRouter = router({
  get: authedProcedure.query(async ({ ctx }) => {
    const [row] = await ctx.db.select().from(clinic).limit(1);
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "La clínica todavía no está configurada." });
    return row;
  }),

  update: withPermission("clinic.manage")
    .use(requireLicense)
    .input(clinicInput)
    .mutation(async ({ ctx, input }) => {
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(clinic)
          .set({
            name: input.name,
            taxId: input.taxId || null,
            phone: input.phone || null,
            address: input.address || null,
            ...(input.country ? { country: input.country } : {}),
          })
          .where(eq(clinic.id, 1));
        await audit(tx, { user: ctx.user, action: "clinic.updated", entity: "clinic", entityId: "1" });
      });
      return { ok: true };
    }),
});
