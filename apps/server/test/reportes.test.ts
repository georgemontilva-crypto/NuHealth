import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
const range = () => ({ from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) });

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  const doctorId = (await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD })).id;
  await admin.users.create({ fullName: "Aurora Auditora", username: "aurora", role: "auditor", password: PASSWORD });
  const doctor = await env.callerFor(await login("laura"));
  const maria = (await admin.patients.create(SAMPLE_PATIENT)).id;
  const jose = (await admin.patients.create({ ...SAMPLE_PATIENT, docNumber: "999", firstName: "José", lastName: "Rivas", sex: "M" })).id;

  const sign = async (patientId: string, diagnoses: { code: string; text: string }[]) => {
    const { id } = await doctor.consultations.create({ patientId });
    await doctor.consultations.sign({ id, data: { reason: "Control", diagnoses: diagnoses.map((d) => ({ ...d, kind: "definitivo" as const })) } });
  };
  await sign(maria, [{ code: "I10", text: "Hipertensión esencial (primaria)" }, { code: "", text: "Cefalea tensional" }]);
  await sign(jose, [{ code: "i10", text: "Hipertensión esencial (primaria)" }]);
  await sign(jose, [{ code: "", text: "cefalea tensional" }, { code: "J00", text: "Rinofaringitis aguda" }]);
  // Un borrador no cuenta.
  await doctor.consultations.create({ patientId: maria });

  await admin.billing.configure({ base: "USD", accepted: ["VES"] });
  const consult = (await admin.billing.saveService({ name: "Consulta general", priceMinor: 3000 })).id!;
  const echo = (await admin.billing.saveService({ name: "Ecografía", priceMinor: 5000 })).id!;
  const item = (serviceId: string, description: string, unitPriceMinor: number, quantity = 1) => ({ serviceId, description, unitPriceMinor, quantity });
  const paid = await admin.billing.create({ patientId: maria, items: [item(consult, "Consulta general", 3000), item(echo, "Ecografía", 5000)] });
  await admin.billing.pay({ chargeId: paid.id, currency: "USD", amountMinor: 8000, method: "efectivo" });
  await admin.billing.create({ patientId: jose, items: [item(consult, "Consulta general", 3000, 2)] });
  const voided = await admin.billing.create({ patientId: jose, items: [item(echo, "Ecografía", 5000)] });
  await admin.billing.void({ id: voided.id, reason: "Cobro duplicado" });

  const bedA = (await admin.inpatient.saveBed({ name: "Cama 1" })).id!;
  await admin.inpatient.saveBed({ name: "Cama 2" });
  const a = await doctor.inpatient.admit({ patientId: maria, bedId: bedA, doctorId, reason: "Observación" });
  await doctor.inpatient.discharge({ admissionId: a.id, kind: "alta", summary: "Sin novedad" });
  await doctor.inpatient.admit({ patientId: jose, bedId: bedA, doctorId, reason: "Observación" });
}, 120_000);

afterAll(() => env.close());

describe("reportes", () => {
  it("resume la atención del periodo", async () => {
    const { care } = await (await env.callerFor(adminToken)).reports.summary(range());
    expect(care.consultations).toBe(3);
    expect(care.byDoctor).toEqual([{ doctor: "Dra. Laura Méndez", n: 3 }]);
    expect(care.newPatients).toBe(2);
  });

  it("agrupa la morbilidad por código, o por texto cuando no hay código, y separa por sexo", async () => {
    const { morbidity } = await (await env.callerFor(adminToken)).reports.summary(range());
    expect(morbidity.map((m) => [m.code, m.total, m.female, m.male])).toEqual([
      ["", 2, 1, 1],
      ["I10", 2, 1, 1],
      ["J00", 1, 0, 1],
    ]);
    expect(morbidity[1]?.text).toBe("Hipertensión esencial (primaria)");
  });

  it("suma los ingresos por servicio sin contar lo anulado", async () => {
    const { income } = await (await env.callerFor(adminToken)).reports.summary(range());
    expect(income).toMatchObject({ currency: "USD", charges: 2, billedMinor: 14000, collectedMinor: 8000 });
    expect(income?.byService).toEqual([
      { service: "Consulta general", quantity: 3, totalMinor: 9000 },
      { service: "Ecografía", quantity: 1, totalMinor: 5000 },
    ]);
  });

  it("resume la hospitalización", async () => {
    const { inpatient } = await (await env.callerFor(adminToken)).reports.summary(range());
    expect(inpatient).toEqual({ admissions: 2, discharges: 1, averageStayDays: 1, beds: 2, occupiedNow: 1 });
  });

  it("fuera del periodo no hay nada, y el rango se valida", async () => {
    const admin = await env.callerFor(adminToken);
    const past = await admin.reports.summary({ from: new Date("2020-01-01"), to: new Date("2020-02-01") });
    expect(past.care.consultations).toBe(0);
    expect(past.morbidity).toEqual([]);
    expect(past.income?.billedMinor).toBe(0);
    await expect(admin.reports.summary({ from: new Date("2020-01-01"), to: new Date("2022-01-01") })).rejects.toThrow();
    await expect(admin.reports.summary({ from: new Date("2020-02-01"), to: new Date("2020-01-01") })).rejects.toThrow();
  });

  it("los ven administración y auditoría; el resto no", async () => {
    await expect((await env.callerFor(await login("aurora"))).reports.summary(range())).resolves.toBeDefined();
    await expect((await env.callerFor(await login("laura"))).reports.summary(range())).rejects.toThrow(/no tiene permiso/);
  });
});
