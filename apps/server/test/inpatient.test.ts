import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stayDays } from "@nuhealth/shared";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let doctorToken = "";
let nurseToken = "";
let receptionToken = "";
let cashierToken = "";
let doctorId = "";
let patientId = "";
let otherPatientId = "";
let bedA = "";
let bedB = "";
let admissionId = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  doctorId = (await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD })).id;
  await admin.users.create({ fullName: "Elena Enfermera", username: "elena", role: "enfermeria", password: PASSWORD });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  doctorToken = await login("laura");
  nurseToken = await login("elena");
  receptionToken = await login("rosa");
  cashierToken = await login("carla");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
  otherPatientId = (await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "9.876.543", firstName: "José", lastName: "Rivas" })).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("camas", () => {
  it("las configura administración; el resto solo ve el censo; caja no entra", async () => {
    const admin = await env.callerFor(adminToken);
    const doctor = await env.callerFor(doctorToken);
    bedA = (await admin.inpatient.saveBed({ name: "Cama 1", area: "Piso 1" })).id!;
    bedB = (await admin.inpatient.saveBed({ name: "Cama 2", area: "Piso 1" })).id!;
    await expect(doctor.inpatient.saveBed({ name: "Cama 3" })).rejects.toThrow(/no tiene permiso/);
    await expect((await env.callerFor(cashierToken)).inpatient.beds()).rejects.toThrow(/no tiene permiso/);
    const census = await (await env.callerFor(receptionToken)).inpatient.beds();
    expect(census.map((b) => [b.name, b.occupant])).toEqual([
      ["Cama 1", null],
      ["Cama 2", null],
    ]);
  });
});

describe("ingreso", () => {
  it("el médico ingresa al paciente en una cama libre; enfermería y recepción no ingresan", async () => {
    const doctor = await env.callerFor(doctorToken);
    const input = { patientId, bedId: bedA, doctorId, reason: "Neumonía adquirida en la comunidad", diagnosis: "J18.9 Neumonía, no especificada" };
    await expect((await env.callerFor(nurseToken)).inpatient.admit(input)).rejects.toThrow(/no tiene permiso/);
    await expect((await env.callerFor(receptionToken)).inpatient.admit(input)).rejects.toThrow(/no tiene permiso/);
    const created = await doctor.inpatient.admit(input);
    expect(created.number).toBe(1);
    admissionId = created.id;
    const census = await doctor.inpatient.beds();
    expect(census[0]?.occupant).toMatchObject({ admissionId, firstName: "María", doctorName: "Dra. Laura Méndez" });
    expect(await doctor.inpatient.count()).toBe(1);
  });

  it("no admite una cama ocupada, un paciente ya hospitalizado ni un tratante que no atiende", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.inpatient.admit({ patientId: otherPatientId, bedId: bedA, doctorId, reason: "Observación" })).rejects.toThrow(/ya está ocupada/);
    await expect(doctor.inpatient.admit({ patientId, bedId: bedB, doctorId, reason: "Observación" })).rejects.toThrow(/ya está hospitalizado/);
    const me = await (await env.callerFor(adminToken)).auth.me();
    await expect(doctor.inpatient.admit({ patientId: otherPatientId, bedId: bedB, doctorId: me.id, reason: "Observación" })).rejects.toThrow(/no atiende/);
    expect(await doctor.inpatient.count()).toBe(1);
  });

  it("una cama ocupada no se puede desactivar", async () => {
    const admin = await env.callerFor(adminToken);
    await expect(admin.inpatient.saveBed({ id: bedA, name: "Cama 1", area: "Piso 1", active: false })).rejects.toThrow(/está ocupada/);
  });
});

