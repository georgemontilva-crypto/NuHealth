import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, CircleCheck, ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { AUDIT_ACTION_LABELS } from "@nuhealth/shared";
import { Badge, Button, Card, EmptyState, IconButton, PageHeader, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDateTime } from "../lib/format";

const PAGE_SIZE = 50;

const ENTITY_LABELS: Record<string, string> = {
  patient: "Paciente",
  user: "Usuario",
  clinic: "Clínica",
};

export default function Audit() {
  const trpc = useTRPC();
  const [page, setPage] = useState(1);
  const list = useQuery(trpc.audit.list.queryOptions({ page, pageSize: PAGE_SIZE }, { placeholderData: keepPreviousData }));
  const verify = useMutation(trpc.audit.verify.mutationOptions());

  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        title="Auditoría"
        subtitle="Registro de quién vio o cambió cada dato. Solo se pueden agregar entradas."
        actions={
          <Button variant="secondary" onClick={() => verify.mutate()} loading={verify.isPending} icon={<ShieldCheck className="size-[18px]" />}>
            Verificar integridad
          </Button>
        }
      />

      {verify.data ? (
        <div
          role="status"
          className={`mb-4 flex items-center gap-3 rounded-card px-5 py-4 text-[15px] font-medium ${
            verify.data.ok ? "bg-invert text-on-invert" : "border-2 border-ink bg-surface"
          }`}
        >
          {verify.data.ok ? <CircleCheck className="size-5 shrink-0" /> : <TriangleAlert className="size-5 shrink-0" />}
          {verify.data.ok
            ? `Registro íntegro: ${verify.data.entries} entradas verificadas, ninguna alterada.`
            : `El registro fue alterado a partir de la entrada ${verify.data.brokenAt}. Avisa al administrador.`}
        </div>
      ) : null}
      {verify.isError ? <p className="mb-4 text-sm font-medium">{errorMessage(verify.error)}</p> : null}

      <Card className="!p-3 sm:!p-4">
        {list.isPending ? (
          <div className="grid place-items-center py-20">
            <Spinner className="size-7" />
          </div>
        ) : list.isError ? (
          <EmptyState icon={<ShieldCheck className="size-6" />} title="No se pudo cargar el registro" text={errorMessage(list.error)} />
        ) : (
          <ul style={{ opacity: list.isPlaceholderData ? 0.6 : 1 }}>
            {list.data.items.map((entry) => (
              <li key={entry.id} className="flex items-start gap-3 border-b border-line px-2 py-3.5 last:border-0 sm:items-center sm:gap-4 sm:px-3">
                <span className="tabular mt-0.5 w-12 shrink-0 text-xs text-ink-3 sm:mt-0">#{entry.id}</span>
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">{AUDIT_ACTION_LABELS[entry.action] ?? entry.action}</p>
                  <p className="text-[13px] text-ink-3">
                    {entry.username ? `@${entry.username}` : "Sistema"}
                    <span className="sm:hidden"> · {formatDateTime(entry.at)}</span>
                  </p>
                </div>
                {entry.entity ? <Badge className="hidden sm:inline-flex">{ENTITY_LABELS[entry.entity] ?? entry.entity}</Badge> : null}
                <time dateTime={entry.at.toISOString()} className="tabular hidden shrink-0 text-sm text-ink-2 sm:block">
                  {formatDateTime(entry.at)}
                </time>
              </li>
            ))}
          </ul>
        )}

        {pages > 1 ? (
          <div className="flex items-center justify-between gap-3 px-2 pb-1 pt-4">
            <p className="text-[13px] text-ink-3">
              Página {page} de {pages} · {total} entradas
            </p>
            <div className="flex gap-2">
              <IconButton label="Página anterior" disabled={page <= 1} onClick={() => setPage((p) => p - 1)} className="disabled:opacity-40">
                <ChevronLeft className="size-[18px]" />
              </IconButton>
              <IconButton label="Página siguiente" disabled={page >= pages} onClick={() => setPage((p) => p + 1)} className="disabled:opacity-40">
                <ChevronRight className="size-[18px]" />
              </IconButton>
            </div>
          </div>
        ) : null}
      </Card>
    </>
  );
}
