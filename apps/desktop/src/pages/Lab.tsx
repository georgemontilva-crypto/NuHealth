import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { BookOpen, FlaskConical, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { LabCatalog, LabOrderModal, NewLabOrder, labNo } from "../components/LabOrder";
import { Badge, Button, Card, EmptyState, Notice, PageHeader, Segmented, Spinner } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDateTime, timeAgo } from "../lib/format";
import { useCan } from "../lib/session";

export default function Lab() {
  const trpc = useTRPC();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState<"solicitada" | "lista">("solicitada");
  const [creating, setCreating] = useState(false);
  const [catalog, setCatalog] = useState(false);
  const openId = params.get("orden");
  const open = (id: string | null) =>
    setParams(
      (p) => {
        if (id) p.set("orden", id);
        else p.delete("orden");
        return p;
      },
      { replace: true },
    );

  const pending = useQuery(trpc.lab.pending.queryOptions());
  const list = useQuery(trpc.lab.orders.queryOptions({ status: tab }, { placeholderData: keepPreviousData }));

  return (
    <>
      <PageHeader
        title="Laboratorio"
        subtitle={pending.data ? `${pending.data === 1 ? "1 orden espera" : `${pending.data} órdenes esperan`} resultado` : "Sin órdenes pendientes"}
        actions={
          <>
            {can("lab.manage") ? (
              <Button variant="surface" onClick={() => setCatalog(true)} icon={<BookOpen className="size-[18px]" />}>
                Catálogo
              </Button>
            ) : null}
            {can("lab.request") ? (
              <Button onClick={() => setCreating(true)} icon={<Plus className="size-[18px]" />}>
                Nueva orden
              </Button>
            ) : null}
          </>
        }
      />

      <Card>
        <div className="mb-4">
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: "solicitada", label: `Pendientes${pending.data ? ` (${pending.data})` : ""}` },
              { value: "lista", label: "Listas" },
            ]}
          />
        </div>
        {list.isPending ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : list.isError ? (
          <Notice>{errorMessage(list.error)}</Notice>
        ) : list.data.length === 0 ? (
          <EmptyState
            icon={<FlaskConical className="size-6" />}
            title={tab === "solicitada" ? "Nada pendiente" : "Todavía no hay informes"}
            text={tab === "solicitada" ? "Las órdenes que pidan los médicos aparecerán aquí." : undefined}
          />
        ) : (
          <ul className="-mx-2">
            {list.data.map((o) => (
              <li key={o.id} className="border-b border-line last:border-0">
                <button type="button" onClick={() => open(o.id)} className="flex w-full items-center gap-3 rounded-2xl p-2.5 text-left transition hover:bg-field">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">
                      {o.patientLastName}, {o.patientFirstName}
                    </span>
                    <span className="block truncate text-[13px] text-ink-2">{o.tests.join(" · ")}</span>
                    <span className="tabular block truncate text-[13px] text-ink-3">
                      N.º {labNo(o.number)} · {tab === "solicitada" ? `pedida ${timeAgo(o.createdAt)}` : o.resultedAt ? formatDateTime(o.resultedAt) : ""}
                      {o.requestedBy ? ` · ${o.requestedBy}` : ""}
                    </span>
                  </span>
                  <Badge solid={tab === "lista"}>{o.tests.length === 1 ? "1 examen" : `${o.tests.length} exámenes`}</Badge>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {catalog ? <LabCatalog onClose={() => setCatalog(false)} /> : null}
      {creating ? (
        <NewLabOrder
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setTab("solicitada");
            open(id);
          }}
        />
      ) : null}
      {openId && !creating ? <LabOrderModal id={openId} onClose={() => open(null)} /> : null}
    </>
  );
}
