import { TRPCError } from "@trpc/server";
import { and, desc, eq, notInArray } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import {
  CERTIFICATE_KIND_LABELS,
  CLINICAL_DOCUMENT_KINDS,
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  can,
  certificateInput,
  documentMetaInput,
  sniffDocumentType,
  voidDocumentInput,
  type Role,
} from "@nuhealth/shared";
import { createHash } from "node:crypto";
import type { Db } from "../db/client";
import { certificates, patientDocuments, patients, portalApprovals, users } from "../db/schema";
import { audit } from "../lib/audit";
import type { SessionUser } from "../lib/sessions";
import { requireLicense, router, withPermission } from "../trpc";

const view = withPermission("documents.view");
const add = withPermission("documents.add").use(requireLicense);
const records = withPermission("records.view");
const issue = withPermission("records.edit").use(requireLicense);

const voiders = alias(users, "voiders");

/** Lo clínico (estudios, informes) solo lo ve quien tiene acceso a la historia. */
const seesClinical = (role: Role) => can(role, "records.view");

export class DocumentError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** Guarda un archivo en la ficha. Lo usa la ruta de subida, que recibe el archivo tal cual. */
export async function storeDocument(db: Db, user: SessionUser, rawMeta: unknown, bytes: Buffer): Promise<{ id: string }> {
  if (!can(user.role, "documents.add")) throw new DocumentError("Tu rol no tiene permiso para adjuntar documentos.", 403);
  const meta = documentMetaInput.safeParse(rawMeta);
  if (!meta.success) throw new DocumentError(meta.error.issues[0]?.message ?? "Revisa los datos del documento.");
  if (bytes.length === 0) throw new DocumentError("El archivo está vacío.");
  if (bytes.length > MAX_DOCUMENT_BYTES) throw new DocumentError(`El archivo pesa más de ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB. Redúcelo o divídelo.`, 413);
  const mimeType = sniffDocumentType(bytes);
  if (!mimeType || !DOCUMENT_TYPES[mimeType]) throw new DocumentError("Solo se aceptan archivos PDF e imágenes JPG, PNG o WebP.", 415);

  return db.transaction(async (tx) => {
    const [patient] = await tx
      .select({ recordNumber: patients.recordNumber })
      .from(patients)
      .where(and(eq(patients.id, meta.data.patientId), eq(patients.active, true)))
      .limit(1);
    if (!patient) throw new DocumentError("El paciente no existe.", 404);
    const [created] = await tx
      .insert(patientDocuments)
      .values({
        patientId: meta.data.patientId,
        kind: meta.data.kind,
        title: meta.data.title,
        notes: meta.data.notes,
        fileName: meta.data.fileName,
        mimeType,
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        content: bytes.toString("base64"),
        createdBy: user.id,
      })
      .returning({ id: patientDocuments.id });
    await audit(tx, {
      user,
      action: "document.uploaded",
      entity: "document",
      entityId: created!.id,
      detail: { recordNumber: patient.recordNumber, kind: meta.data.kind, title: meta.data.title, bytes: bytes.length },
    });
    return { id: created!.id };
  });
}

/** Entrega el archivo de un adjunto. Cada apertura queda en la auditoría. */
export async function loadDocument(db: Db, user: SessionUser, id: string): Promise<{ bytes: Buffer; mimeType: string; fileName: string }> {
  if (!can(user.role, "documents.view")) throw new DocumentError("Tu rol no tiene permiso para ver documentos.", 403);
  if (!z.uuid().safeParse(id).success) throw new DocumentError("El documento no existe.", 404);
  return db.transaction(async (tx) => {
    const [doc] = await tx
      .select({ doc: patientDocuments, recordNumber: patients.recordNumber })
      .from(patientDocuments)
      .innerJoin(patients, eq(patients.id, patientDocuments.patientId))
      .where(eq(patientDocuments.id, id))
      .limit(1);
    if (!doc) throw new DocumentError("El documento no existe.", 404);
    if (CLINICAL_DOCUMENT_KINDS.includes(doc.doc.kind) && !seesClinical(user.role)) {
      throw new DocumentError("Tu rol no tiene acceso a los documentos clínicos.", 403);
    }
    await audit(tx, { user, action: "document.viewed", entity: "document", entityId: id, detail: { recordNumber: doc.recordNumber, title: doc.doc.title } });
    const extension = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[doc.doc.mimeType] ?? "bin";
    return { bytes: Buffer.from(doc.doc.content, "base64"), mimeType: doc.doc.mimeType, fileName: `${doc.doc.title.replace(/[^\p{L}\p{N} ._-]/gu, "").trim() || "documento"}.${extension}` };
  });
}

