import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatMoney, fromBase, parseMoney, paymentMethodsFor, settle, toBase } from "@nuhealth/shared";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let cashierToken = "";
let doctorToken = "";
let patientId = "";
let serviceId = "";
let chargeId = "";

const PASSWORD = "ClaveSegura2026";
const today = () => {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  return { from, to: new Date(from.getTime() + 86_400_000) };
};

async function login(username: string) {
  return (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
}

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  await admin.users.create({ fullName: "Carla Caja", username: "carla", role: "caja", password: PASSWORD });
  await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD });
  cashierToken = await login("carla");
  doctorToken = await login("laura");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("importes y conversiones", () => {
  it("formatea y lee importes según los decimales de cada moneda", () => {
    expect(formatMoney(125050, "USD")).toBe("US$ 1.250,50");
    expect(formatMoney(5, "USD")).toBe("US$ 0,05");
    expect(formatMoney(150000, "CLP")).toBe("CLP$ 150.000");
    expect(parseMoney("1.250,50", "USD")).toBe(125050);
    expect(parseMoney("1250.5", "USD")).toBe(125050);
    expect(parseMoney("15", "VES")).toBe(1500);
    expect(parseMoney("1.250", "USD")).toBe(125000);
    expect(parseMoney("150.000", "CLP")).toBe(150000);
    expect(parseMoney("10,5", "CLP")).toBeNull();
    expect(parseMoney("abc", "USD")).toBeNull();
    expect(parseMoney("", "USD")).toBeNull();
  });

  it("convierte en los dos sentidos y con la tasa expresada de las dos formas", () => {
    const bs = { rate: "36.5", perBase: true }; // 1 USD = 36,5 Bs
    expect(toBase(54750, "VES", "USD", bs)).toBe(1500);
    expect(fromBase(1500, "VES", "USD", bs)).toBe(54750);
    const usd = { rate: "36.5", perBase: false }; // principal Bs: 1 USD = 36,5 Bs
    expect(toBase(1500, "USD", "VES", usd)).toBe(54750);
    expect(fromBase(54750, "USD", "VES", usd)).toBe(1500);
    // Monedas con distinta cantidad de decimales.
    const clp = { rate: "950", perBase: true }; // 1 USD = 950 CLP
    expect(fromBase(1500, "CLP", "USD", clp)).toBe(14250);
    expect(toBase(14250, "CLP", "USD", clp)).toBe(1500);
    expect(toBase(1500, "USD", "USD", null)).toBe(1500);
    expect(() => toBase(100, "EUR", "USD", null)).toThrow(/Falta la tasa/);
  });

  it("lo que se pide cobrar siempre cubre el importe, y pagarlo salda la cuenta exacta", () => {
    for (const rate of ["36.57", "0.9173", "4123.337", "1.08", "950", "0.00027"]) {
      for (const perBase of [true, false]) {
        for (const target of [1, 99, 1500, 3333, 125050]) {
          const quote = { rate, perBase };
          const ask = fromBase(target, "EUR", "USD", quote);
          if (ask === 0) continue;
          expect(settle(ask, "EUR", "USD", quote, target)).toBe(target);
        }
      }
    }
    // Un pago claramente parcial no se "ajusta" al saldo.
    expect(settle(20000, "VES", "USD", { rate: "36.5", perBase: true }, 1500)).toBe(548);
  });
});

