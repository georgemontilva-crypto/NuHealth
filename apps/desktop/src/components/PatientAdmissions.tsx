import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { DISCHARGE_KIND_LABELS, stayDays } from "@nuhealth/shared";
import { useTRPC } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { useCan } from "../lib/session";
import { admissionNo, daysLabel } from "./InpatientModals";
import { Badge, Card, CardTitle } from "./ui";

/** Hospitalizaciones del paciente en su ficha. Solo aparece si tiene alguna. */
export default function PatientAdmissions({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("inpatient.view");
  const list = useQuery(trpc.inpatient.list.queryOptions({ patientId }, { enabled: allowed }));
  if (!allowed || !list.data || list.data.length === 0) return null;
  const current = list.data.find((a) => a.status === "activa");

  return (
    <Card>
      <CardTitle action={current ? <Badge solid>Hospitalizado · {current.bedName}</Badge> : undefined}>Hospitalizaciones</CardTitle>
      <ul className="-mx-2">
        {list.data.map((a) => (
          <li key={a.id} className="border-b border-line last:border-0">
            <Link to={`/hospitalizacion/${a.id}`} className="flex items-center gap-3 rounded-2xl p-2.5 transition hover:bg-field">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-medium">{a.reason}</span>
                <span className="tabular block truncate text-[13px] text-ink-3">
                  N.º {admissionNo(a.number)} · {formatDateTime(a.admittedAt)} · {daysLabel(stayDays(a.admittedAt, a.dischargedAt ?? new Date()))}
                </span>
              </span>
              <Badge solid={a.status === "activa"}>{a.status === "activa" ? "En curso" : a.dischargeKind ? DISCHARGE_KIND_LABELS[a.dischargeKind] : "Egresado"}</Badge>
              <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