export const documentsRouter = router({
  /** Adjuntos de un paciente (sin el contenido). */
  list: view.input(z.object({ patientId: z.uuid() })).query(({ ctx, input }) =>
    ctx.db
      .select({
        id: patientDocuments.id,
        kind: patientDocuments.kind,
        title: patientDocuments.title,
        notes: patientDocuments.notes,
        mimeType: patientDocuments.mimeType,
        sizeBytes: patientDocuments.sizeBytes,
        createdAt: patientDocuments.createdAt,
        createdByName: users.fullName,
        voidedAt: patientDocuments.voidedAt,
        voidReason: patientDocuments.voidReason,
      })
      .from(patientDocuments)
      .leftJoin(users, eq(users.id, patientDocuments.createdBy))
      .where(
        and(
          eq(patientDocuments.patientId, input.patientId),
          seesClinical(ctx.user.role) ? undefined : notInArray(patientDocuments.kind, [...CLINICAL_DOCUMENT_KINDS]),
        ),
      )
      .orderBy(desc(patientDocuments.createdAt)),
  ),

  /** Anula un adjunto equivocado. El archivo se conserva, marcado como anulado. */
  void: add.input(voidDocumentInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [doc] = await tx
        .select({ id: patientDocuments.id, kind: patientDocuments.kind, title: patientDocuments.title, voidedAt: patientDocuments.voidedAt, patientId: patientDocuments.patientId })
        .from(patientDocuments)
        .where(eq(patientDocuments.id, input.id))
        .limit(1);
      if (!doc) throw new TRPCError({ code: "NOT_FOUND", message: "El documento no existe." });
      if (CLINICAL_DOCUMENT_KINDS.includes(doc.kind) && !seesClinical(ctx.user.role)) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Tu rol no tiene acceso a los documentos clínicos." });
      }
      if (doc.voidedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "El documento ya estaba anulado." });
      await tx.update(patientDocuments).set({ voidedBy: ctx.user.id, voidedAt: new Date(), voidReason: input.reason }).where(eq(patientDocuments.id, input.id));
      await audit(tx, { user: ctx.user, action: "document.voided", entity: "document", entityId: input.id, detail: { title: doc.title, reason: input.reason } });
      return { ok: true };
    }),
  ),
});

