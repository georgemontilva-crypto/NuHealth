import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let doctorToken = "";
let labToken = "";
let receptionToken = "";
let cashierToken = "";
let patientId = "";
let glucoseId = "";
let orderId = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD });
  await admin.users.create({ fullName: "Lic. Beatriz Bioanalista", username: "bea", role: "laboratorio", password: PASSWORD, professionalId: "Colegio de Bioanalistas 4521" });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  doctorToken = await login("laura");
  labToken = await login("bea");
  receptionToken = await login("rosa");
  cashierToken = await login("carla");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("catálogo", () => {
  it("el laboratorio mantiene el catálogo; el médico solo lo consulta", async () => {
    const lab = await env.callerFor(labToken);
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.lab.saveTest({ name: "Glicemia" })).rejects.toThrow(/no tiene permiso/);
    glucoseId = (await lab.lab.saveTest({ name: "Glicemia", unit: "mg/dL", reference: "70 – 100" })).id!;
    await lab.lab.saveTest({ name: "Hemoglobina", unit: "g/dL", reference: "12 – 16" });
    expect((await doctor.lab.tests()).map((t) => t.name)).toEqual(["Glicemia", "Hemoglobina"]);
  });

  it("caja no entra al laboratorio", async () => {
    const cashier = await env.callerFor(cashierToken);
    await expect(cashier.lab.tests()).rejects.toThrow(/no tiene permiso/);
  });
});

