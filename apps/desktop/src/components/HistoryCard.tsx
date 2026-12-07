import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus, Stethoscope } from "lucide-react";
import { Link, useNavigate } from "react-router";
import { errorMessage, queryClient, useTRPC } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useCan, useSession } from "../lib/session";
import { Badge, Button, Card, CardTitle, Notice, Spinner } from "./ui";

/** Historia clínica en la ficha del paciente: consultas anteriores y el botón para iniciar una. */
export default function HistoryCard({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const me = useSession();
  const navigate = useNavigate();
  const allowed = can("records.view");
  const list = useQuery(trpc.consultations.list.queryOptions({ patientId }, { enabled: allowed }));
  const create = useMutation(
    trpc.consultations.create.mutationOptions({
      onSuccess: async ({ id }) => {
        await queryClient.invalidateQueries();
        navigate(`/consultas/${id}`);
      },
    }),
  );

  if (!allowed) {
    return (
      <Card>
        <div className="flex items-center gap-4">
          <span className="grid size-12 shrink-0 place-items-center rounded-full bg-field text-ink-2">
            <Stethoscope className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-semibold">Historia clínica</p>
            <p className="text-sm text-ink-2">Tu rol no tiene acceso a las consultas de los pacientes.</p>
          </div>
        </div>
      </Card>
    );
  }

  const canStart = can("records.edit") && me.attends;
  const myDraft = list.data?.find((c) => c.status === "borrador" && c.doctorId === me.id);

  return (
    <Card>
      <CardTitle
        action={
          canStart ? (
            <Button size="sm" onClick={() => create.mutate({ patientId })} loading={create.isPending} icon={<Plus className="size-4" />}>
              {myDraft ? "Seguir consulta" : "Nueva consulta"}
            </Button>
          ) : undefined
        }
      >
        Historia clínica
      </CardTitle>

      {create.isError ? (
        <div className="mb-3">
          <Notice>{errorMessage(create.error)}</Notice>
        </div>
      ) : null}

      {list.isPending ? (
        <div className="grid place-items-center py-8">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">
          Sin consultas registradas.
          {can("records.edit") && !me.attends ? " Para iniciar una, un administrador debe marcar en Usuarios que atiendes pacientes." : ""}
        </p>
      ) : (
        <ul className="-mx-2">
          {list.data.map((c) => {
            const summary = c.diagnoses.map((d) => d.text).join(" · ") || c.reason || "Sin diagnóstico todavía";
            return (
              <li key={c.id} className="border-b border-line last:border-0">
                <Link to={`/consultas/${c.id}`} className="flex items-center gap-3 rounded-2xl p-2.5 transition hover:bg-field">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{summary}</span>
                    <span className="block truncate text-[13px] text-ink-3">
                      {formatDateTime(c.startedAt)} · {c.doctorName}
                    </span>
                  </span>
                  {c.status === "borrador" ? <Badge solid>Borrador</Badge> : null}
                  <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}