describe("notas", () => {
  it("el médico evoluciona e indica; enfermería escribe sus notas con signos vitales, no evoluciones", async () => {
    const doctor = await env.callerFor(doctorToken);
    const nurse = await env.callerFor(nurseToken);
    await doctor.inpatient.addNote({ admissionId, kind: "evolucion", text: "Afebril, mejoría de la disnea." });
    await doctor.inpatient.addNote({ admissionId, kind: "indicacion", text: "Ceftriaxona 1 g EV cada 12 horas." });
    await expect(nurse.inpatient.addNote({ admissionId, kind: "evolucion", text: "No me corresponde" })).rejects.toThrow(/las escribe el médico/);
    await nurse.inpatient.addNote({
      admissionId,
      kind: "enfermeria",
      text: "Se cumple tratamiento de las 8:00.",
      vitals: { systolic: 120, diastolic: 80, heartRate: 78, respRate: 18, temperature: 36.8, spo2: 97, weightKg: null, heightCm: null },
    });
    await expect(nurse.inpatient.addNote({ admissionId, kind: "enfermeria", text: "Tensión imposible", vitals: { systolic: 900 } as never })).rejects.toThrow();
    await expect((await env.callerFor(receptionToken)).inpatient.addNote({ admissionId, kind: "enfermeria", text: "No debo" })).rejects.toThrow(/no tiene permiso/);

    const detail = await nurse.inpatient.get({ id: admissionId });
    expect(detail.notes?.map((n) => n.kind).sort()).toEqual(["enfermeria", "evolucion", "indicacion"]);
    expect(detail.notes?.find((n) => n.kind === "enfermeria")?.vitals?.spo2).toBe(97);
    expect(detail.notes?.find((n) => n.kind === "evolucion")?.vitals).toBeNull();
  });

  it("recepción ve la cama y el paciente, pero no lo clínico", async () => {
    const detail = await (await env.callerFor(receptionToken)).inpatient.get({ id: admissionId });
    expect(detail.patient.firstName).toBe("María");
    expect(detail.bed.name).toBe("Cama 1");
    expect(detail.notes).toBeNull();
    expect(detail.diagnosis).toBeNull();
    expect(detail.patient.allergies).toBeNull();
  });

  it("las notas no se modifican ni se borran", async () => {
    await expect(env.database.db.execute(sql`update admission_notes set text = 'otra cosa'`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from admission_notes`)).rejects.toThrow();
  });
});

describe("cambio de cama", () => {
  it("pasa a una cama libre, libera la anterior y deja constancia", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.inpatient.move({ admissionId, bedId: bedA })).rejects.toThrow(/ya está en esa cama/);
    await expect((await env.callerFor(nurseToken)).inpatient.move({ admissionId, bedId: bedB })).rejects.toThrow(/no tiene permiso/);
    await doctor.inpatient.move({ admissionId, bedId: bedB });
    const census = await doctor.inpatient.beds();
    expect(census.map((b) => [b.name, b.occupant?.admissionId ?? null])).toEqual([
      ["Cama 1", null],
      ["Cama 2", admissionId],
    ]);
    const detail = await doctor.inpatient.get({ id: admissionId });
    expect(detail.notes?.find((n) => n.kind === "movimiento")?.text).toBe("De Cama 1 (Piso 1) a Cama 2 (Piso 1).");
    // La cama liberada ya recibe a otro paciente.
    const second = await doctor.inpatient.admit({ patientId: otherPatientId, bedId: bedA, doctorId, reason: "Observación posoperatoria" });
    expect(second.number).toBe(2);
    await expect(doctor.inpatient.move({ admissionId, bedId: bedA })).rejects.toThrow(/ya está ocupada/);
  });
});

describe("cobros", () => {
  it("sin caja configurada no hay cobro; con ella queda pendiente y ligado a la hospitalización", async () => {
    const admin = await env.callerFor(adminToken);
    const doctor = await env.callerFor(doctorToken);
    expect(await doctor.inpatient.chargeOptions()).toBeNull();
    await admin.billing.configure({ base: "USD", accepted: ["VES"] });
    const dayId = (await admin.billing.saveService({ name: "Día de hospitalización", priceMinor: 8000 })).id!;
    const oxygenId = (await admin.billing.saveService({ name: "Oxígeno por día", priceMinor: 1500 })).id!;
    const off = (await admin.billing.saveService({ name: "Servicio retirado", priceMinor: 100 })).id!;
    await admin.billing.saveService({ id: off, name: "Servicio retirado", priceMinor: 100, active: false });

    const options = await doctor.inpatient.chargeOptions();
    expect(options?.currency).toBe("USD");
    expect(options?.services.map((s) => s.name)).toEqual(["Día de hospitalización", "Oxígeno por día"]);

    await expect(doctor.inpatient.charge({ admissionId, items: [{ serviceId: off, quantity: 1 }] })).rejects.toThrow(/no existe o está desactivado/);
    await expect((await env.callerFor(nurseToken)).inpatient.charge({ admissionId, items: [{ serviceId: dayId, quantity: 1 }] })).rejects.toThrow(/no tiene permiso/);
    const charge = await doctor.inpatient.charge({ admissionId, items: [{ serviceId: dayId, quantity: 3 }, { serviceId: oxygenId, quantity: 2 }] });

    const cashier = await env.callerFor(cashierToken);
    const pending = await cashier.billing.get({ id: charge.id });
    expect(pending.status).toBe("pendiente");
    expect(pending.totalMinor).toBe(3 * 8000 + 2 * 1500);
    expect(pending.notes).toBe("Hospitalización N.º 000001");
    expect(pending.items.map((i) => [i.description, i.quantity])).toEqual([
      ["Día de hospitalización", 3],
      ["Oxígeno por día", 2],
    ]);
    const detail = await doctor.inpatient.get({ id: admissionId });
    expect(detail.charges.map((c) => [c.number, c.status, c.totalMinor])).toEqual([[charge.number, "pendiente", 27000]]);
  });
});

describe("egreso", () => {
  it("libera la cama y deja la hospitalización fija", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect((await env.callerFor(nurseToken)).inpatient.discharge({ admissionId, kind: "alta", summary: "Mejoría" })).rejects.toThrow(/no tiene permiso/);
    await expect(doctor.inpatient.discharge({ admissionId, kind: "alta", summary: " " })).rejects.toThrow();
    await doctor.inpatient.discharge({ admissionId, kind: "alta", summary: "Egresa en buenas condiciones. Control en 7 días." });

    const detail = await doctor.inpatient.get({ id: admissionId });
    expect(detail).toMatchObject({ status: "egresada", dischargeKind: "alta", dischargedByName: "Dra. Laura Méndez" });
    expect(detail.dischargedAt).toBeInstanceOf(Date);
    const census = await doctor.inpatient.beds();
    expect(census.find((b) => b.id === bedB)?.occupant).toBeNull();
    expect(await doctor.inpatient.count()).toBe(1);

    await expect(doctor.inpatient.addNote({ admissionId, kind: "evolucion", text: "Nota tardía" })).rejects.toThrow(/ya egresó/);
    await expect(doctor.inpatient.move({ admissionId, bedId: bedB })).rejects.toThrow(/ya egresó/);
    await expect(doctor.inpatient.discharge({ admissionId, kind: "alta", summary: "Otra vez" })).rejects.toThrow(/ya egresó/);
    await expect(env.database.db.execute(sql`update admissions set reason = 'otro' where id = ${admissionId}`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from admissions`)).rejects.toThrow();
  });

  it("el paciente puede volver a hospitalizarse y su historial muestra ambos ingresos", async () => {
    const doctor = await env.callerFor(doctorToken);
    const again = await doctor.inpatient.admit({ patientId, bedId: bedB, doctorId, reason: "Reingreso por recaída" });
    expect(again.number).toBe(3);
    const history = await doctor.inpatient.list({ patientId });
    expect(history.map((a) => [a.number, a.status])).toEqual([
      [3, "activa"],
      [1, "egresada"],
    ]);
    expect((await doctor.inpatient.list({ status: "activa" })).map((a) => a.number)).toEqual([2, 3]);
    expect((await doctor.inpatient.list({ status: "egresada" })).map((a) => a.number)).toEqual([1]);
  });

  it("los días de estancia cuentan el día del ingreso", () => {
    const start = new Date("2026-03-01T10:00:00Z");
    expect(stayDays(start, new Date("2026-03-01T12:00:00Z"))).toBe(1);
    expect(stayDays(start, new Date("2026-03-03T09:00:00Z"))).toBe(2);
    expect(stayDays(start, new Date("2026-03-03T11:00:00Z"))).toBe(3);
  });
});

