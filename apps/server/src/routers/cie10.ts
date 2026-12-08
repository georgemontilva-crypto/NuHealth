import { z } from "zod";
import { cie10Size, searchCie10 } from "../lib/cie10";
import { router, withPermission } from "../trpc";

// Lo usa quien puede ver la historia clínica: es un catálogo público, sin datos de pacientes.
const view = withPermission("records.view");

export const cie10Router = router({
  /** Cuántos códigos tiene el catálogo instalado (0 si falta el archivo). */
  info: view.query(() => ({ size: cie10Size() })),

  /** Busca diagnósticos por código o por palabras de la descripción. */
  search: view
    .input(z.object({ q: z.string().trim().max(80), limit: z.number().int().min(1).max(50).default(20) }))
    .query(({ input }) => searchCie10(input.q, input.limit)),
});