describe("órdenes", () => {
  it("el médico solicita exámenes del catálogo y escritos a mano", async () => {
    const doctor = await env.callerFor(doctorToken);
    const created = await doctor.lab.request({ patientId, items: [{ testId: glucoseId, name: "Glicemia" }, { name: "Uroanálisis" }], notes: "Control de diabetes" });
    orderId = created.id;
    expect(created.number).toBe(1);
    const o = await doctor.lab.get({ id: orderId });
    expect(o).toMatchObject({ status: "solicitada", notes: "Control de diabetes", requestedByName: "Dra. Laura Méndez", resultsHidden: false });
    expect(o.items.map((i) => [i.name, i.unit, i.reference, i.result])).toEqual([
      ["Glicemia", "mg/dL", "70 – 100", ""],
      ["Uroanálisis", "", "", ""],
    ]);
  });

  it("cambiar el catálogo después no altera la orden ya hecha", async () => {
    const lab = await env.callerFor(labToken);
    await lab.lab.saveTest({ id: glucoseId, name: "Glicemia en ayunas", unit: "mg/dL", reference: "70 – 99" });
    const o = await lab.lab.get({ id: orderId });
    expect(o.items[0]).toMatchObject({ name: "Glicemia", reference: "70 – 100" });
  });

  it("el laboratorio ve lo pendiente; el médico no carga resultados", async () => {
    const lab = await env.callerFor(labToken);
    const doctor = await env.callerFor(doctorToken);
    expect(await lab.lab.pending()).toBe(1);
    const [first] = await lab.lab.orders({ status: "solicitada" });
    expect(first).toMatchObject({ number: 1, patientLastName: "González", tests: ["Glicemia", "Uroanálisis"] });
    await expect(doctor.lab.saveResults({ id: orderId, results: [], labNotes: "" })).rejects.toThrow(/no tiene permiso/);
  });

  it("los resultados se guardan por partes y no se valida con exámenes sin resultado", async () => {
    const lab = await env.callerFor(labToken);
    const o = await lab.lab.get({ id: orderId });
    const [glucose, urine] = o.items;
    await lab.lab.saveResults({ id: orderId, results: [{ itemId: glucose!.id, result: "126", flag: "alto" }], labNotes: "" });
    await expect(lab.lab.validate({ id: orderId, results: [], labNotes: "" })).rejects.toThrow(/Faltan 1 resultado/);
    await expect(lab.lab.saveResults({ id: orderId, results: [{ itemId: "0f8fad5b-d9cb-469f-a165-70867728950e", result: "x", flag: null }], labNotes: "" })).rejects.toThrow(
      /no pertenece a esta orden/,
    );
    await lab.lab.validate({ id: orderId, results: [{ itemId: urine!.id, result: "Sin alteraciones", flag: "normal" }], labNotes: "Muestra tomada en ayunas." });
    const done = await lab.lab.get({ id: orderId });
    expect(done).toMatchObject({ status: "lista", labNotes: "Muestra tomada en ayunas." });
    expect(done.resulter).toMatchObject({ fullName: "Lic. Beatriz Bioanalista", professionalId: "Colegio de Bioanalistas 4521" });
    expect(done.items.map((i) => [i.result, i.flag])).toEqual([
      ["126", "alto"],
      ["Sin alteraciones", "normal"],
    ]);
    expect(await lab.lab.pending()).toBe(0);
  });

  it("una orden validada queda fija, también en la base de datos", async () => {
    const lab = await env.callerFor(labToken);
    await expect(lab.lab.saveResults({ id: orderId, results: [], labNotes: "otra" })).rejects.toThrow(/ya está validada/);
    await expect(lab.lab.void({ id: orderId, reason: "Me equivoqué" })).rejects.toThrow(/no se puede anular/);
    await expect(env.database.db.execute(sql`update lab_order_items set result = '90' where order_id = ${orderId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`update lab_orders set lab_notes = 'x' where id = ${orderId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from lab_order_items where order_id = ${orderId}`)).rejects.toThrow();
  });

  it("recepción registra órdenes y ve su estado, pero no los resultados", async () => {
    const reception = await env.callerFor(receptionToken);
    const o = await reception.lab.get({ id: orderId });
    expect(o).toMatchObject({ status: "lista", resultsHidden: true, labNotes: "" });
    expect(o.items.every((i) => i.result === "" && i.flag === null)).toBe(true);
    const created = await reception.lab.request({ patientId, items: [{ name: "Hematología completa" }] });
    expect(created.number).toBe(2);
    await reception.lab.void({ id: created.id, reason: "El paciente no se la hará" });
    expect((await reception.lab.get({ id: created.id })).status).toBe("anulada");
    await expect(reception.lab.void({ id: created.id, reason: "Otra vez más" })).rejects.toThrow(/ya estaba anulada/);
  });

  it("una orden se puede ligar a la consulta del paciente, no a la de otro", async () => {
    const admin = await env.callerFor(adminToken);
    const doctor = await env.callerFor(doctorToken);
    await admin.users.update({ id: (await admin.users.list()).find((u) => u.username === "laura")!.id, attends: true });
    const consultation = await doctor.consultations.create({ patientId });
    const other = await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "99887766", firstName: "Pedro" });
    await expect(doctor.lab.request({ patientId: other.id, consultationId: consultation.id, items: [{ name: "Glicemia" }] })).rejects.toThrow(/no corresponde/);
    await doctor.lab.request({ patientId, consultationId: consultation.id, items: [{ name: "Perfil lipídico" }] });
    expect((await doctor.lab.orders({ consultationId: consultation.id })).map((o) => o.tests)).toEqual([["Perfil lipídico"]]);
    expect(await doctor.lab.orders({ patientId })).toHaveLength(3);
  });

  it("ver resultados ajenos queda en la auditoría; el respaldo conserva todo", async () => {
    const doctor = await env.callerFor(doctorToken);
    await doctor.lab.get({ id: orderId });
    const admin = await env.callerFor(adminToken);
    const log = (await admin.audit.list({ page: 1, pageSize: 100 })).items;
    for (const action of ["lab.test_saved", "lab.requested", "lab.validated", "lab.voided", "lab.viewed"]) expect(log.map((e) => e.action)).toContain(action);
    expect(log.some((e) => e.action === "lab.viewed" && e.username === "laura")).toBe(true);
    // Recepción no ve resultados, así que su consulta no cuenta como acceso a ellos.
    expect(log.some((e) => e.action === "lab.viewed" && e.username === "rosa")).toBe(false);
    expect((await verifyChain(env.database.db)).ok).toBe(true);

    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const lab = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "bea", password: PASSWORD })).token);
      const o = await lab.lab.get({ id: orderId });
      expect(o.items.map((i) => i.result)).toEqual(["126", "Sin alteraciones"]);
      await expect(fresh.database.db.execute(sql`update lab_order_items set result = '1' where order_id = ${orderId}`)).rejects.toThrow();
      expect((await lab.lab.request({ patientId, items: [{ name: "TSH" }] })).number).toBe(4);
    } finally {
      await fresh.close();
    }
  });
});
