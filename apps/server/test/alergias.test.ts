import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allergyWarnings } from "@nuhealth/shared";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

const kinds = (allergies: string | null, drugs: string[]) => allergyWarnings(allergies, drugs).map((w) => [w.drug, w.match]);

describe("alertas de alergia", () => {
  it("sin alergias registradas no avisa", () => {
    expect(kinds(null, ["Amoxicilina"])).toEqual([]);
    expect(kinds("", ["Amoxicilina"])).toEqual([]);
    expect(kinds("Niega alergias a medicamentos", ["Amoxicilina", "Ibuprofeno"])).toEqual([]);
  });

  it("avisa cuando el medicamento está entre las alergias, sin importar acentos, mayúsculas ni plural", () => {
    expect(kinds("Alérgico a IBUPROFENO (urticaria)", ["Ibuprofeno 400 mg"])).toEqual([["Ibuprofeno 400 mg", "directa"]]);
    expect(kinds("penicilinas", ["Penicilina G benzatínica"])).toEqual([["Penicilina G benzatínica", "directa"]]);
    expect(kinds("diclofenac", ["Diclofenaco sódico"])).toEqual([["Diclofenaco sódico", "directa"]]);
    expect(kinds("Látex, yodo", ["Yodopovidona"])).toEqual([]);
    expect(kinds("Metoclopramida", ["Metoclopramida"])).toEqual([["Metoclopramida", "directa"]]);
  });

  it("avisa cuando el medicamento pertenece a un grupo al que el paciente es alérgico", () => {
    expect(kinds("Penicilina", ["Amoxicilina + ácido clavulánico"])).toEqual([["Amoxicilina + ácido clavulánico", "grupo"]]);
    expect(kinds("AINES", ["Ketorolaco", "Paracetamol"])).toEqual([["Ketorolaco", "grupo"]]);
    expect(kinds("alergia a las sulfas", ["Trimetoprim-sulfametoxazol"])).toEqual([["Trimetoprim-sulfametoxazol", "grupo"]]);
    // Alérgico a un fármaco del grupo: los demás del grupo también avisan.
    expect(kinds("Aspirina", ["Naproxeno"])).toEqual([["Naproxeno", "grupo"]]);
    expect(kinds("ciprofloxacina", ["Levofloxacino 500 mg"])).toEqual([["Levofloxacino 500 mg", "grupo"]]);
  });

  it("avisa de la reacción cruzada entre penicilinas y cefalosporinas", () => {
    const [warning] = allergyWarnings("Penicilina", ["Ceftriaxona 1 g"]);
    expect(warning).toMatchObject({ match: "cruzada" });
    expect(warning?.message).toContain("posible reacción cruzada");
    expect(kinds("Cefalexina", ["Ampicilina"])).toEqual([["Ampicilina", "cruzada"]]);
  });

  it("no confunde palabras parecidas ni partes genéricas del nombre", () => {
    expect(kinds("Sulfa", ["Sulfato ferroso"])).toEqual([]);
    expect(kinds("Ácido acetilsalicílico", ["Ácido fólico"])).toEqual([]);
    expect(kinds("Diclofenac sódico", ["Levotiroxina sódica", "Cloruro de sodio"])).toEqual([]);
    expect(kinds("Penicilina", ["Paracetamol", "Loratadina", "Omeprazol"])).toEqual([]);
    expect(kinds("Mariscos, polen", ["Amoxicilina"])).toEqual([]);
  });

  it("da una sola alerta por medicamento, la más directa", () => {
    expect(kinds("Penicilina, amoxicilina, cefalosporinas", ["Amoxicilina"])).toEqual([["Amoxicilina", "directa"]]);
  });
});

