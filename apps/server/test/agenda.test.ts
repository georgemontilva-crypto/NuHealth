import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../src/lib/audit";
import { buildBackup, generateRecoveryKey, restoreBackup } from "../src/lib/backup";
import { ADMIN, SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

let env: TestEnv;
let adminToken = "";
let receptionToken = "";
let doctorId = "";
let otherDoctorId = "";
let patientId = "";
let appointmentId = "";

const PASSWORD = "ClaveSegura2026";
/** Hora local de mañana, para que las pruebas no dependan del día en que corren. */
function tomorrowAt(hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(hour, minute, 0, 0);
  return d;
}
const dayRange = (d: Date) => {
  const from = new Date(d);
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + 1);
  return { from, to };
};

async function login(username: string) {
  return (await (await env.callerFor()).auth.login({ username, password: PASSWORD })).token;
}

beforeAll(async () => {
  env = await makeEnv();
  adminToken = await setupClinic(env);
  const admin = await env.callerFor(adminToken);
  doctorId = (await admin.users.create({ fullName: "Dra. Laura Méndez", username: "laura", role: "medico", password: PASSWORD, specialty: "Pediatría" })).id;
  otherDoctorId = (await admin.users.create({ fullName: "Dr. Pedro Ruiz", username: "pedro", role: "medico", password: PASSWORD })).id;
  await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  await admin.users.create({ fullName: "Luis Caja", username: "luis", role: "caja", password: PASSWORD });
  await admin.users.create({ fullName: "Fabi Farmacia", username: "fabi", role: "farmacia", password: PASSWORD });
  receptionToken = await login("rosa");
  patientId = (await admin.patients.create(SAMPLE_PATIENT)).id;
}, 120_000);

afterAll(async () => {
  await env.close();
});

describe("profesionales", () => {
  it("los médicos atienden pacientes por defecto y el resto no", async () => {
    const admin = await env.callerFor(adminToken);
    const doctors = await admin.agenda.doctors();
    // El orden alfabético depende del idioma de la base (con reglas del español, "Dra." va antes que "Dr. P…").
    expect(doctors.map((d) => d.fullName).sort()).toEqual(["Dr. Pedro Ruiz", "Dra. Laura Méndez"]);
    expect(doctors.find((d) => d.id === doctorId)?.specialty).toBe("Pediatría");
  });

  it("el administrador puede marcar que también atiende pacientes", async () => {
    const admin = await env.callerFor(adminToken);
    const me = await admin.auth.me();
    await admin.users.update({ id: me.id, attends: true, specialty: "Medicina interna" });
    expect((await admin.agenda.doctors()).map((d) => d.id)).toContain(me.id);
    await admin.users.update({ id: me.id, attends: false });
    expect((await admin.agenda.doctors()).map((d) => d.id)).not.toContain(me.id);
  });

  it("no se asignan citas a quien no atiende pacientes", async () => {
    const reception = await env.callerFor(receptionToken);
    const me = await (await env.callerFor(adminToken)).auth.me();
    await expect(
      reception.agenda.create({ patientId, doctorId: me.id, startsAt: tomorrowAt(8), durationMinutes: 30 }),
    ).rejects.toThrow(/no está marcado como profesional/);
  });
});

