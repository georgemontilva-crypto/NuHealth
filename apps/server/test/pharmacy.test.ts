import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let pharmacyToken = "";
let doctorToken = "";
let cashierToken = "";
let patientId = "";
let amoxId = "";
let ibuId = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
const iso = (days: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const stockOf = async (token: string, id: string) => (await (await env.callerFor(token)).pharmacy.products()).find((p) => p.id === id)!;

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  await admin.users.create({ fullName: "Fabiola Farmacia", username: "fabi", role: "farmacia", password: PASSWORD });
  await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD });
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  pharmacyToken = await login("fabi");
  doctorToken = await login("laura");
  cashierToken = await login("carla");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("inventario", () => {
  it("farmacia crea productos; el médico ve existencias pero no las toca; caja no entra", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    const doctor = await env.callerFor(doctorToken);
    const cashier = await env.callerFor(cashierToken);
    amoxId = (await pharmacy.pharmacy.saveProduct({ name: "Amoxicilina", presentation: "500 mg, cápsula", priceMinor: 50, minStock: 20 })).id!;
    ibuId = (await pharmacy.pharmacy.saveProduct({ name: "Ibuprofeno", presentation: "400 mg, tableta", priceMinor: 30, minStock: 10 })).id!;
    await expect(doctor.pharmacy.saveProduct({ name: "Otro" })).rejects.toThrow(/no tiene permiso/);
    await expect(cashier.pharmacy.products()).rejects.toThrow(/no tiene permiso/);
    const list = await doctor.pharmacy.products();
    expect(list.map((p) => [p.name, p.stock, p.low])).toEqual([
      ["Amoxicilina", 0, true],
      ["Ibuprofeno", 0, true],
    ]);
  });

  it("las entradas se guardan por lote y vencimiento; el mismo lote se acumula", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    await pharmacy.pharmacy.receive({ productId: amoxId, quantity: 30, lot: "A-LEJANO", expiresOn: iso(400) });
    await pharmacy.pharmacy.receive({ productId: amoxId, quantity: 10, lot: "A-CERCANO", expiresOn: iso(20) });
    await pharmacy.pharmacy.receive({ productId: amoxId, quantity: 5, lot: "A-CERCANO", expiresOn: iso(20) });
    await pharmacy.pharmacy.receive({ productId: amoxId, quantity: 8, lot: "A-VENCIDO", expiresOn: iso(-3) });
    await pharmacy.pharmacy.receive({ productId: ibuId, quantity: 12, lot: "", expiresOn: null });
    await expect(pharmacy.pharmacy.receive({ productId: amoxId, quantity: 0, lot: "x" })).rejects.toThrow(/mínima es 1/);

    const amox = await stockOf(pharmacyToken, amoxId);
    // Lo vencido no cuenta como existencia disponible, pero se informa aparte.
    expect(amox).toMatchObject({ stock: 45, expired: 8, low: false, nextExpiry: iso(20), expiringSoon: true });
    expect(await stockOf(pharmacyToken, ibuId)).toMatchObject({ stock: 12, expired: 0, nextExpiry: null, expiringSoon: false, low: false });
    const detail = await pharmacy.pharmacy.product({ id: amoxId });
    expect(detail.lots.map((l) => [l.lot, l.quantity, l.expired])).toEqual([
      ["A-VENCIDO", 8, true],
      ["A-CERCANO", 15, false],
      ["A-LEJANO", 30, false],
    ]);
    expect(detail.movements).toHaveLength(4);
  });

  it("un ajuste corrige el lote a lo contado y deja el motivo", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    const { lots } = await pharmacy.pharmacy.product({ id: amoxId });
    const expired = lots.find((l) => l.lot === "A-VENCIDO")!;
    await expect(pharmacy.pharmacy.adjust({ lotId: expired.id, quantity: 8, reason: "Sin cambio" })).rejects.toThrow(/ya es la existencia/);
    await pharmacy.pharmacy.adjust({ lotId: expired.id, quantity: 0, reason: "Vencido, retirado para desecho" });
    expect(await stockOf(pharmacyToken, amoxId)).toMatchObject({ stock: 45, expired: 0 });
    const { movements } = await pharmacy.pharmacy.product({ id: amoxId });
    expect(movements[0]).toMatchObject({ kind: "ajuste", quantity: -8, note: "Vencido, retirado para desecho", by: "Fabiola Farmacia" });
  });
});