export const certificatesRouter = router({
  /** Documentos emitidos a un paciente. */
  list: records.input(z.object({ patientId: z.uuid() })).query(({ ctx, input }) =>
    ctx.db
      .select({
        id: certificates.id,
        number: certificates.number,
        kind: certificates.kind,
        title: certificates.title,
        createdAt: certificates.createdAt,
        doctorName: users.fullName,
        voidedAt: certificates.voidedAt,
      })
      .from(certificates)
      .innerJoin(users, eq(users.id, certificates.doctorId))
      .where(eq(certificates.patientId, input.patientId))
      .orderBy(desc(certificates.createdAt)),
  ),

  /** Un documento emitido, con lo necesario para imprimirlo. */
  get: records.input(z.object({ id: z.uuid() })).query(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          certificate: certificates,
          patient: {
            id: patients.id,
            firstName: patients.firstName,
            lastName: patients.lastName,
            recordNumber: patients.recordNumber,
            docType: patients.docType,
            docNumber: patients.docNumber,
            birthDate: patients.birthDate,
            guardianName: patients.guardianName,
          },
          doctor: { fullName: users.fullName, specialty: users.specialty, professionalId: users.professionalId },
          voidedByName: voiders.fullName,
        })
        .from(certificates)
        .innerJoin(patients, eq(patients.id, certificates.patientId))
        .innerJoin(users, eq(users.id, certificates.doctorId))
        .leftJoin(voiders, eq(voiders.id, certificates.voidedBy))
        .where(eq(certificates.id, input.id))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "El documento no existe." });
      await audit(tx, {
        user: ctx.user,
        action: "certificate.viewed",
        entity: "certificate",
        entityId: input.id,
        detail: { number: row.certificate.number, recordNumber: row.patient.recordNumber },
      });
      // Si el paciente lo firmó desde la app, el documento lleva su firma.
      const [signed] = await tx
        .select({ signerName: portalApprovals.signerName, signature: portalApprovals.signature, signedAt: portalApprovals.respondedAt, hash: portalApprovals.hash })
        .from(portalApprovals)
        .where(and(eq(portalApprovals.certificateId, input.id), eq(portalApprovals.status, "aprobado")))
        .limit(1);
      return { ...row.certificate, patient: row.patient, doctor: row.doctor, voidedByName: row.voidedByName, appSignature: signed?.signedAt ? { signerName: signed.signerName ?? "", image: signed.signature, signedAt: signed.signedAt, hash: signed.hash } : null };
    }),
  ),

  /** Emite un documento con el nombre de quien lo firma. Una vez emitido no se modifica. */
  issue: issue.input(certificateInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [patient] = await tx
        .select({ recordNumber: patients.recordNumber })
        .from(patients)
        .where(and(eq(patients.id, input.patientId), eq(patients.active, true)))
        .limit(1);
      if (!patient) throw new TRPCError({ code: "BAD_REQUEST", message: "El paciente no existe." });
      if (/\[[^\]\n]{2,60}\]/.test(input.body)) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Falta completar lo que está entre corchetes antes de emitir el documento." });
      }
      const rest = input.kind === "reposo" ? { restFrom: input.restFrom, restDays: input.restDays } : { restFrom: null, restDays: null };
      const [created] = await tx
        .insert(certificates)
        .values({ patientId: input.patientId, doctorId: ctx.user.id, kind: input.kind, title: input.title, body: input.body, ...rest })
        .returning({ id: certificates.id, number: certificates.number });
      if (!created) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "No se pudo emitir el documento." });
      await audit(tx, {
        user: ctx.user,
        action: "certificate.issued",
        entity: "certificate",
        entityId: created.id,
        detail: { number: created.number, recordNumber: patient.recordNumber, kind: CERTIFICATE_KIND_LABELS[input.kind], ...(rest.restDays ? { restDays: rest.restDays } : {}) },
      });
      return created;
    }),
  ),

  /** Anula un documento emitido. Lo anula quien lo emitió o administración. */
  void: issue.input(voidDocumentInput).mutation(({ ctx, input }) =>
    ctx.db.transaction(async (tx) => {
      const [row] = await tx.select().from(certificates).where(eq(certificates.id, input.id)).limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "El documento no existe." });
      if (row.voidedAt) throw new TRPCError({ code: "BAD_REQUEST", message: "El documento ya estaba anulado." });
      if (row.doctorId !== ctx.user.id && !can(ctx.user.role, "clinic.manage")) {
        throw new TRPCError({ code: "FORBIDDEN", message: "Solo quien emitió el documento o administración puede anularlo." });
      }
      await tx.update(certificates).set({ voidedBy: ctx.user.id, voidedAt: new Date(), voidReason: input.reason }).where(eq(certificates.id, input.id));
      await audit(tx, { user: ctx.user, action: "certificate.voided", entity: "certificate", entityId: input.id, detail: { number: row.number, reason: input.reason } });
      return { ok: true };
    }),
  ),
});
