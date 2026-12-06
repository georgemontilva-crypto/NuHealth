import { count, desc } from "drizzle-orm";
import { z } from "zod";
import { auditLog } from "../db/schema";
import { verifyChain } from "../lib/audit";
import { router, withPermission } from "../trpc";

const view = withPermission("audit.view");

export const auditRouter = router({
  list: view
    .input(
      z.object({
        page: z.number().int().min(1).default(1),
        pageSize: z.number().int().min(1).max(200).default(50),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [totalRow] = await ctx.db.select({ n: count() }).from(auditLog);
      const items = await ctx.db
        .select({
          id: auditLog.id,
          at: auditLog.at,
          username: auditLog.username,
          action: auditLog.action,
          entity: auditLog.entity,
          entityId: auditLog.entityId,
          detail: auditLog.detail,
        })
        .from(auditLog)
        .orderBy(desc(auditLog.id))
        .limit(input.pageSize)
        .offset((input.page - 1) * input.pageSize);
      return { items, total: totalRow?.n ?? 0, page: input.page, pageSize: input.pageSize };
    }),

  /** Recalcula la cadena de hashes para confirmar que nadie alteró el registro. */
  verify: view.mutation(({ ctx }) => verifyChain(ctx.db)),
});
