import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EMPTY_VITALS, type ConsultationInput } from "@nuhealth/shared";
import { consultations } from "../src/db/schema";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let doctorToken = "";
let otherDoctorToken = "";
let nurseToken = "";
let receptionToken = "";
let doctorId = "";
let patientId = "";
let consultationId = "";

const PASSWORD = "ClaveSegura2026";

const NOTE: ConsultationInput = {
  reason: "Fiebre y dolor de garganta",
  illness: "Tres días de evolución.",
  exam: "Faringe eritematosa.",
  vitals: { ...EMPTY_VITALS, systolic: 110, diastolic: 70, temperature: 38.4, weightKg: 62, heightCm: 165 },
  diagnoses: [{ code: "J02.9", text: "Faringitis aguda", kind: "definitivo" }],
  plan: "Reposo e hidratación.",
  prescription: [{ drug: "Acetaminofén", presentation: "500 mg, 10 tabletas", instructions: "1 tableta cada 8 horas por 3 días" }],
  indications: "Volver si la fiebre dura más de 72 horas.",
};

async function login(username: string) {
  return (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
}

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  doctorId = (
    await admin.users.create({
      fullName: "Dra. Laura Méndez",
      username: "laura",
      role: "medico",
      password: PASSWORD,
      specialty: "Pediatría",
      professionalId: "MPPS 123456",
    })
  ).id;
  await admin.users.create({ fullName: "Dr. Pedro Ruiz", username: "pedro", role: "medico", password: PASSWORD });
  await admin.users.create({ fullName: "Elena Enfermera", username: "elena", role: "enfermeria", password: PASSWORD });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  doctorToken = await login("laura");
  otherDoctorToken = await login("pedro");
  nurseToken = await login("elena");
  receptionToken = await login("rosa");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("permisos", () => {
  it("recepción no ve ni escribe la historia clínica", async () => {
    const reception = await env.callerFor(receptionToken);
    await expect(reception.consultations.list({ patientId })).rejects.toThrow(/no tiene permiso/);
    await expect(reception.consultations.create({ patientId })).rejects.toThrow(/no tiene permiso/);
  });

  it("enfermería puede leer pero no iniciar consultas", async () => {
    const nurse = await env.callerFor(nurseToken);
    expect(await nurse.consultations.list({ patientId })).toEqual([]);
    await expect(nurse.consultations.create({ patientId })).rejects.toThrow(/no tiene permiso/);
  });

  it("un administrador que no atiende pacientes no puede iniciar consultas", async () => {
    const admin = await env.callerFor(adminToken);
    await expect(admin.consultations.create({ patientId })).rejects.toThrow(/no está marcado como profesional/);
  });
});

describe("borrador", () => {
  it("el médico inicia una consulta y queda como borrador vacío", async () => {
    const doctor = await env.callerFor(doctorToken);
    const created = await doctor.consultations.create({ patientId });
    expect(created.resumed).toBe(false);
    consultationId = created.id;
    const c = await doctor.consultations.get({ id: consultationId });
    expect(c).toMatchObject({ status: "borrador", reason: "", diagnoses: [], prescription: [], signedAt: null });
    expect(c.doctor).toMatchObject({ fullName: "Dra. Laura Méndez", specialty: "Pediatría", professionalId: "MPPS 123456" });
    expect(c.patient.lastName).toBe("González");
  });

  it("volver a iniciarla con el mismo paciente retoma el borrador en lugar de duplicarlo", async () => {
    const doctor = await env.callerFor(doctorToken);
    expect(await doctor.consultations.create({ patientId })).toEqual({ id: consultationId, resumed: true });
    expect(await doctor.consultations.list({ patientId })).toHaveLength(1);
  });

  it("guarda el borrador con signos vitales, diagnósticos y récipe", async () => {
    const doctor = await env.callerFor(doctorToken);
    await doctor.consultations.save({ id: consultationId, data: NOTE });
    const c = await doctor.consultations.get({ id: consultationId });
    expect(c.vitals).toMatchObject({ systolic: 110, diastolic: 70, temperature: 38.4, heartRate: null });
    expect(c.diagnoses).toEqual(NOTE.diagnoses);
    expect(c.prescription).toEqual(NOTE.prescription);
  });

  it("rechaza signos vitales imposibles", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(
      doctor.consultations.save({ id: consultationId, data: { ...NOTE, vitals: { ...EMPTY_VITALS, temperature: 380 } } }),
    ).rejects.toThrow(/Temperatura/);
  });

  it("otro médico no puede modificar ni firmar un borrador ajeno", async () => {
    const other = await env.callerFor(otherDoctorToken);
    await expect(other.consultations.save({ id: consultationId, data: NOTE })).rejects.toThrow(/Solo quien inició/);
    await expect(other.consultations.sign({ id: consultationId, data: NOTE })).rejects.toThrow(/Solo quien inició/);
    await expect(other.consultations.discard({ id: consultationId })).rejects.toThrow(/Solo quien inició/);
  });

  it("un borrador propio se puede descartar", async () => {
    const other = await env.callerFor(otherDoctorToken);
    const { id } = await other.consultations.create({ patientId });
    await other.consultations.discard({ id });
    await expect(other.consultations.get({ id })).rejects.toThrow(/no existe/);
  });
});