describe("configuración", () => {
  it("sin monedas configuradas no se puede cobrar", async () => {
    const cashier = await env.callerFor(cashierToken);
    expect(await cashier.billing.config()).toEqual({ configured: false, country: "VE" });
    await expect(
      cashier.billing.create({ patientId, items: [{ description: "Consulta", quantity: 1, unitPriceMinor: 1500 }] }),
    ).rejects.toThrow(/elegir las monedas/);
  });

  it("solo administración elige las monedas; la principal siempre queda entre las aceptadas", async () => {
    const cashier = await env.callerFor(cashierToken);
    await expect(cashier.billing.configure({ base: "USD", accepted: ["VES"] })).rejects.toThrow(/no tiene permiso/);
    const admin = await env.callerFor(adminToken);
    await admin.billing.configure({ base: "USD", accepted: ["VES", "EUR", "VES"] });
    const config = await admin.billing.config();
    expect(config).toMatchObject({ configured: true, base: "USD", accepted: ["USD", "VES", "EUR"], baseLocked: false });
  });

  it("el médico no entra a la caja", async () => {
    const doctor = await env.callerFor(doctorToken);
    await expect(doctor.billing.config()).rejects.toThrow(/no tiene permiso/);
  });

  it("caja actualiza la tasa del día; vale la última y se rechazan monedas no aceptadas", async () => {
    const cashier = await env.callerFor(cashierToken);
    await cashier.billing.setRate({ currency: "VES", rate: "36,00", perBase: true });
    await cashier.billing.setRate({ currency: "VES", rate: "36,5", perBase: true });
    await expect(cashier.billing.setRate({ currency: "COP", rate: "4000", perBase: true })).rejects.toThrow(/no está entre las que acepta/);
    await expect(cashier.billing.setRate({ currency: "USD", rate: "1", perBase: true })).rejects.toThrow(/no está entre las que acepta/);
    await expect(cashier.billing.setRate({ currency: "VES", rate: "0", perBase: true })).rejects.toThrow(/mayor que cero/);
    const config = await cashier.billing.config();
    if (!config.configured) throw new Error("sin configurar");
    expect(config.rates.find((r) => r.currency === "VES")?.quote).toMatchObject({ rate: "36.5", perBase: true });
    expect(config.rates.find((r) => r.currency === "EUR")?.quote).toBeNull();
  });

  it("administración mantiene el catálogo de servicios", async () => {
    const admin = await env.callerFor(adminToken);
    const cashier = await env.callerFor(cashierToken);
    await expect(cashier.billing.saveService({ name: "Consulta general", priceMinor: 1500 })).rejects.toThrow(/no tiene permiso/);
    serviceId = (await admin.billing.saveService({ name: "Consulta general", priceMinor: 1500 })).id!;
    await admin.billing.saveService({ id: serviceId, name: "Consulta general", priceMinor: 2000 });
    const list = await cashier.billing.services();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: "Consulta general", priceMinor: 2000, active: true });
  });
});

describe("cobros y pagos", () => {
  it("crea un cobro con varios conceptos y calcula el total", async () => {
    const cashier = await env.callerFor(cashierToken);
    const created = await cashier.billing.create({
      patientId,
      items: [
        { serviceId, description: "Consulta general", quantity: 1, unitPriceMinor: 2000 },
        { description: "Electrocardiograma", quantity: 2, unitPriceMinor: 1250 },
      ],
    });
    chargeId = created.id;
    expect(created.number).toBe(1);
    const c = await cashier.billing.get({ id: chargeId });
    expect(c).toMatchObject({ status: "pendiente", currency: "USD", totalMinor: 4500, paidMinor: 0 });
    expect(c.items.map((i) => i.totalMinor)).toEqual([2000, 2500]);
    expect(c.patient.lastName).toBe("González");
  });

  it("dice cuánto cobrar en cada moneda con tasa", async () => {
    const cashier = await env.callerFor(cashierToken);
    expect(await cashier.billing.equivalents({ baseMinor: 4500 })).toEqual([
      { currency: "USD", amountMinor: 4500 },
      { currency: "VES", amountMinor: 164250 },
    ]);
  });

  it("no se cobra en una moneda sin tasa ni en una que la clínica no acepta", async () => {
    const cashier = await env.callerFor(cashierToken);
    const base = { chargeId, method: "efectivo" as const };
    await expect(cashier.billing.pay({ ...base, currency: "EUR", amountMinor: 1000 })).rejects.toThrow(/Falta la tasa de cambio de Euro/);
    await expect(cashier.billing.pay({ ...base, currency: "COP", amountMinor: 1000 })).rejects.toThrow(/no está entre las que acepta/);
  });

  it("un cobro se paga mezclando monedas y métodos, y la tasa queda guardada en cada pago", async () => {
    const cashier = await env.callerFor(cashierToken);
    const first = await cashier.billing.pay({ chargeId, currency: "USD", amountMinor: 2000, method: "efectivo" });
    expect(first).toEqual({ status: "pendiente", balanceMinor: 2500 });
    // Saldo de US$ 25 a 36,5 = Bs. 912,50 por pago móvil.
    const second = await cashier.billing.pay({ chargeId, currency: "VES", amountMinor: 91250, method: "pago_movil", reference: "004512" });
    expect(second).toEqual({ status: "pagado", balanceMinor: 0 });
    const c = await cashier.billing.get({ id: chargeId });
    expect(c.payments).toHaveLength(2);
    expect(c.payments[0]).toMatchObject({ currency: "USD", amountMinor: 2000, baseMinor: 2000, rate: null, receivedBy: "Carla Caja" });
    expect(c.payments[1]).toMatchObject({ currency: "VES", amountMinor: 91250, baseMinor: 2500, rate: "36.5", perBase: true, reference: "004512" });
    await expect(cashier.billing.pay({ chargeId, currency: "USD", amountMinor: 100, method: "efectivo" })).rejects.toThrow(/ya está pagado/);
  });

  it("cambiar la tasa después no altera los pagos ya registrados", async () => {
    const cashier = await env.callerFor(cashierToken);
    await cashier.billing.setRate({ currency: "VES", rate: "40", perBase: true });
    const c = await cashier.billing.get({ id: chargeId });
    expect(c.payments[1]).toMatchObject({ baseMinor: 2500, rate: "36.5" });
    expect(c.paidMinor).toBe(4500);
  });

  it("si pagan de más queda vuelto pendiente, que se entrega en cualquier moneda", async () => {
    const cashier = await env.callerFor(cashierToken);
    const { id } = await cashier.billing.create({ patientId, items: [{ description: "Consulta", quantity: 1, unitPriceMinor: 1500 }] });
    // Paga con un billete de 20: sobran 5.
    expect(await cashier.billing.pay({ chargeId: id, currency: "USD", amountMinor: 2000, method: "efectivo" })).toEqual({ status: "pagado", balanceMinor: -500 });
    // El vuelto no puede pasar de lo que sobra (a tasa 40: Bs. 200).
    await expect(cashier.billing.pay({ chargeId: id, kind: "vuelto", currency: "VES", amountMinor: 30000, method: "efectivo" })).rejects.toThrow(
      /no puede pasar de Bs\. 200,00/,
    );
    expect(await cashier.billing.pay({ chargeId: id, kind: "vuelto", currency: "VES", amountMinor: 20000, method: "efectivo" })).toEqual({
      status: "pagado",
      balanceMinor: 0,
    });
    await expect(cashier.billing.pay({ chargeId: id, kind: "vuelto", currency: "USD", amountMinor: 100, method: "efectivo" })).rejects.toThrow(/No hay vuelto pendiente/);
  });

  it("los pagos registrados no se pueden alterar ni en la base de datos", async () => {
    await expect(env.database.db.execute(sql`update payments set amount_minor = 1`)).rejects.toThrow();
    await expect(env.database.db.execute(sql`delete from payments`)).rejects.toThrow();
  });

  it("la moneda principal no se cambia cuando ya hay cobros, pero sí las demás", async () => {
    const admin = await env.callerFor(adminToken);
    await expect(admin.billing.configure({ base: "VES", accepted: ["USD"] })).rejects.toThrow(/no se puede cambiar/);
    await admin.billing.configure({ base: "USD", accepted: ["VES", "EUR", "COP"] });
    const config = await admin.billing.config();
    expect(config).toMatchObject({ accepted: ["USD", "VES", "EUR", "COP"], baseLocked: true });
  });
});

