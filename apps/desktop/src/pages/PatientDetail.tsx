import HistoryCard from "../components/HistoryCard";
import { PatientLab } from "../components/LabOrder";
import PatientAdmissions from "../components/PatientAdmissions";
import { PatientAppAccess } from "../components/PatientApp";
import { PatientPlan } from "../components/Plans";
import PatientCharges from "../components/PatientCharges";
import { PatientAttachments, PatientCertificates } from "../components/PatientDocuments";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, Mail, MapPin, Pencil, Phone, TriangleAlert, UserRound } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useParams } from "react-router";
import { SEX_LABELS } from "@nuhealth/shared";
import PatientForm, { type PatientDraft } from "../components/PatientForm";
import { Avatar, Badge, Button, Card, CardTitle, EmptyState, Modal, Spinner } from "../components/ui";
import { errorMessage, queryClient, useTRPC, type Outputs } from "../lib/api";
import { age, formatDay, formatDoc, fullName, personInitials, recordNo } from "../lib/format";
import { useCan } from "../lib/session";

type Patient = Outputs["patients"]["get"];

function toDraft(p: Patient): PatientDraft {
  return {
    docType: p.docType,
    docNumber: p.docNumber ?? "",
    firstName: p.firstName,
    lastName: p.lastName,
    birthDate: p.birthDate ?? "",
    sex: p.sex ?? "",
    phone: p.phone ?? "",
    email: p.email ?? "",
    address: p.address ?? "",
    allergies: p.allergies ?? "",
    background: p.background ?? "",
    guardianName: p.guardianName ?? "",
    guardianDoc: p.guardianDoc ?? "",
  };
}

function Row({ icon, label, value }: { icon: ReactNode; label: string; value: string | null }) {
  return (
    <div className="flex items-start gap-3">
      <span className="grid size-10 shrink-0 place-items-center rounded-full bg-field text-ink-2">{icon}</span>
      <div className="min-w-0 pt-0.5">
        <p className="text-xs text-ink-3">{label}</p>
        <p className={value ? "break-words text-[15px] font-medium" : "text-[15px] text-ink-3"}>{value ?? "Sin registrar"}</p>
      </div>
    </div>
  );
}

export default function PatientDetail() {
  const { id = "" } = useParams();
  const trpc = useTRPC();
  const can = useCan();
  const [editing, setEditing] = useState(false);

  // Cada apertura de la ficha queda en la auditoría, por eso no se vuelve a pedir al cambiar de ventana.
  const patient = useQuery(trpc.patients.get.queryOptions({ id }, { staleTime: 60_000, refetchOnWindowFocus: false }));

  const update = useMutation(
    trpc.patients.update.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries();
        setEditing(false);
      },
    }),
  );

  if (patient.isPending) {
    return (
      <div className="grid place-items-center py-24">
        <Spinner className="size-7" />
      </div>
    );
  }
  if (patient.isError) {
    return (
      <Card>
        <EmptyState
          icon={<UserRound className="size-6" />}
          title="No se pudo abrir la ficha"
          text={errorMessage(patient.error)}
          action={
            <Link to="/pacientes">
              <Button variant="secondary">Volver a pacientes</Button>
            </Link>
          }
        />
      </Card>
    );
  }

  const p = patient.data;
  const years = age(p.birthDate);

  return (
    <>
      <Link to="/pacientes" className="mb-5 inline-flex items-center gap-1 rounded-full py-1 pr-3 text-sm font-medium text-ink-2 transition hover:text-ink">
        <ChevronLeft className="size-[18px]" />
        Pacientes
      </Link>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Encabezado de la ficha */}
        <Card className="lg:col-span-12">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
            <Avatar text={personInitials(p)} size="xl" solid />
            <div className="min-w-0 flex-1">
              <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.035em] sm:text-[34px]">{fullName(p)}</h1>
              <div className="mt-3 flex flex-wrap gap-2">
                <Badge solid>Historia N.º {recordNo(p.recordNumber)}</Badge>
                <Badge>{formatDoc(p.docType, p.docNumber)}</Badge>
                {years ? <Badge>{years}</Badge> : null}
                {p.sex ? <Badge>{SEX_LABELS[p.sex]}</Badge> : null}
              </div>
            </div>
            {can("patients.edit") ? (
              <Button variant="secondary" onClick={() => setEditing(true)} icon={<Pencil className="size-4" />}>
                Editar ficha
              </Button>
            ) : null}
          </div>
        </Card>

        <Card className="lg:col-span-5">
          <CardTitle>Contacto</CardTitle>
          <div className="space-y-4">
            <Row icon={<Phone className="size-[18px]" />} label="Teléfono" value={p.phone} />
            <Row icon={<Mail className="size-[18px]" />} label="Correo" value={p.email} />
            <Row icon={<MapPin className="size-[18px]" />} label="Dirección" value={p.address} />
            <Row
              icon={<UserRound className="size-[18px]" />}
              label="Representante"
              value={p.guardianName ? `${p.guardianName}${p.guardianDoc ? ` · ${p.guardianDoc}` : ""}` : null}
            />
            <Row icon={<CalendarDays className="size-[18px]" />} label="Fecha de nacimiento" value={formatDay(p.birthDate)} />
          </div>
        </Card>

        <div className="grid gap-4 lg:col-span-7">
          {p.hidden.allergies ? null : (
            <Card className={p.allergies ? "border-2 border-ink" : undefined}>
              <CardTitle action={p.allergies ? <TriangleAlert className="size-5" aria-hidden /> : undefined}>Alergias</CardTitle>
              <p className={p.allergies ? "whitespace-pre-wrap text-[15px] font-medium leading-relaxed" : "text-[15px] text-ink-3"}>{p.allergies ?? "Sin alergias registradas"}</p>
            </Card>
          )}
          {p.hidden.background ? null : (
            <Card>
              <CardTitle>Antecedentes</CardTitle>
              <p className={p.background ? "whitespace-pre-wrap text-[15px] leading-relaxed" : "text-[15px] text-ink-3"}>{p.background ?? "Sin antecedentes registrados"}</p>
            </Card>
          )}
          <HistoryCard patientId={p.id} />
          <PatientAdmissions patientId={p.id} />
          <PatientLab patient={{ id: p.id, name: fullName(p) }} />
          <PatientCertificates patient={p} />
          <PatientAttachments patientId={p.id} />
          <PatientCharges patientId={p.id} />
          <PatientPlan patientId={p.id} />
          <PatientAppAccess patientId={p.id} />
        </div>
      </div>

      {editing ? (
        <Modal title="Editar ficha" subtitle={`Historia N.º ${recordNo(p.recordNumber)}`} onClose={() => setEditing(false)}>
          <PatientForm
            initial={toDraft(p)}
            submitLabel="Guardar cambios"
            saving={update.isPending}
            serverError={update.isError ? errorMessage(update.error) : null}
            onSubmit={(data) => update.mutate({ id: p.id, data })}
            onCancel={() => setEditing(false)}
          />
        </Modal>
      ) : null}
    </>
  );
}