describe("auditoría, solo lectura y respaldo", () => {
  it("todo queda en la auditoría y la cadena sigue íntegra", async () => {
    const admin = await env.callerFor(adminToken);
    const actions = (await admin.audit.list({ pageSize: 200 })).items.map((i) => i.action);
    for (const action of ["inpatient.bed_saved", "inpatient.admitted", "inpatient.note", "inpatient.moved", "inpatient.discharged", "inpatient.viewed"]) {
      expect(actions).toContain(action);
    }
    expect((await verifyChain(env.database.db)).ok).toBe(true);
  });

  it("la hospitalización viaja en el respaldo y sigue protegida al restaurar", async () => {
    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const doctor = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "laura", password: PASSWORD })).token);
      const detail = await doctor.inpatient.get({ id: admissionId });
      expect(detail.status).toBe("egresada");
      expect(detail.notes).toHaveLength(4);
      expect(detail.charges).toHaveLength(1);
      expect(await doctor.inpatient.count()).toBe(2);
      // La numeración continúa donde quedó.
      const free = (await (await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "admin", password: "ClaveSegura2026" })).token)).inpatient.saveBed({ name: "Cama 3" })).id!;
      const third = await (await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "admin", password: "ClaveSegura2026" })).token)).patients.create({ ...SAMPLE_PATIENT, docNumber: "1.111.111" });
      expect((await doctor.inpatient.admit({ patientId: third.id, bedId: free, doctorId, reason: "Observación" })).number).toBe(4);
      await expect(fresh.database.db.execute(sql`delete from admission_notes`)).rejects.toThrow();
      // La base impide dos pacientes en la misma cama aunque se salte la aplicación.
      await expect(
        fresh.database.db.execute(sql`insert into admissions (patient_id, bed_id, doctor_id, reason) values (${otherPatientId}, ${bedB}, ${doctorId}, 'x')`),
      ).rejects.toThrow();
    } finally {
      await fresh.close();
    }
  });
});
