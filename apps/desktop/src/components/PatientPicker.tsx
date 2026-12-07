import { useQuery } from "@tanstack/react-query";
import { Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Outputs } from "../lib/api";
import { useTRPC } from "../lib/api";
import { formatDoc, personInitials, recordNo } from "../lib/format";
import { Avatar, CONTROL, IconButton, Spinner, autoFocusOnDesktop, cn } from "./ui";

export type PickedPatient = Pick<
  Outputs["patients"]["list"]["items"][number],
  "id" | "firstName" | "lastName" | "docType" | "docNumber" | "recordNumber"
>;

/** Buscador de paciente para formularios: se escribe el nombre o la cédula y se elige de la lista. */
export default function PatientPicker({ value, onChange }: { value: PickedPatient | null; onChange: (patient: PickedPatient | null) => void }) {
  const trpc = useTRPC();
  const [text, setText] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), 220);
    return () => clearTimeout(id);
  }, [text]);

  const results = useQuery(trpc.patients.list.queryOptions({ q, pageSize: 5 }, { enabled: value === null }));

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-2xl bg-field py-2 pl-3 pr-2">
        <Avatar text={personInitials(value)} size="sm" solid />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-medium">
            {value.firstName} {value.lastName}
          </p>
          <p className="truncate text-xs text-ink-3">
            {formatDoc(value.docType, value.docNumber)} · N.º {recordNo(value.recordNumber)}
          </p>
        </div>
        <IconButton label="Cambiar de paciente" surface onClick={() => onChange(null)} className="size-9">
          <X className="size-4" />
        </IconButton>
      </div>
    );
  }

  return (
    <div>
      <div className="relative">
        <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Nombre, cédula o número de historia"
          aria-label="Buscar paciente"
          autoFocus={autoFocusOnDesktop}
          autoComplete="off"
          className={cn(CONTROL, "h-12 pl-11")}
        />
      </div>
      <div className="mt-2 overflow-hidden rounded-2xl ring-1 ring-line">
        {results.isPending ? (
          <div className="grid place-items-center py-6">
            <Spinner />
          </div>
        ) : !results.data || results.data.items.length === 0 ? (
          <p className="px-4 py-5 text-sm text-ink-2">
            {q ? "Ningún paciente coincide. Regístralo primero en Pacientes." : "Todavía no hay pacientes registrados."}
          </p>
        ) : (
          <ul>
            {results.data.items.map((p) => (
              <li key={p.id} className="border-b border-line last:border-0">
                <button type="button" onClick={() => onChange(p)} className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-field">
                  <Avatar text={personInitials(p)} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">
                      {p.lastName}, {p.firstName}
                    </span>
                    <span className="block truncate text-xs text-ink-3">{formatDoc(p.docType, p.docNumber)}</span>
                  </span>
                  <span className="tabular shrink-0 text-xs text-ink-3">N.º {recordNo(p.recordNumber)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
