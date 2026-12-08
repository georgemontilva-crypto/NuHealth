import { useQuery } from "@tanstack/react-query";
import { BedDouble, ChevronRight, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { DISCHARGE_KIND_LABELS, stayDays } from "@nuhealth/shared";
import { AdmitModal, BedsManager, admissionNo, daysLabel, type Bed } from "../components/InpatientModals";
import { Avatar, Badge, Button, Card, CardTitle, EmptyState, Notice, PageHeader, Segmented, Spinner, cn } from "../components/ui";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDateTime, personInitials } from "../lib/format";
import { useCan } from "../lib/session";

/** Agrupa las camas por área, en el orden en que llegan. */
function byArea(beds: Bed[]): { area: string; beds: Bed[] }[] {
  const groups: { area: string; beds: Bed[] }[] = [];
  for (const bed of beds) {
    const group = groups.find((g) => g.area === bed.area);
    if (group) group.beds.push(bed);
    else groups.push({ area: bed.area, beds: [bed] });
  }
  return groups;
}

function BedTile({ bed, onAdmit }: { bed: Bed; onAdmit?: () => void }) {
  const o = bed.occupant;
  if (o) {
    return (
      <Link to={`/hospitalizacion/${o.admissionId}`} className="flex min-h-[132px] flex-col rounded-3xl bg-invert p-4 text-on-invert transition hover:opacity-90 active:scale-[0.99]">
        <span className="flex items-center justify-between gap-2 text-[13px] font-medium opacity-70">
          <span className="truncate">{bed.name}</span>
          <span className="tabular shrink-0">{daysLabel(stayDays(o.admittedAt))}</span>
        </span>
        <span className="mt-auto block truncate pt-4 text-[17px] font-semibold tracking-[-0.02em]">
          {o.lastName}, {o.firstName}
        </span>
        <span className="block truncate text-[13px] opacity-70">{o.reason}</span>
      </Link>
    );
  }
  const tile = "flex min-h-[132px] flex-col rounded-3xl bg-field p-4 text-left";
  const content = (
    <>
      <span className="truncate text-[13px] font-medium text-ink-2">{bed.name}</span>
      <span className="mt-auto flex items-center gap-2 pt-4 text-[15px] font-medium text-ink-3">
        {onAdmit ? <Plus className="size-4" aria-hidden /> : null}
        {onAdmit ? "Ingresar" : "Libre"}
      </span>
    </>
  );
  return onAdmit ? (
    <button type="button" onClick={onAdmit} className={cn(tile, "transition hover:bg-line active:scale-[0.99]")} aria-label={`Ingresar paciente en ${bed.name}`}>
      {content}
    </button>
  ) : (
    <div className={tile}>{content}</div>
  );
}

function Discharged() {
  const trpc = useTRPC();
  const list = useQuery(trpc.inpatient.list.queryOptions({ status: "egresada" }));
  if (list.isPending) {
    return (
      <div className="grid place-items-center py-10">
        <Spinner />
      </div>
    );
  }
  if (list.isError) return <Notice>{errorMessage(list.error)}</Notice>;
  if (list.data.length === 0) return <EmptyState icon={<BedDouble className="size-6" />} title="Todavía no hay egresos" />;
  return (
    <ul className="-mx-2">
      {list.data.map((a) => (
        <li key={a.id} className="border-b border-line last:border-0">
          <Link to={`/hospitalizacion/${a.id}`} className="flex items-center gap-3 rounded-2xl p-2.5 transition hover:bg-field">
            <Avatar text={personInitials({ firstName: a.patientFirstName, lastName: a.patientLastName })} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium">
                {a.patientLastName}, {a.patientFirstName}
              </span>
              <span className="tabular block truncate text-[13px] text-ink-3">
                N.º {admissionNo(a.number)} · {a.dischargedAt ? `egresó ${formatDateTime(a.dischargedAt)}` : ""} · {daysLabel(stayDays(a.admittedAt, a.dischargedAt ?? new Date()))}
              </span>
            </span>
            {a.dischargeKind ? <Badge className="hidden sm:inline-flex">{DISCHARGE_KIND_LABELS[a.dischargeKind]}</Badge> : null}
            <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function Inpatient() {
  const trpc = useTRPC();
  const can = useCan();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"censo" | "egresos">("censo");
  const [admitting, setAdmitting] = useState<{ bedId?: string } | null>(null);
  const [managing, setManaging] = useState(false);
  const beds = useQuery(trpc.inpatient.beds.queryOptions(undefined, { refetchInterval: 60_000 }));

  // Una cama desactivada solo se muestra mientras siga ocupada.
  const shown = (beds.data ?? []).filter((b) => b.active || b.occupant);
  const occupied = shown.filter((b) => b.occupant).length;
  const free = shown.length - occupied;
  const canAdmit = can("inpatient.admit");

  return (
    <>
      <PageHeader
        title="Hospitalización"
        subtitle={
          beds.data
            ? shown.length === 0
              ? "Sin camas configuradas"
              : `${occupied === 1 ? "1 paciente hospitalizado" : `${occupied} pacientes hospitalizados`} · ${free === 1 ? "1 cama libre" : `${free} camas libres`}`
            : " "
        }
        actions={
          <>
            {can("inpatient.manage") ? (
              <Button variant="surface" onClick={() => setManaging(true)} icon={<Settings2 className="size-[18px]" />}>
                Camas
              </Button>
            ) : null}
            {canAdmit ? (
              <Button onClick={() => setAdmitting({})} disabled={free === 0} icon={<Plus className="size-[18px]" />}>
                Ingresar paciente
              </Button>
            ) : null}
          </>
        }
      />

      <Card>
        <div className="mb-5">
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: "censo", label: `Censo${occupied ? ` (${occupied})` : ""}` },
              { value: "egresos", label: "Egresos" },
            ]}
          />
        </div>
        {tab === "egresos" ? (
          <Discharged />
        ) : beds.isPending ? (
          <div className="grid place-items-center py-10">
            <Spinner />
          </div>
        ) : beds.isError ? (
          <Notice>{errorMessage(beds.error)}</Notice>
        ) : shown.length === 0 ? (
          <EmptyState
            icon={<BedDouble className="size-6" />}
            title="Todavía no hay camas"
            text={can("inpatient.manage") ? "Agrega las camas de la clínica para empezar a hospitalizar." : "Administración debe agregar las camas de la clínica."}
            action={
              can("inpatient.manage") ? (
                <Button onClick={() => setManaging(true)} icon={<Plus className="size-[18px]" />}>
                  Agregar camas
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="space-y-6">
            {byArea(shown).map((group) => (
              <section key={group.area}>
                {group.area ? <CardTitle>{group.area}</CardTitle> : null}
                <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">
                  {group.beds.map((bed) => (
                    <BedTile key={bed.id} bed={bed} onAdmit={canAdmit && bed.active ? () => setAdmitting({ bedId: bed.id }) : undefined} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </Card>

      {managing ? <BedsManager onClose={() => setManaging(false)} /> : null}
      {admitting ? (
        <AdmitModal
          bedId={admitting.bedId}
          onClose={() => setAdmitting(null)}
          onCreated={(id) => {
            setAdmitting(null);
            navigate(`/hospitalizacion/${id}`);
          }}
        />
      ) : null}
    </>
  );
}
