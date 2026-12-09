import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, Search, UsersRound, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import PatientForm, { EMPTY_PATIENT } from "../components/PatientForm";
import { AppCodeModal } from "../components/PatientApp";
import { Avatar, Badge, Button, Card, EmptyState, IconButton, Modal, PageHeader, Spinner } from "../components/ui";
import { errorMessage, queryClient, useTRPC } from "../lib/api";
import { age, formatDoc, personInitials, recordNo } from "../lib/format";
import { useCan } from "../lib/session";

const PAGE_SIZE = 20;

export default function Patients() {
  const trpc = useTRPC();
  const can = useCan();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();

  const q = params.get("q") ?? "";
  const creating = params.get("nuevo") === "1" && can("patients.edit");
  const [text, setText] = useState(q);
  const [page, setPage] = useState(1);

  // Mantiene el campo sincronizado cuando la búsqueda llega desde la barra superior.
  useEffect(() => setText(q), [q]);

  // Espera a que la persona deje de escribir antes de buscar.
  useEffect(() => {
    const id = setTimeout(() => {
      if (text.trim() === q) return;
      setPage(1);
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (text.trim()) next.set("q", text.trim());
          else next.delete("q");
          return next;
        },
        { replace: true },
      );
    }, 250);
    return () => clearTimeout(id);
  }, [text, q, setParams]);

  const list = useQuery(trpc.patients.list.queryOptions({ q, page, pageSize: PAGE_SIZE }, { placeholderData: keepPreviousData }));

  const closeForm = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("nuevo");
        return next;
      },
      { replace: true },
    );

  const [appCode, setAppCode] = useState<null | { patientId: string; code: string; expiresAt: Date; byEmail: boolean }>(null);
  const create = useMutation(
    trpc.patients.create.mutationOptions({
      onSuccess: async (created) => {
        await queryClient.invalidateQueries();
        // Con la app activada, el paciente sale del registro con su código: se entrega antes de seguir.
        if (created.app) setAppCode({ patientId: created.id, code: created.app.code, expiresAt: new Date(created.app.expiresAt), byEmail: created.app.byEmail });
        else navigate(`/pacientes/${created.id}`, { replace: true });
      },
    }),
  );

  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <>
      <PageHeader
        title="Pacientes"
        subtitle={list.data ? (q ? `${total} ${total === 1 ? "resultado" : "resultados"} para “${q}”` : `${total} ${total === 1 ? "paciente registrado" : "pacientes registrados"}`) : " "}
        actions={
          can("patients.edit") ? (
            <Button onClick={() => setParams({ ...Object.fromEntries(params), nuevo: "1" })} icon={<Plus className="size-[18px]" />}>
              Nuevo paciente
            </Button>
          ) : null
        }
      />

      <Card className="!p-3 sm:!p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Nombre, cédula o número de historia"
            aria-label="Buscar en pacientes"
            className="h-12 w-full rounded-full bg-field pl-11 pr-12 text-[15px] outline-none ring-1 ring-transparent transition placeholder:text-ink-3 focus:bg-surface focus:ring-ink"
          />
          {text ? (
            <IconButton label="Limpiar búsqueda" onClick={() => setText("")} className="absolute right-1.5 top-1/2 size-9 -translate-y-1/2 bg-transparent">
              <X className="size-4" />
            </IconButton>
          ) : null}
        </div>

        {list.isPending ? (
          <div className="grid place-items-center py-20">
            <Spinner className="size-7" />
          </div>
        ) : list.isError ? (
          <EmptyState icon={<UsersRound className="size-6" />} title="No se pudo cargar la lista" text={errorMessage(list.error)} />
        ) : list.data.items.length === 0 ? (
          <EmptyState
            icon={<UsersRound className="size-6" />}
            title={q ? "Sin resultados" : "Todavía no hay pacientes"}
            text={q ? "Prueba con otro nombre, la cédula sin puntos o el número de historia." : "Registra el primer paciente para empezar."}
            action={
              !q && can("patients.edit") ? (
                <Button onClick={() => setParams({ nuevo: "1" })} icon={<Plus className="size-[18px]" />}>
                  Nuevo paciente
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="mt-2" style={{ opacity: list.isPlaceholderData ? 0.6 : 1 }}>
            {list.data.items.map((p) => (
              <li key={p.id} className="border-b border-line last:border-0">
                <Link to={`/pacientes/${p.id}`} className="flex items-center gap-3 rounded-2xl px-2 py-3 transition hover:bg-field sm:gap-4 sm:px-3">
                  <Avatar text={personInitials(p)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium sm:text-base">
                      {p.lastName}, {p.firstName}
                    </span>
                    <span className="block truncate text-[13px] text-ink-3">
                      {formatDoc(p.docType, p.docNumber)}
                      {age(p.birthDate) ? ` · ${age(p.birthDate)}` : ""}
                      <span className="sm:hidden"> · N.º {recordNo(p.recordNumber)}</span>
                    </span>
                  </span>
                  {p.phone ? <span className="hidden shrink-0 text-sm text-ink-2 md:block">{p.phone}</span> : null}
                  <Badge className="hidden sm:inline-flex">N.º {recordNo(p.recordNumber)}</Badge>
                  <ChevronRight className="size-[18px] shrink-0 text-ink-3" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}

        {pages > 1 ? (
          <div className="flex items-center justify-between gap-3 px-2 pb-1 pt-4">
            <p className="text-[13px] text-ink-3">
              Página {page} de {pages}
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

      {creating ? (
        <Modal title="Nuevo paciente" subtitle="El número de historia se asigna automáticamente." onClose={closeForm}>
          <PatientForm
            initial={EMPTY_PATIENT}
            submitLabel="Registrar paciente"
            saving={create.isPending}
            serverError={create.isError ? errorMessage(create.error) : null}
            onSubmit={(data) => create.mutate(data)}
            onCancel={closeForm}
          />
        </Modal>
      ) : null}
      {appCode ? <AppCodeModal code={appCode.code} expiresAt={appCode.expiresAt} byEmail={appCode.byEmail} onClose={() => navigate(`/pacientes/${appCode.patientId}`, { replace: true })} /> : null}
    </>
  );
}
