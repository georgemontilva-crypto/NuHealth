import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let carlaToken = "";
let rosaToken = "";
let patientId = "";

const PASSWORD = "ClaveSegura2026";
const login = async (username: string) => (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;

async function charge(token: string, usd: number) {
  const caller = await env.callerFor(token);
  return (await caller.billing.create({ patientId, items: [{ description: "Consulta", quantity: 1, unitPriceMinor: usd }] })).id;
}

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  carlaToken = await login("carla");
  rosaToken = await login("rosa");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
  await admin.billing.configure({ base: "USD", accepted: ["VES"] });
  await admin.billing.setRate({ currency: "VES", rate: "40", perBase: true });
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("turno de caja", () => {
  it("sin turno abierto se puede cobrar, pero no registrar movimientos de efectivo", async () => {
    const carla = await env.callerFor(carlaToken);
    expect(await carla.billing.session()).toBeNull();
    const id = await charge(carlaToken, 1000);
    await carla.billing.pay({ chargeId: id, currency: "USD", amountMinor: 1000, method: "efectivo" });
    await expect(carla.billing.addMovement({ kind: "egreso", currency: "USD", amountMinor: 100, reason: "Compra de papel" })).rejects.toThrow(/Abre un turno/);
  });

  it("abre el turno con un fondo por moneda; no se abren dos a la vez ni con monedas ajenas", async () => {
    const carla = await env.callerFor(carlaToken);
    await expect(carla.billing.openSession({ opening: [{ currency: "COP", amountMinor: 1000 }] })).rejects.toThrow(/no acepta/);
    const opened = await carla.billing.openSession({ opening: [{ currency: "USD", amountMinor: 5000 }, { currency: "VES", amountMinor: 100000 }] });
    expect(opened.number).toBe(1);
    await expect(carla.billing.openSession({ opening: [] })).rejects.toThrow(/Ya tienes un turno abierto/);
    const s = await carla.billing.session();
    expect(s?.cash).toEqual([
      { currency: "USD", openingMinor: 5000, paymentsMinor: 0, movementsMinor: 0, expectedMinor: 5000 },
      { currency: "VES", openingMinor: 100000, paymentsMinor: 0, movementsMinor: 0, expectedMinor: 100000 },
    ]);
    // Lo cobrado antes de abrir no entra en este turno.
    expect(s?.others).toEqual([]);
  });

  it("cada persona lleva su propio turno", async () => {
    const rosa = await env.callerFor(rosaToken);
    expect(await rosa.billing.session()).toBeNull();
    expect((await rosa.billing.openSession({ opening: [] })).number).toBe(2);
  });

  it("el efectivo esperado suma cobros, resta vueltos y aplica ingresos y retiros", async () => {
    const carla = await env.callerFor(carlaToken);
    // Cobro de US$ 15 pagado con un billete de 20; vuelto de Bs. 200.
    const a = await charge(carlaToken, 1500);
    await carla.billing.pay({ chargeId: a, currency: "USD", amountMinor: 2000, method: "efectivo" });
    await carla.billing.pay({ chargeId: a, kind: "vuelto", currency: "VES", amountMinor: 20000, method: "efectivo" });
    // Cobro de US$ 30 por pago móvil: no es efectivo.
    const b = await charge(carlaToken, 3000);
    await carla.billing.pay({ chargeId: b, currency: "VES", amountMinor: 120000, method: "pago_movil", reference: "7781" });
    // Rosa cobra en su turno: no toca la caja de Carla.
    const rosa = await env.callerFor(rosaToken);
    const c = await charge(rosaToken, 2500);
    await rosa.billing.pay({ chargeId: c, currency: "USD", amountMinor: 2500, method: "efectivo" });

    await carla.billing.addMovement({ kind: "egreso", currency: "USD", amountMinor: 3000, reason: "Depósito en banco" });
    await carla.billing.addMovement({ kind: "ingreso", currency: "VES", amountMinor: 5000, reason: "Cambio para vueltos" });
    await expect(carla.billing.addMovement({ kind: "egreso", currency: "USD", amountMinor: 999999, reason: "Retiro imposible" })).rejects.toThrow(
      /solo debe haber US\$ 40,00/,
    );

    const s = await carla.billing.session();
    expect(s?.cash).toEqual([
      { currency: "USD", openingMinor: 5000, paymentsMinor: 2000, movementsMinor: -3000, expectedMinor: 4000 },
      { currency: "VES", openingMinor: 100000, paymentsMinor: -20000, movementsMinor: 5000, expectedMinor: 85000 },
    ]);
    expect(s?.others).toEqual([{ currency: "VES", method: "pago_movil", amountMinor: 120000 }]);
    expect(s?.movements).toHaveLength(2);
    expect((await rosa.billing.session())?.cash).toEqual([{ currency: "USD", openingMinor: 0, paymentsMinor: 2500, movementsMinor: 0, expectedMinor: 2500 }]);
  });

  it("un cobro anulado deja de contar en el turno", async () => {
    const carla = await env.callerFor(carlaToken);
    const admin = await env.callerFor(adminToken);
    const d = await charge(carlaToken, 1000);
    await carla.billing.pay({ chargeId: d, currency: "USD", amountMinor: 1000, method: "efectivo" });
    expect((await carla.billing.session())?.cash[0]?.expectedMinor).toBe(5000);
    await admin.billing.void({ id: d, reason: "Cobro por error" });
    expect((await carla.billing.session())?.cash[0]?.expectedMinor).toBe(4000);
  });

  it("al cerrar guarda lo esperado, lo contado y la diferencia por moneda", async () => {
    const carla = await env.callerFor(carlaToken);
    const rosa = await env.callerFor(rosaToken);
    await expect(rosa.billing.closeSession({ id: (await carla.billing.session())!.id, counted: [] })).rejects.toThrow(/Solo administración/);
    // Carla cuenta US$ 40 exactos y Bs. 840: faltan Bs. 10.
    const closed = await carla.billing.closeSession({ counted: [{ currency: "USD", amountMinor: 4000 }, { currency: "VES", amountMinor: 84000 }], notes: "Faltó un billete de 10" });
    expect(closed).toEqual({ number: 1, differences: [{ currency: "VES", amountMinor: -1000 }] });
    expect(await carla.billing.session()).toBeNull();
    await expect(carla.billing.closeSession({ counted: [] })).rejects.toThrow(/No hay un turno abierto/);

    const mine = await carla.billing.sessions();
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      number: 1,
      status: "cerrada",
      userName: "Carla Caja",
      expected: [{ currency: "USD", amountMinor: 4000 }, { currency: "VES", amountMinor: 85000 }],
      counted: [{ currency: "USD", amountMinor: 4000 }, { currency: "VES", amountMinor: 84000 }],
      notes: "Faltó un billete de 10",
    });
    // Tras cerrar puede abrir otro, y los pagos nuevos van al nuevo.
    expect((await carla.billing.openSession({ opening: [] })).number).toBe(3);
  });

  it("administración ve todos los turnos y puede cerrar el de otra persona; lo no contado vale cero", async () => {
    const admin = await env.callerFor(adminToken);
    const all = await admin.billing.sessions();
    expect(all.map((s) => s.number)).toEqual([3, 2, 1]);
    const rosaSession = all.find((s) => s.userName === "Rosa Recepción")!;
    const closed = await admin.billing.closeSession({ id: rosaSession.id, counted: [] });
    expect(closed).toEqual({ number: 2, differences: [{ currency: "USD", amountMinor: -2500 }] });
  });

  it("los cobros de un paciente se listan para su ficha", async () => {
    const carla = await env.callerFor(carlaToken);
    const list = await carla.billing.charges({ patientId });
    expect(list).toHaveLength(5);
    expect(list.filter((c) => c.status === "anulado")).toHaveLength(1);
  });

  it("queda en la auditoría y viaja en el respaldo", async () => {
    const admin = await env.callerFor(adminToken);
    const actions = (await admin.audit.list({ page: 1, pageSize: 100 })).items.map((e) => e.action);
    for (const action of ["billing.session_opened", "billing.movement", "billing.session_closed"]) expect(actions).toContain(action);
    expect((await verifyChain(env.database.db)).ok).toBe(true);

    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const carla = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "carla", password: PASSWORD })).token);
      expect((await carla.billing.session())?.number).toBe(3);
      expect(await carla.billing.sessions()).toHaveLength(2);
    } finally {
      await fresh.close();
    }
  });
});
