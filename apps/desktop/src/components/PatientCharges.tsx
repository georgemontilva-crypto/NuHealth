import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { CHARGE_STATUS_LABELS, formatMoney } from "@nuhealth/shared";
import { errorMessage, useTRPC } from "../lib/api";
import { formatDay } from "../lib/format";
import { useCan } from "../lib/session";
import { Badge, Card, CardTitle, Notice, Spinner } from "./ui";

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Cobros del paciente en su ficha, con lo que debe. Solo para quien tiene acceso a la caja. */
export default function PatientCharges({ patientId }: { patientId: string }) {
  const trpc = useTRPC();
  const can = useCan();
  const allowed = can("billing.view");
  const list = useQuery(trpc.billing.charges.queryOptions({ patientId }, { enabled: allowed }));
  if (!allowed) return null;

  const owed = (list.data ?? []).filter((c) => c.status === "pendiente");
  const debt = owed.reduce((sum, c) => sum + (c.totalMinor - c.paidMinor), 0);

  return (
    <Card>
      <CardTitle action={debt > 0 && owed[0] ? <Badge solid>Debe {formatMoney(debt, owed[0].currency)}</Badge> : undefined}>Cobros</CardTitle>
      {list.isPending ? (
        <div className="grid place-items-center py-6">
          <Spinner />
        </div>
      ) : list.isError ? (
        <Notice>{errorMessage(list.error)}</Notice>
      ) : list.data.length === 0 ? (
        <p className="text-[15px] text-ink-3">Sin cobros registrados.</p>
      ) : (
        <ul className="-mx-2">
          {list.data.slice(0, 8).map((c) => {
            const partial = c.status === "pendiente" && c.paidMinor > 0;
            return (
              <li key={c.id} className="border-b border-line last:border-0">
                <Link to={`/caja?cobro=${c.id}`} className="flex items-center gap-3 rounded-2xl p-2.5 transition hover:bg-field">
                  <span className="min-w-0 flex-1">
                    <span className={c.status === "anulado" ? "tabular block text-[15px] font-medium text-ink-3 line-through" : "tabular block text-[15px] font-medium"}>
                      {formatMoney(c.totalMinor, c.currency)}
                    </span>
                    <span className="tabular block truncate text-[13px] text-ink-3">
                      Recibo N.º {String(c.number).padStart(6, "0")} · {formatDay(isoDay(c.createdAt))}
                      {partial ? ` · debe ${formatMoney(c.totalMinor - c.paidMinor, c.currency)}` : ""}
                    </span>
                  </span>
                  <Badge solid={c.status === "pagado"}>{partial ? "Abono parcial" : CHARGE_STATUS_LABELS[c.status]}</Badge>
                  <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {list.data && list.data.length > 8 ? <p className="mt-2 text-[13px] text-ink-3">Se muestran los 8 más recientes de {list.data.length}.</p> : null}
    </Card>
  );
}