describe("alergias al firmar y al despachar", () => {
  let env: TestEnv;
  let adminToken = "";
  let doctorToken = "";
  let pharmacyToken = "";
  let patientId = "";
  const PASSWORD = "ClaveSegura2026";
  const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
  const data = (drug: string) => ({ reason: "Odinofagia", diagnoses: [{ code: "J02.9", text: "Faringitis aguda", kind: "definitivo" as const }], prescription: [{ drug, presentation: "", instructions: "" }] });

  beforeAll(async () => {
    env = await makeEnv();
    adminToken = await setupClinic(env);
    const admin = await env.callerFor(adminToken);
    await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD });
    await admin.users.create({ fullName: "Fabiola Farmacia", username: "fabi", role: "farmacia", password: PASSWORD });
    doctorToken = await login("laura");
    pharmacyToken = await login("fabi");
    patientId = (await admin.patients.create({ ...SAMPLE_PATIENT, allergies: "Penicilina (anafilaxia)" })).id;
  }, 120_000);
  afterAll(() => env.close());

  it("no se firma un récipe que choca con una alergia sin confirmarlo; la confirmación queda en la auditoría", async () => {
    const doctor = await env.callerFor(doctorToken);
    const { id } = await doctor.consultations.create({ patientId });
    await expect(doctor.consultations.sign({ id, data: data("Amoxicilina 500 mg") })).rejects.toThrow(/Alerta de alergia.*penicilinas/);
    expect((await doctor.consultations.get({ id })).status).toBe("borrador");

    // Sin choque se firma normal, sin confirmación.
    const other = await doctor.consultations.create({ patientId });
    expect(other.id).toBe(id);
    await doctor.consultations.sign({ id, data: data("Amoxicilina 500 mg"), acknowledgeAllergies: true });
    expect((await doctor.consultations.get({ id })).status).toBe("firmada");

    const log = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 50 })).items;
    const override = log.find((e) => e.action === "consultation.allergy_override");
    expect(override?.detail).toMatchObject({ drugs: ["Amoxicilina 500 mg"], allergies: "Penicilina (anafilaxia)" });

    const clean = await doctor.consultations.create({ patientId });
    await doctor.consultations.sign({ id: clean.id, data: data("Azitromicina 500 mg") });
    expect((await (await env.callerFor(adminToken)).audit.list({ pageSize: 50 })).items.filter((e) => e.action === "consultation.allergy_override")).toHaveLength(1);
  });

  it("farmacia ve la alerta antes de despachar y no despacha sin confirmarla", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    const amox = (await pharmacy.pharmacy.saveProduct({ name: "Amoxicilina", presentation: "500 mg, cápsula", priceMinor: 0, minStock: 0 })).id!;
    const para = (await pharmacy.pharmacy.saveProduct({ name: "Paracetamol", presentation: "500 mg, tableta", priceMinor: 0, minStock: 0 })).id!;
    await pharmacy.pharmacy.receive({ productId: amox, quantity: 20, lot: "", expiresOn: null });
    await pharmacy.pharmacy.receive({ productId: para, quantity: 20, lot: "", expiresOn: null });

    const check = await pharmacy.pharmacy.allergyCheck({ patientId, productIds: [amox, para] });
    expect(check.allergies).toBe("Penicilina (anafilaxia)");
    expect(check.warnings.map((w) => [w.drug, w.match])).toEqual([["Amoxicilina", "grupo"]]);
    expect((await pharmacy.pharmacy.allergyCheck({ patientId, productIds: [para] })).warnings).toEqual([]);

    const items = [{ productId: amox, quantity: 2 }, { productId: para, quantity: 1 }];
    await expect(pharmacy.pharmacy.dispense({ patientId, items })).rejects.toThrow(/Alerta de alergia/);
    // El rechazo no descuenta existencia.
    expect((await pharmacy.pharmacy.products()).find((p) => p.id === amox)?.stock).toBe(20);

    await pharmacy.pharmacy.dispense({ patientId, items: [{ productId: para, quantity: 1 }] });
    await pharmacy.pharmacy.dispense({ patientId, items, acknowledgeAllergies: true });
    expect((await pharmacy.pharmacy.products()).find((p) => p.id === amox)?.stock).toBe(18);
    // Una venta sin paciente no tiene alergias que revisar.
    await pharmacy.pharmacy.dispense({ items: [{ productId: amox, quantity: 1 }] });

    const log = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 80 })).items;
    expect(log.filter((e) => e.action === "pharmacy.allergy_override")).toHaveLength(1);
  });
});