describe("cierre y anulación", () => {
  it("el cierre del día separa lo recibido por moneda y método, descontando vueltos", async () => {
    const cashier = await env.callerFor(cashierToken);
    await cashier.billing.create({ patientId, items: [{ description: "Laboratorio", quantity: 1, unitPriceMinor: 3000 }] });
    const s = await cashier.billing.summary(today());
    expect(s.base).toBe("USD");
    expect(s.lines).toEqual([
      { currency: "USD", method: "efectivo", amountMinor: 4000, baseMinor: 4000, movements: 2 },
      { currency: "VES", method: "efectivo", amountMinor: -20000, baseMinor: -500, movements: 1 },
      { currency: "VES", method: "pago_movil", amountMinor: 91250, baseMinor: 2500, movements: 1 },
    ]);
    expect(s).toMatchObject({ collectedBaseMinor: 6000, charges: 3, billedMinor: 9000, voided: 0, pendingCharges: 1, pendingMinor: 3000 });
    expect(await cashier.billing.charges({ pending: true })).toHaveLength(1);
    expect(await cashier.billing.charges(today())).toHaveLength(3);
  });

  it("solo administración anula, con motivo; un cobro anulado sale del cierre y no admite pagos", async () => {
    const cashier = await env.callerFor(cashierToken);
    const admin = await env.callerFor(adminToken);
    await expect(cashier.billing.void({ id: chargeId, reason: "Cobro duplicado" })).rejects.toThrow(/no tiene permiso/);
    await expect(admin.billing.void({ id: chargeId, reason: "no" })).rejects.toThrow(/motivo/);
    await admin.billing.void({ id: chargeId, reason: "Cobro duplicado" });
    const c = await admin.billing.get({ id: chargeId });
    expect(c).toMatchObject({ status: "anulado", voidReason: "Cobro duplicado" });
    await expect(admin.billing.void({ id: chargeId, reason: "Otra vez más" })).rejects.toThrow(/ya estaba anulado/);
    await expect(cashier.billing.pay({ chargeId, currency: "USD", amountMinor: 100, method: "efectivo" })).rejects.toThrow(/anulado/);
    const s = await cashier.billing.summary(today());
    expect(s).toMatchObject({ collectedBaseMinor: 1500, billedMinor: 4500, voided: 1 });
  });

  it("todo queda en la auditoría y la cadena sigue íntegra", async () => {
    const admin = await env.callerFor(adminToken);
    const actions = (await admin.audit.list({ page: 1, pageSize: 100 })).items.map((e) => e.action);
    for (const action of ["billing.configured", "billing.rate_set", "billing.service_saved", "billing.charge_created", "billing.payment", "billing.change", "billing.charge_voided"]) {
      expect(actions).toContain(action);
    }
    expect((await verifyChain(env.database.db)).ok).toBe(true);
  });

  it("la caja viaja en el respaldo: monedas, tasas, cobros y pagos", async () => {
    const key = generateRecoveryKey();
    const { bytes } = await buildBackup(env.database, key);
    const fresh = await makeEnv();
    try {
      await restoreBackup(fresh.database, bytes, key, fresh.dataDir);
      const cashier = await fresh.callerFor((await (await fresh.callerFor()).auth.login({ username: "carla", password: PASSWORD })).token);
      const config = await cashier.billing.config();
      if (!config.configured) throw new Error("sin configurar");
      expect(config.rates.find((r) => r.currency === "VES")?.quote?.rate).toBe("40");
      const c = await cashier.billing.get({ id: chargeId });
      expect(c.payments).toHaveLength(2);
      // El siguiente recibo continúa la numeración.
      const next = await cashier.billing.create({ patientId, items: [{ description: "Control", quantity: 1, unitPriceMinor: 1000 }] });
      expect(next.number).toBe(4);
    } finally {
      await fresh.close();
    }
  });
});

