import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextDoseAt } from "@nuhealth/shared";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let doctorToken = "";
let nurseToken = "";
let receptionToken = "";
let admissionId = "";
let ceftriaxone = "";
let paracetamol = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  const doctorId = (await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD })).id;
  await admin.users.create({ fullName: "Elena Enfermera", username: "elena", role: "enfermeria", password: PASSWORD });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  doctorToken = await login("laura");
  nurseToken = await login("elena");
  receptionToken = await login("rosa");
  const patientId = (await admin.patients.create({ ...SAMPLE_PATIENT, allergies: "Penicilina" })).id;
  const bedId = (await admin.inpatient.saveBed({ name: "Cama 1" })).id!;
  admissionId = (await (await env.callerFor(doctorToken)).inpatient.admit({ patientId, bedId, doctorId, reason: "Neumonía" })).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("medicamentos en hospitalización", () => {
  it("calcula cuándo toca la próxima dosis", () => {
    const ordered = new Date("2026-03-01T08:00:00Z");
    expect(nextDoseAt(null, null, ordered)).toBeNull();
    expect(nextDoseAt(8, null, ordered)).toEqual(ordered);
    expect(nextDoseAt(8, new Date("2026-03-01T09:15:00Z"), ordered)).toEqual(new Date("2026-03-01T17:15:00Z"));
  });

  it("el médico indica; enfermería y recepción no", async () => {
    const doctor = await env.callerFor(doctorToken);
    const order = { admissionId, drug: "Paracetamol", dose: "1 g", route: "intravenosa" as const, everyHours: 8, instructions: "Si T > 38,5 °C" };
    await expect((await env.callerFor(nurseToken)).inpatient.orderMedication(order)).rejects.toThrow(/no tiene permiso/);
    await expect((await env.callerFor(receptionToken)).inpatient.orderMedication(order)).rejects.toThrow(/no tiene permiso/);
    await expect(doctor.inpatient.orderMedication({ ...order, dose: " " })).rejects.toThrow();
    paracetamol = (await doctor.inpatient.orderMedication(order)).id;
  });

  it("indicar algo que choca con una alergia exige confirmarlo y queda en la auditoría", async () => {
    const doctor = await env.callerFor(doctorToken);
    const order = { admissionId, drug: "Ceftriaxona", dose: "1 g", route: "intravenosa" as const, everyHours: 12 };
    await expect(doctor.inpatient.orderMedication(order)).rejects.toThrow(/Alerta de alergia.*reacción cruzada/);
    ceftriaxone = (await doctor.inpatient.orderMedication({ ...order, acknowledgeAllergies: true })).id;
    const log = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 50 })).items;
    expect(log.find((e) => e.action === "inpatient.allergy_override")?.detail).toMatchObject({ drugs: ["Ceftriaxona"], allergies: "Penicilina" });
  });

  it("enfermería registra la dosis con su nombre y la hora; la próxima se calcula sola", async () => {
    const nurse = await env.callerFor(nurseToken);
    let meds = await nurse.inpatient.medications({ admissionId });
    expect(meds.orders.map((o) => [o.drug, o.doses, o.lastGivenAt])).toEqual([
      ["Paracetamol", 0, null],
      ["Ceftriaxona", 0, null],
    ]);
    // Recién indicado: la primera dosis toca desde ya.
    expect(meds.orders[0]?.nextDoseAt?.getTime()).toBeLessThanOrEqual(Date.now());

    await nurse.inpatient.administer({ orderId: ceftriaxone, status: "administrada" });
    meds = await nurse.inpatient.medications({ admissionId });
    const given = meds.orders.find((o) => o.id === ceftriaxone)!;
    expect(given).toMatchObject({ doses: 1, lastGivenByName: "Elena Enfermera" });
    expect(given.nextDoseAt!.getTime() - given.lastGivenAt!.getTime()).toBe(12 * 3_600_000);
    expect(meds.log[0]).toMatchObject({ drug: "Ceftriaxona", dose: "1 g", status: "administrada", givenByName: "Elena Enfermera" });
  });

  it("la misma dosis no se registra dos veces seguidas", async () => {
    await expect((await env.callerFor(doctorToken)).inpatient.administer({ orderId: ceftriaxone, status: "administrada" })).rejects.toThrow(/Elena Enfermera ya registró esta dosis/);
  });

  it("una dosis que no se dio se registra con su motivo y no cuenta como dada", async () => {
    const nurse = await env.callerFor(nurseToken);
    await expect(nurse.inpatient.administer({ orderId: paracetamol, status: "omitida" })).rejects.toThrow();
    await nurse.inpatient.administer({ orderId: paracetamol, status: "omitida", note: "Paciente en estudio fuera del piso" });
    const order = (await nurse.inpatient.medications({ admissionId })).orders.find((o) => o.id === paracetamol)!;
    expect(order).toMatchObject({ doses: 0, lastGivenAt: null });
    await expect((await env.callerFor(receptionToken)).inpatient.administer({ orderId: paracetamol, status: "administrada" })).rejects.toThrow(/no tiene permiso/);
    await expect((await env.callerFor(receptionToken)).inpatient.medications({ admissionId })).rejects.toThrow(/no tiene acceso/);
  });

  it("lo indicado no se cambia: se suspende, y lo suspendido ya no se administra", async () => {
    await expect(env.database.db.execute(sql`update medication_orders set dose = '10 g' where id = ${ceftriaxone}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from medication_orders where id = ${ceftriaxone}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`update medication_administrations set note = 'x'`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from medication_administrations`)).rejects.toThrow();

    const doctor = await env.callerFor(doctorToken);
    await expect((await env.callerFor(nurseToken)).inpatient.stopMedication({ orderId: ceftriaxone, reason: "No me toca" })).rejects.toThrow(/no tiene permiso/);
    await doctor.inpatient.stopMedication({ orderId: ceftriaxone, reason: "Cambio a vía oral" });
    await expect(doctor.inpatient.stopMedication({ orderId: ceftriaxone, reason: "Otra vez" })).rejects.toThrow(/ya estaba suspendido/);
    await expect((await env.callerFor(nurseToken)).inpatient.administer({ orderId: ceftriaxone, status: "administrada" })).rejects.toThrow(/suspendido/);
    const stopped = (await doctor.inpatient.medications({ admissionId })).orders.find((o) => o.id === ceftriaxone)!;
    expect(stopped).toMatchObject({ status: "suspendida", stopReason: "Cambio a vía oral", stoppedByName: "Dra. Laura Méndez", nextDoseAt: null });
    await expect(env.database.db.execute(sql`update medication_orders set status = 'activa' where id = ${ceftriaxone}`)).rejects.toThrow();
  });

  it("al egresar se suspenden las indicaciones y ya no se registra nada; el historial queda", async () => {
    const doctor = await env.callerFor(doctorToken);
    await doctor.inpatient.administer({ orderId: paracetamol, status: "administrada" });
    await doctor.inpatient.discharge({ admissionId, kind: "alta", summary: "Egresa en buenas condiciones." });
    const meds = await doctor.inpatient.medications({ admissionId });
    expect(meds.orders.map((o) => [o.drug, o.status, o.stopReason])).toEqual([
      ["Paracetamol", "suspendida", "Egreso del paciente"],
      ["Ceftriaxona", "suspendida", "Cambio a vía oral"],
    ]);
    expect(meds.log).toHaveLength(3);
    await expect(doctor.inpatient.administer({ orderId: paracetamol, status: "administrada" })).rejects.toThrow(/ya egresó/);
    await expect(doctor.inpatient.orderMedication({ admissionId, drug: "Omeprazol", dose: "40 mg", route: "oral" })).rejects.toThrow(/ya egresó/);
  });

  it("queda en la auditoría y viaja en el respaldo", async () => {
    const actions = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 200 })).items.map((i) => i.action);
    for (const action of ["inpatient.medication_ordered", "inpatient.medication_given", "inpatient.medication_omitted", "inpatient.medication_stopped"]) {
      expect(actions).toContain(action);
    }
    expect((await verifyChain(env.database.db)).ok).toBe(true);
    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const doctor = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "laura", password: PASSWORD })).token);
      const meds = await doctor.inpatient.medications({ admissionId });
      expect(meds.orders).toHaveLength(2);
      expect(meds.log).toHaveLength(3);
      await expect(fresh.database.db.execute(sql`delete from medication_administrations`)).rejects.toThrow();
    } finally {
      await fresh.close();
    }
  });
});