describe("firma", () => {
  it("no se firma sin motivo ni sin diagnóstico", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.consultations.sign({ id: consultationId, data: { ...NOTE, reason: "" } })).rejects.toThrow(/motivo/);
    await expect(doctor.consultations.sign({ id: consultationId, data: { ...NOTE, diagnoses: [] } })).rejects.toThrow(/diagnóstico/);
  });

  it("al firmar queda fija: ni su autor puede cambiarla o descartarla", async () => {
    const doctor = await env.callerFor(doctorToken);
    await doctor.consultations.sign({ id: consultationId, data: NOTE });
    const c = await doctor.consultations.get({ id: consultationId });
    expect(c.status).toBe("firmada");
    expect(c.signedAt).toBeInstanceOf(Date);
    await expect(doctor.consultations.save({ id: consultationId, data: { ...NOTE, plan: "Otro plan" } })).rejects.toThrow(/ya está firmada/);
    await expect(doctor.consultations.discard({ id: consultationId })).rejects.toThrow(/ya está firmada/);
  });

  it("la base de datos también rechaza cambiar o borrar una consulta firmada", async () => {
    const { db } = env.database;
    await expect(db.update(consultations).set({ plan: "Alterado" }).where(eq(consultations.id, consultationId))).rejects.toThrow();
    await expect(db.delete(consultations).where(eq(consultations.id, consultationId))).rejects.toThrow();
    const [row] = await db.select({ plan: consultations.plan }).from(consultations).where(eq(consultations.id, consultationId));
    expect(row?.plan).toBe(NOTE.plan);
  });

  it("lo que falte se agrega como nota adicional, que tampoco se puede alterar", async () => {
    const other = await env.callerFor(otherDoctorToken);
    await other.consultations.addAddendum({ id: consultationId, text: "Cultivo faríngeo negativo." });
    const c = await other.consultations.get({ id: consultationId });
    expect(c.addenda).toHaveLength(1);
    expect(c.addenda[0]).toMatchObject({ text: "Cultivo faríngeo negativo.", author: "Dr. Pedro Ruiz" });
    await expect(env.database.db.execute(sql`update consultation_addenda set text = 'otro'`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from consultation_addenda`)).rejects.toThrow();
  });

  it("no se agregan notas adicionales a un borrador", async () => {
    const other = await env.callerFor(otherDoctorToken);
    const { id } = await other.consultations.create({ patientId });
    await expect(other.consultations.addAddendum({ id, text: "No aplica" })).rejects.toThrow(/todavía es un borrador/);
    await other.consultations.discard({ id });
  });

  it("firmar la consulta de una cita la marca como atendida", async () => {
    const reception = await env.callerFor(receptionToken);
    const doctor = await env.callerFor(doctorToken);
    const startsAt = new Date();
    startsAt.setHours(startsAt.getHours() + 1, 0, 0, 0);
    const appointment = await reception.agenda.create({ patientId, doctorId, startsAt, durationMinutes: 30, reason: "Control de fiebre" });
    const { id } = await doctor.consultations.create({ patientId, appointmentId: appointment.id });
    // El motivo de la cita pasa a la consulta.
    expect((await doctor.consultations.get({ id })).reason).toBe("Control de fiebre");
    await doctor.consultations.sign({ id, data: { ...NOTE, reason: "Control de fiebre" } });
    const from = new Date(startsAt.getTime() - 3_600_000);
    const to = new Date(startsAt.getTime() + 3_600_000);
    const [listed] = await reception.agenda.list({ from, to });
    expect(listed?.status).toBe("atendida");
  });
});

describe("historial y rastro", () => {
  it("el historial del paciente lista las consultas con su diagnóstico, la más reciente primero", async () => {
    const nurse = await env.callerFor(nurseToken);
    const list = await nurse.consultations.list({ patientId });
    expect(list).toHaveLength(2);
    expect(list.every((c) => c.status === "firmada")).toBe(true);
    expect(list[0]!.startedAt.getTime()).toBeGreaterThanOrEqual(list[1]!.startedAt.getTime());
    expect(list[1]).toMatchObject({ doctorName: "Dra. Laura Méndez", reason: NOTE.reason });
  });

  it("abrir una consulta ajena queda en la auditoría, y la cadena sigue íntegra", async () => {
    const nurse = await env.callerFor(nurseToken);
    await nurse.consultations.get({ id: consultationId });
    const admin = await env.callerFor(adminToken);
    const log = await admin.audit.list({ page: 1, pageSize: 100 });
    const actions = log.items.map((e) => e.action);
    for (const action of ["consultation.created", "consultation.signed", "consultation.discarded", "consultation.addendum", "consultation.viewed"]) {
      expect(actions).toContain(action);
    }
    const viewed = log.items.find((e) => e.action === "consultation.viewed" && e.username === "elena");
    expect(viewed).toBeTruthy();
    expect((await verifyChain(env.database.db)).ok).toBe(true);
  });

  it("las consultas y sus notas viajan en el respaldo y se restauran firmadas", async () => {
    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const token = (await (await fresh.callerFor()).auth.login({ username: "laura", password: PASSWORD })).token;
      const doctor = await fresh.callerFor(token);
      const c = await doctor.consultations.get({ id: consultationId });
      expect(c).toMatchObject({ status: "firmada", plan: NOTE.plan });
      expect(c.diagnoses).toEqual(NOTE.diagnoses);
      expect(c.addenda).toHaveLength(1);
      // Tras restaurar, la protección de la base sigue activa.
      await expect(fresh.database.db.update(consultations).set({ plan: "x" }).where(eq(consultations.id, consultationId))).rejects.toThrow();
    } finally {
      await fresh.close();
    }
  });
});