describe("citas", () => {
  it("recepción agenda una cita", async () => {
    const reception = await env.callerFor(receptionToken);
    appointmentId = (
      await reception.agenda.create({ patientId, doctorId, startsAt: tomorrowAt(9), durationMinutes: 30, reason: "Control" })
    ).id;
    const list = await reception.agenda.list(dayRange(tomorrowAt(9)));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      status: "programada",
      reason: "Control",
      patientLastName: "González",
      doctorName: "Dra. Laura Méndez",
    });
  });

  it("no permite dos citas del mismo profesional que se crucen", async () => {
    const reception = await env.callerFor(receptionToken);
    const base = { patientId, doctorId, durationMinutes: 30 };
    await expect(reception.agenda.create({ ...base, startsAt: tomorrowAt(9) })).rejects.toThrow(/se cruza/);
    await expect(reception.agenda.create({ ...base, startsAt: tomorrowAt(9, 15) })).rejects.toThrow(/se cruza/);
    await expect(reception.agenda.create({ ...base, startsAt: tomorrowAt(8, 45) })).rejects.toThrow(/se cruza/);
    await expect(reception.agenda.create({ ...base, startsAt: tomorrowAt(8), durationMinutes: 120 })).rejects.toThrow(/se cruza/);
  });

  it("sí permite la cita siguiente, la anterior y la de otro profesional a la misma hora", async () => {
    const reception = await env.callerFor(receptionToken);
    await reception.agenda.create({ patientId, doctorId, startsAt: tomorrowAt(9, 30), durationMinutes: 30 });
    await reception.agenda.create({ patientId, doctorId, startsAt: tomorrowAt(8, 30), durationMinutes: 30 });
    await reception.agenda.create({ patientId, doctorId: otherDoctorId, startsAt: tomorrowAt(9), durationMinutes: 30 });
    expect(await reception.agenda.list(dayRange(tomorrowAt(9)))).toHaveLength(4);
    expect(await reception.agenda.list({ ...dayRange(tomorrowAt(9)), doctorId: otherDoctorId })).toHaveLength(1);
  });

  it("dos reservas simultáneas del mismo horario: solo entra una", async () => {
    const a = await env.callerFor(receptionToken);
    const b = await env.callerFor(adminToken);
    const slot = { patientId, doctorId, startsAt: tomorrowAt(15), durationMinutes: 30 };
    const results = await Promise.allSettled([a.agenda.create(slot), b.agenda.create(slot)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
  });

  it("reprogramar valida el horario nuevo sin chocar consigo misma", async () => {
    const reception = await env.callerFor(receptionToken);
    const data = { patientId, doctorId, durationMinutes: 45, reason: "Control" };
    // Alargarla 15 minutos choca con la cita de las 9:30.
    await expect(reception.agenda.update({ id: appointmentId, data: { ...data, startsAt: tomorrowAt(9) } })).rejects.toThrow(/se cruza/);
    // Moverla a un horario libre funciona.
    await reception.agenda.update({ id: appointmentId, data: { ...data, startsAt: tomorrowAt(11) } });
    const list = await reception.agenda.list({ ...dayRange(tomorrowAt(9)), doctorId });
    expect(list.find((a) => a.id === appointmentId)?.startsAt.getHours()).toBe(11);
  });

  it("cancelar libera el horario y reactivar lo vuelve a ocupar", async () => {
    const reception = await env.callerFor(receptionToken);
    await reception.agenda.setStatus({ id: appointmentId, status: "cancelada" });
    const replacement = await reception.agenda.create({ patientId, doctorId, startsAt: tomorrowAt(11), durationMinutes: 30 });
    // La cancelada no se puede reactivar porque el horario ya está ocupado, ni editar.
    await expect(reception.agenda.setStatus({ id: appointmentId, status: "programada" })).rejects.toThrow(/se cruza/);
    await expect(
      reception.agenda.update({ id: appointmentId, data: { patientId, doctorId, startsAt: tomorrowAt(18), durationMinutes: 30 } }),
    ).rejects.toThrow(/ya no se puede modificar/);
    await reception.agenda.setStatus({ id: replacement.id, status: "no_asistio" });
    await reception.agenda.setStatus({ id: appointmentId, status: "programada" });
  });

  it("recorre los estados de la visita", async () => {
    const reception = await env.callerFor(receptionToken);
    for (const status of ["confirmada", "en_espera", "atendida"] as const) {
      await reception.agenda.setStatus({ id: appointmentId, status });
    }
    const list = await reception.agenda.list({ ...dayRange(tomorrowAt(9)), doctorId });
    expect(list.find((a) => a.id === appointmentId)?.status).toBe("atendida");
  });

  it("rechaza un rango de fechas exagerado", async () => {
    const reception = await env.callerFor(receptionToken);
    const from = new Date("2026-01-01T00:00:00");
    await expect(reception.agenda.list({ from, to: new Date("2026-12-31T00:00:00") })).rejects.toThrow(/demasiado amplio/);
  });
});

describe("permisos", () => {
  it("caja ve la agenda pero no la modifica", async () => {
    const cashier = await env.callerFor(await login("luis"));
    expect((await cashier.agenda.list(dayRange(tomorrowAt(9)))).length).toBeGreaterThan(0);
    await expect(cashier.agenda.create({ patientId, doctorId, startsAt: tomorrowAt(16), durationMinutes: 30 })).rejects.toThrow(/permiso/);
    await expect(cashier.agenda.setStatus({ id: appointmentId, status: "cancelada" })).rejects.toThrow(/permiso/);
  });

  it("farmacia no ve la agenda", async () => {
    const pharmacy = await env.callerFor(await login("fabi"));
    await expect(pharmacy.agenda.list(dayRange(tomorrowAt(9)))).rejects.toThrow(/permiso/);
    await expect(pharmacy.agenda.doctors()).rejects.toThrow(/permiso/);
    expect((await pharmacy.dashboard.summary()).appointmentsToday).toBeNull();
  });
});

describe("panel, auditoría y respaldo", () => {
  it("el panel cuenta las citas de hoy que siguen en pie", async () => {
    const admin = await env.callerFor(adminToken);
    const soon = new Date(Date.now() + 5 * 60_000);
    // Si faltan menos de 5 minutos para medianoche la cita cae mañana y esta prueba no aplica.
    if (soon.getDate() !== new Date().getDate()) return;
    const before = (await admin.dashboard.summary()).appointmentsToday ?? 0;
    const created = await admin.agenda.create({ patientId, doctorId: otherDoctorId, startsAt: soon, durationMinutes: 15 });
    const summary = await admin.dashboard.summary();
    expect(summary.appointmentsToday).toBe(before + 1);
    expect(summary.upcoming.some((a) => a.id === created.id)).toBe(true);
    await admin.agenda.setStatus({ id: created.id, status: "cancelada" });
    expect((await admin.dashboard.summary()).appointmentsToday).toBe(before);
  });

  it("cada cambio queda en la auditoría", async () => {
    const admin = await env.callerFor(adminToken);
    const log = await admin.audit.list({ pageSize: 200 });
    const actions = log.items.map((e) => e.action);
    expect(actions).toContain("appointment.created");
    expect(actions).toContain("appointment.updated");
    expect(actions).toContain("appointment.status");
    expect((await admin.audit.verify()).ok).toBe(true);
  });

  it("las citas viajan en el respaldo y se restauran", async () => {
    const key = generateRecoveryKey();
    const { header, bytes } = await buildBackup(env.database, key);
    expect(header.tables.appointments).toBeGreaterThan(3);

    const target = await makeEnv();
    try {
      await restoreBackup(target.database, bytes, key, target.dataDir);
      const { token } = await (await target.callerFor()).auth.login(ADMIN);
      const api = await target.callerFor(token);
      const restored = await api.agenda.list(dayRange(tomorrowAt(9)));
      expect(restored.find((a) => a.id === appointmentId)?.status).toBe("atendida");
      expect((await api.agenda.doctors()).length).toBe(2);
      expect((await verifyChain(target.database.db)).ok).toBe(true);
    } finally {
      await target.close();
    }
  });
});