describe("métodos de pago según el país y la moneda", () => {
  it("cada país ofrece los suyos, y solo en la moneda en que existen", () => {
    expect(paymentMethodsFor("VE", "USD")).toEqual(["efectivo", "tarjeta", "transferencia", "zelle", "otro"]);
    expect(paymentMethodsFor("VE", "VES")).toEqual(["efectivo", "tarjeta", "transferencia", "pago_movil", "otro"]);
    expect(paymentMethodsFor("US", "USD")).toEqual(["efectivo", "tarjeta", "transferencia", "zelle", "cheque", "otro"]);
    expect(paymentMethodsFor("CO", "COP")).toEqual(["efectivo", "tarjeta", "transferencia", "pse", "nequi", "daviplata", "otro"]);
    expect(paymentMethodsFor("CO", "USD")).toEqual(["efectivo", "tarjeta", "transferencia", "otro"]);
    expect(paymentMethodsFor("MX", "MXN")).toContain("spei");
    expect(paymentMethodsFor("BR", "BRL")).toContain("pix");
    expect(paymentMethodsFor("OTRO", "EUR")).toEqual(["efectivo", "tarjeta", "transferencia", "otro"]);
  });

  it("el servidor rechaza un método que no corresponde al país o a la moneda", async () => {
    const cashier = await env.callerFor(cashierToken);
    const admin = await env.callerFor(adminToken);
    const { id } = await cashier.billing.create({ patientId, items: [{ description: "Consulta", quantity: 1, unitPriceMinor: 4000 }] });
    // Venezuela: Zelle es en dólares y pago móvil en bolívares.
    await expect(cashier.billing.pay({ chargeId: id, currency: "VES", amountMinor: 1000, method: "zelle" })).rejects.toThrow(
      /Zelle no está disponible para pagos en Bolívar en Venezuela/,
    );
    await expect(cashier.billing.pay({ chargeId: id, currency: "USD", amountMinor: 1000, method: "pago_movil" })).rejects.toThrow(/Pago móvil no está disponible/);
    await expect(cashier.billing.pay({ chargeId: id, currency: "USD", amountMinor: 1000, method: "cheque" })).rejects.toThrow(/Cheque no está disponible/);
    await cashier.billing.pay({ chargeId: id, currency: "USD", amountMinor: 1000, method: "zelle" });

    // La clínica pasa a Estados Unidos: cambian los métodos, no las monedas ni los cobros.
    await admin.billing.configure({ base: "USD", accepted: ["VES"], country: "US" });
    expect(await admin.billing.config()).toMatchObject({ country: "US", base: "USD", accepted: ["USD", "VES"] });
    expect((await admin.clinic.get()).country).toBe("US");
    await cashier.billing.pay({ chargeId: id, currency: "USD", amountMinor: 1000, method: "cheque" });
    await expect(cashier.billing.pay({ chargeId: id, currency: "VES", amountMinor: 1000, method: "pago_movil" })).rejects.toThrow(
      /Pago móvil no está disponible para pagos en Bolívar en Estados Unidos/,
    );

    // El país también se cambia desde los datos de la clínica, y si no se envía no cambia.
    await admin.clinic.update({ name: "Clínica de prueba", country: "VE" });
    await admin.clinic.update({ name: "Clínica de prueba" });
    expect((await cashier.billing.config()).country).toBe("VE");
    await admin.billing.configure({ base: "USD", accepted: ["VES"] });
    expect((await cashier.billing.config()).country).toBe("VE");
  });
});