describe("despacho", () => {
  it("sale primero lo que vence antes, repartiendo entre lotes si hace falta", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    const done = await pharmacy.pharmacy.dispense({ patientId, items: [{ productId: amoxId, quantity: 21 }] });
    expect(done).toMatchObject({ number: 1, chargeId: null });
    const { lots } = await pharmacy.pharmacy.product({ id: amoxId });
    // 15 del lote que vence pronto (se agota) y 6 del lejano.
    expect(lots.map((l) => [l.lot, l.quantity])).toEqual([["A-LEJANO", 24]]);
    expect(await stockOf(pharmacyToken, amoxId)).toMatchObject({ stock: 24, low: false, expiringSoon: false });
  });

  it("no se despacha más de lo que hay ni un producto repetido en dos líneas", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    await expect(pharmacy.pharmacy.dispense({ items: [{ productId: ibuId, quantity: 13 }] })).rejects.toThrow(/De Ibuprofeno solo quedan 12 unidades/);
    await expect(pharmacy.pharmacy.dispense({ items: [{ productId: ibuId, quantity: 1 }, { productId: ibuId, quantity: 1 }] })).rejects.toThrow(/producto repetido/);
    // Un despacho rechazado no descuenta nada, aunque otra línea sí tuviera existencia.
    await expect(pharmacy.pharmacy.dispense({ items: [{ productId: amoxId, quantity: 2 }, { productId: ibuId, quantity: 99 }] })).rejects.toThrow(/Ibuprofeno/);
    expect((await stockOf(pharmacyToken, amoxId)).stock).toBe(24);
  });

  it("al bajar del mínimo el producto queda marcado con poca existencia", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    await pharmacy.pharmacy.dispense({ items: [{ productId: amoxId, quantity: 5 }], notes: "Venta sin paciente" });
    expect(await stockOf(pharmacyToken, amoxId)).toMatchObject({ stock: 19, low: true });
  });

  it("el médico no despacha", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.pharmacy.dispense({ items: [{ productId: ibuId, quantity: 1 }] })).rejects.toThrow(/no tiene permiso/);
  });

  it("el cobro en Caja exige caja configurada y paciente, y queda pendiente con los productos", async () => {
    const pharmacy = await env.callerFor(pharmacyToken);
    const admin = await env.callerFor(adminToken);
    const items = [{ productId: amoxId, quantity: 4 }, { productId: ibuId, quantity: 2 }];
    expect((await pharmacy.pharmacy.info()).currency).toBeNull();
    await expect(pharmacy.pharmacy.dispense({ patientId, items, createCharge: true })).rejects.toThrow(/caja no está configurada/);
    await admin.billing.configure({ base: "USD", accepted: ["VES"] });
    expect((await pharmacy.pharmacy.info()).currency).toBe("USD");
    await expect(pharmacy.pharmacy.dispense({ items, createCharge: true })).rejects.toThrow(/elegir al paciente/);
    // Los intentos fallidos no descontaron existencia.
    expect((await stockOf(pharmacyToken, ibuId)).stock).toBe(12);

    const done = await pharmacy.pharmacy.dispense({ patientId, items, createCharge: true });
    expect(done.chargeId).toBeTruthy();
    const cashier = await env.callerFor(cashierToken);
    const charge = await cashier.billing.get({ id: done.chargeId! });
    expect(charge).toMatchObject({ status: "pendiente", currency: "USD", totalMinor: 260, notes: "Farmacia, despacho N.º 000003" });
    expect(charge.items.map((i) => [i.description, i.quantity, i.totalMinor])).toEqual([
      ["Amoxicilina · 500 mg, cápsula", 4, 200],
      ["Ibuprofeno · 400 mg, tableta", 2, 60],
    ]);
    await cashier.billing.pay({ chargeId: done.chargeId!, currency: "USD", amountMinor: 260, method: "efectivo" });
    const list = await pharmacy.pharmacy.dispensations({ patientId });
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ number: 3, patientLastName: "González", by: "Fabiola Farmacia" });
    expect(list[0]!.items).toEqual([
      { name: "Amoxicilina · 500 mg, cápsula", quantity: 4 },
      { name: "Ibuprofeno · 400 mg, tableta", quantity: 2 },
    ]);
  });

  it("los movimientos no se alteran ni en la base, y una existencia nunca queda negativa", async () => {
    await expect(env.database.db.execute(sql`update stock_movements set quantity = 0`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from stock_movements`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`update product_lots set quantity = -1`)).rejects.toThrow();
  });

  it("queda en la auditoría y viaja en el respaldo", async () => {
    const admin = await env.callerFor(adminToken);
    const actions = (await admin.audit.list({ page: 1, pageSize: 100 })).items.map((e) => e.action);
    for (const action of ["pharmacy.product_saved", "pharmacy.received", "pharmacy.adjusted", "pharmacy.dispensed"]) expect(actions).toContain(action);
    expect((await verifyChain(env.database.db)).ok).toBe(true);

    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const pharmacy = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "fabi", password: PASSWORD })).token);
      const list = await pharmacy.pharmacy.products();
      expect(list.map((p) => [p.name, p.stock])).toEqual([
        ["Amoxicilina", 15],
        ["Ibuprofeno", 10],
      ]);
      expect((await pharmacy.pharmacy.dispense({ items: [{ productId: ibuId, quantity: 1 }] })).number).toBe(4);
      await expect(fresh.database.db.execute(sql`delete from stock_movements`)).rejects.toThrow();
    } finally {
      await fresh.close();
    }
  });
});
