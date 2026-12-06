import { type FormEvent, useState } from "react";
import { DOC_TYPES, DOC_TYPE_LABELS, SEXES, SEX_LABELS, patientInput, type PatientInput } from "@nuhealth/shared";
import { Button, Field, Input, Notice, Select, Textarea } from "./ui";

export type PatientDraft = {
  [K in keyof PatientInput]: K extends "sex" ? PatientInput["sex"] | "" : PatientInput[K];
};

export const EMPTY_PATIENT: PatientDraft = {
  docType: "V",
  docNumber: "",
  firstName: "",
  lastName: "",
  birthDate: "",
  sex: "",
  phone: "",
  email: "",
  address: "",
  allergies: "",
  background: "",
  guardianName: "",
  guardianDoc: "",
};

interface Props {
  initial: PatientDraft;
  submitLabel: string;
  saving: boolean;
  serverError: string | null;
  onSubmit: (data: PatientInput) => void;
  onCancel: () => void;
}

/** Formulario de la ficha del paciente. Se usa para registrar y para editar. */
export default function PatientForm({ initial, submitLabel, saving, serverError, onSubmit, onCancel }: Props) {
  const [form, setForm] = useState<PatientDraft>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const set = (key: keyof PatientDraft) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = patientInput.safeParse({ ...form, sex: form.sex === "" ? null : form.sex });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]);
        next[key] ??= issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    onSubmit(parsed.data);
  };

  const noDocument = form.docType === "SD";

  return (
    <form onSubmit={submit} noValidate className="space-y-6">
      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">Identificación</legend>
        <Field label="Nombres" error={errors.firstName}>
          <Input value={form.firstName} onChange={set("firstName")} autoFocus autoComplete="off" />
        </Field>
        <Field label="Apellidos" error={errors.lastName}>
          <Input value={form.lastName} onChange={set("lastName")} autoComplete="off" />
        </Field>
        <Field label="Tipo de documento">
          <Select value={form.docType} onChange={set("docType")}>
            {DOC_TYPES.map((t) => (
              <option key={t} value={t}>
                {DOC_TYPE_LABELS[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Número de documento" error={errors.docNumber}>
          <Input
            value={noDocument ? "" : form.docNumber}
            onChange={set("docNumber")}
            disabled={noDocument}
            placeholder={noDocument ? "No aplica" : "12345678"}
            inputMode={form.docType === "P" ? "text" : "numeric"}
            autoComplete="off"
          />
        </Field>
        <Field label="Fecha de nacimiento" error={errors.birthDate}>
          <Input type="date" value={form.birthDate} onChange={set("birthDate")} max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <Field label="Sexo">
          <Select value={form.sex ?? ""} onChange={set("sex")}>
            <option value="">Sin indicar</option>
            {SEXES.map((s) => (
              <option key={s} value={s}>
                {SEX_LABELS[s]}
              </option>
            ))}
          </Select>
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">Contacto</legend>
        <Field label="Teléfono" error={errors.phone}>
          <Input value={form.phone} onChange={set("phone")} inputMode="tel" placeholder="0414-0000000" autoComplete="off" />
        </Field>
        <Field label="Correo" error={errors.email}>
          <Input value={form.email} onChange={set("email")} inputMode="email" autoCapitalize="none" autoComplete="off" />
        </Field>
        <Field label="Dirección" error={errors.address} className="sm:col-span-2">
          <Input value={form.address} onChange={set("address")} autoComplete="off" />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4 sm:grid-cols-2">
        <legend className="mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">Representante</legend>
        <Field label="Nombre del representante" error={errors.guardianName} hint="Para menores o personas a cargo.">
          <Input value={form.guardianName} onChange={set("guardianName")} autoComplete="off" />
        </Field>
        <Field label="Documento del representante" error={errors.guardianDoc}>
          <Input value={form.guardianDoc} onChange={set("guardianDoc")} autoComplete="off" />
        </Field>
      </fieldset>

      <fieldset className="grid gap-4">
        <legend className="mb-3 text-[13px] font-semibold uppercase tracking-[0.06em] text-ink-3">Datos clínicos básicos</legend>
        <Field label="Alergias" error={errors.allergies}>
          <Textarea value={form.allergies} onChange={set("allergies")} rows={2} placeholder="Medicamentos, alimentos u otras alergias conocidas" />
        </Field>
        <Field label="Antecedentes" error={errors.background}>
          <Textarea value={form.background} onChange={set("background")} rows={3} placeholder="Enfermedades crónicas, cirugías, tratamientos habituales" />
        </Field>
      </fieldset>

      {serverError ? <Notice>{serverError}</Notice> : null}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" loading={saving}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
