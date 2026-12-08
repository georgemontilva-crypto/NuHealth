import { sql } from "drizzle-orm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_DOCUMENT_BYTES, certificateTemplate, restUntil, sniffDocumentType } from "@nuhealth/shared";
import { createApp } from "../src/app";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let server: http.Server;
let base = "";
let adminToken = "";
let doctorToken = "";
let receptionToken = "";
let cashierToken = "";
let patientId = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n%consentimiento firmado\n"), Buffer.alloc(2000, 0x20), Buffer.from("\n%%EOF\n")]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);

function upload(token: string, meta: Record<string, string>, body: Buffer) {
  const query = new URLSearchParams({ patientId, ...meta }).toString();
  return fetch(`${base}/api/documents?${query}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body });
}
const download = (token: string, id: string) => fetch(`${base}/api/documents/${id}`, { headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD, specialty: "Medicina interna", professionalId: "MPPS 12345" });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  doctorToken = await login("laura");
  receptionToken = await login("rosa");
  cashierToken = await login("carla");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
  server = http.createServer(createApp(env.database, env.config, env.serverId)).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 120_000);

afterAll(async () => {
  server.close();
  await env.close();
});

describe("documentos adjuntos", () => {
  let consentId = "";
  let studyId = "";

  it("reconoce el tipo por el contenido", () => {
    expect(sniffDocumentType(PDF)).toBe("application/pdf");
    expect(sniffDocumentType(PNG)).toBe("image/png");
    expect(sniffDocumentType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffDocumentType(Buffer.from("<html><script>alert(1)</script>"))).toBeNull();
    expect(sniffDocumentType(Buffer.from("MZ programa.exe"))).toBeNull();
  });

  it("recepción adjunta un consentimiento firmado y el médico un estudio", async () => {
    const consent = await upload(receptionToken, { kind: "consentimiento", title: "Consentimiento de endoscopia", fileName: "escaneo 1.pdf" }, PDF);
    expect(consent.status).toBe(200);
    consentId = ((await consent.json()) as { id: string }).id;
    const study = await upload(doctorToken, { kind: "estudio", title: "Rx de tórax", notes: "Traída por el paciente" }, PNG);
    expect(study.status).toBe(200);
    studyId = ((await study.json()) as { id: string }).id;
  });

  it("rechaza lo que no es PDF o imagen, lo vacío, lo muy pesado, a quien no tiene permiso y a quien no tiene sesión", async () => {
    const meta = { kind: "otro", title: "Archivo" };
    expect((await upload(receptionToken, meta, Buffer.from("<html><script>alert(1)</script></html>"))).status).toBe(415);
    expect((await upload(receptionToken, meta, Buffer.alloc(0))).status).toBe(400);
    expect((await upload(receptionToken, meta, Buffer.concat([PDF, Buffer.alloc(MAX_DOCUMENT_BYTES)]))).status).toBe(413);
    expect((await upload(receptionToken, { kind: "otro", title: "x" }, PDF)).status).toBe(400);
    expect((await upload(receptionToken, { kind: "virus", title: "Archivo" }, PDF)).status).toBe(400);
    expect((await upload(cashierToken, meta, PDF)).status).toBe(403);
    expect((await upload("token-falso", meta, PDF)).status).toBe(401);
  });

  it("el médico ve todo; recepción ve lo administrativo pero no los estudios", async () => {
    const doctor = await env.callerFor(doctorToken);
    const reception = await env.callerFor(receptionToken);
    expect((await doctor.documents.list({ patientId })).map((d) => d.title)).toEqual(["Rx de tórax", "Consentimiento de endoscopia"]);
    expect((await reception.documents.list({ patientId })).map((d) => d.title)).toEqual(["Consentimiento de endoscopia"]);
    await expect((await env.callerFor(cashierToken)).documents.list({ patientId })).rejects.toThrow(/no tiene permiso/);
    // La lista no trae el contenido del archivo.
    expect(JSON.stringify(await doctor.documents.list({ patientId }))).not.toContain(PDF.toString("base64").slice(0, 40));

    expect((await download(receptionToken, studyId)).status).toBe(403);
    expect((await download(cashierToken, consentId)).status).toBe(403);
    expect((await download("token-falso", consentId)).status).toBe(401);
    expect((await download(doctorToken, "no-es-un-id")).status).toBe(404);
  });

  it("el archivo se descarga idéntico y sin poder ejecutar nada en el navegador", async () => {
    const res = await download(receptionToken, consentId);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
    const image = await download(doctorToken, studyId);
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("un adjunto no se cambia ni se borra: se anula con su motivo", async () => {
    await expect(env.database.db.execute(sql`update patient_documents set title = 'otro' where id = ${consentId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`update patient_documents set content = 'AAAA' where id = ${consentId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from patient_documents where id = ${consentId}`)).rejects.toThrow();

    const reception = await env.callerFor(receptionToken);
    await expect(reception.documents.void({ id: studyId, reason: "No me corresponde" })).rejects.toThrow(/documentos clínicos/);
    await expect(reception.documents.void({ id: consentId, reason: " " })).rejects.toThrow();
    await reception.documents.void({ id: consentId, reason: "Era de otro paciente" });
    await expect(reception.documents.void({ id: consentId, reason: "Otra vez" })).rejects.toThrow(/ya estaba anulado/);
    const [doc] = (await reception.documents.list({ patientId })).filter((d) => d.id === consentId);
    expect(doc?.voidReason).toBe("Era de otro paciente");
    // Anulado sigue ahí y se puede abrir: es parte del historial.
    expect((await download(receptionToken, consentId)).status).toBe(200);
  });
});

describe("documentos que emite la clínica", () => {
  let restId = "";

  it("las plantillas llenan los datos del paciente y calculan el reposo", () => {
    expect(restUntil("2026-03-30", 3)).toBe("2026-04-01");
    expect(restUntil("2026-03-30", 1)).toBe("2026-03-30");
    const ctx = { patient: "María González", document: "V-12.345.678", doctor: "Dra. Laura Méndez", today: "2026-03-30" };
    const rest = certificateTemplate("reposo", { ...ctx, restFrom: "2026-03-30", restDays: 3 });
    expect(rest.body).toContain("María González, titular del documento V-12.345.678");
    expect(rest.body).toContain("por 3 días, desde el 30 de marzo de 2026 hasta el 1 de abril de 2026");
    expect(certificateTemplate("constancia", ctx).body).toContain("30 de marzo de 2026");
    expect(certificateTemplate("consentimiento", ctx).body).toContain("Dra. Laura Méndez me explicó");
  });

  it("el médico emite un reposo; no se emite con campos sin completar ni sin los días", async () => {
    const doctor = await env.callerFor(doctorToken);
    const template = certificateTemplate("reposo", { patient: "María González", document: "V-12.345.678", doctor: "Dra. Laura Méndez", today: "2026-03-30", restFrom: "2026-03-30", restDays: 3 });
    const input = { patientId, kind: "reposo" as const, title: template.title, body: template.body, restFrom: "2026-03-30", restDays: 3 };
    await expect(doctor.certificates.issue(input)).rejects.toThrow(/entre corchetes/);
    const body = template.body.replace("[diagnóstico]", "Faringoamigdalitis aguda");
    await expect(doctor.certificates.issue({ ...input, body, restDays: null })).rejects.toThrow();
    await expect((await env.callerFor(receptionToken)).certificates.issue({ ...input, body })).rejects.toThrow(/no tiene permiso/);

    const created = await doctor.certificates.issue({ ...input, body });
    expect(created.number).toBe(1);
    restId = created.id;
    const full = await doctor.certificates.get({ id: restId });
    expect(full).toMatchObject({ kind: "reposo", restDays: 3, restFrom: "2026-03-30", doctor: { fullName: "Dra. Laura Méndez", professionalId: "MPPS 12345" } });
    expect(full.patient.firstName).toBe("María");
  });

  it("una constancia no guarda días de reposo aunque se envíen", async () => {
    const doctor = await env.callerFor(doctorToken);
    const t = certificateTemplate("constancia", { patient: "María González", document: "V-12.345.678", doctor: "Dra. Laura Méndez", today: "2026-03-30" });
    const { id } = await doctor.certificates.issue({ patientId, kind: "constancia", title: t.title, body: t.body, restFrom: "2026-03-30", restDays: 9 });
    expect(await doctor.certificates.get({ id })).toMatchObject({ restDays: null, restFrom: null });
    expect((await doctor.certificates.list({ patientId })).map((c) => [c.number, c.kind])).toEqual([
      [2, "constancia"],
      [1, "reposo"],
    ]);
  });

  it("un documento emitido no se cambia: lo anula quien lo emitió o administración", async () => {
    await expect(env.database.db.execute(sql`update certificates set body = 'otro texto' where id = ${restId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`update certificates set rest_days = 30 where id = ${restId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from certificates`)).rejects.toThrow();

    const admin = await env.callerFor(adminToken);
    await admin.users.create({ fullName: "Dr. Pedro Ruiz", username: "pedro", role: "medico", password: PASSWORD });
    const other = await env.callerFor(await login("pedro"));
    await expect(other.certificates.void({ id: restId, reason: "No es mío" })).rejects.toThrow(/quien emitió/);
    await (await env.callerFor(doctorToken)).certificates.void({ id: restId, reason: "Días equivocados" });
    const voided = await other.certificates.get({ id: restId });
    expect(voided).toMatchObject({ voidReason: "Días equivocados", voidedByName: "Dra. Laura Méndez" });
    await expect(env.database.db.execute(sql`update certificates set void_reason = 'otra' where id = ${restId}`)).rejects.toThrow();
  });
});

describe("documentos: auditoría y respaldo", () => {
  it("todo queda en la auditoría y viaja en el respaldo", async () => {
    const actions = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 200 })).items.map((i) => i.action);
    for (const action of ["document.uploaded", "document.viewed", "document.voided", "certificate.issued", "certificate.viewed", "certificate.voided"]) {
      expect(actions).toContain(action);
    }
    expect((await verifyChain(env.database.db)).ok).toBe(true);

    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    const freshServer = http.createServer(createApp(fresh.database, fresh.config, fresh.serverId)).listen(0, "127.0.0.1");
    await new Promise((resolve) => freshServer.once("listening", resolve));
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const token = (await (await fresh.callerFor()).auth.login({ username: "laura", password: PASSWORD })).token;
      const doctor = await fresh.callerFor(token);
      const docs = await doctor.documents.list({ patientId });
      expect(docs).toHaveLength(2);
      const study = docs.find((d) => d.kind === "estudio")!;
      const res = await fetch(`http://127.0.0.1:${(freshServer.address() as AddressInfo).port}/api/documents/${study.id}`, { headers: { authorization: `Bearer ${token}` } });
      expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
      expect(await doctor.certificates.list({ patientId })).toHaveLength(2);
      await expect(fresh.database.db.execute(sql`delete from patient_documents`)).rejects.toThrow();
    } finally {
      freshServer.close();
      await fresh.close();
    }
  });
});
