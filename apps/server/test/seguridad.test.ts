import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LoginThrottle } from "../src/lib/throttle";
import { base32Decode, base32Encode, newRecoveryCodes, otpauthUri, spendRecoveryCode, totpCode, totpStep, verifyTotp } from "../src/lib/totp";
import { ADMIN, SAMPLE_PATIENT, makeEnv, setupClinic, type TestEnv } from "./helpers";

const PASSWORD = "ClaveSegura2026";
const RECEPTION = { ip: "192.168.1.20" };
const ATTACKER = { ip: "192.168.1.66" };
const SERVER = { ip: "127.0.0.1", local: true };

describe("freno a intentos de contraseña", () => {
  it("cuenta por equipo y usuario, y también por equipo", () => {
    const throttle = new LoginThrottle();
    const t0 = 1_000_000;
    for (let i = 0; i < 4; i++) expect(throttle.fail("pc-1", "ana", t0 + i)).toBe(false);
    expect(throttle.blockedMinutes("pc-1", "ana", t0 + 10)).toBe(0);
    expect(throttle.fail("pc-1", "ana", t0 + 20)).toBe(true);
    expect(throttle.blockedMinutes("pc-1", "ana", t0 + 30)).toBe(15);
    // Otro equipo, u otro usuario desde el mismo equipo, siguen pudiendo intentar.
    expect(throttle.blockedMinutes("pc-2", "ana", t0 + 30)).toBe(0);
    expect(throttle.blockedMinutes("pc-1", "luis", t0 + 30)).toBe(0);
    // Pasados quince minutos se levanta solo.
    expect(throttle.blockedMinutes("pc-1", "ana", t0 + 15 * 60_000 + 30)).toBe(0);

    // Un equipo que prueba con muchos usuarios distintos queda fuera para todos.
    const sweep = new LoginThrottle();
    for (let i = 0; i < 20; i++) sweep.fail("pc-9", `usuario${i}`, t0);
    expect(sweep.blockedMinutes("pc-9", "otro", t0 + 1)).toBe(15);
    expect(sweep.blockedMinutes("pc-8", "otro", t0 + 1)).toBe(0);
  });

  it("un inicio correcto limpia los fallos de ese equipo con ese usuario", () => {
    const throttle = new LoginThrottle();
    for (let i = 0; i < 4; i++) throttle.fail("pc-1", "ana");
    throttle.succeed("pc-1", "ana");
    for (let i = 0; i < 4; i++) expect(throttle.fail("pc-1", "ana")).toBe(false);
  });
});

describe("códigos de 30 segundos", () => {
  it("calcula los códigos del estándar (vectores de prueba del RFC 6238)", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    expect(base32Decode(secret).toString()).toBe("12345678901234567890");
    // Del RFC, recortados a 6 dígitos: T=59 s → 94287082, T=1111111109 s → 07081804, T=1234567890 s → 89005924.
    expect(totpCode(secret, Math.floor(59 / 30))).toBe("287082");
    expect(totpCode(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpCode(secret, Math.floor(1234567890 / 30))).toBe("005924");
  });

  it("acepta el código vigente y los vecinos, rechaza los viejos y los repetidos", () => {
    const secret = base32Encode(Buffer.from("12345678901234567890"));
    const now = new Date("2026-03-01T10:00:10Z");
    const step = totpStep(now);
    expect(verifyTotp(secret, totpCode(secret, step), now)).toBe(step);
    expect(verifyTotp(secret, ` ${totpCode(secret, step - 1)} `, now)).toBe(step - 1);
    expect(verifyTotp(secret, totpCode(secret, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpCode(secret, step - 2), now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
    // Ya usado: ni ese ni los anteriores vuelven a valer.
    expect(verifyTotp(secret, totpCode(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step - 1), now, step)).toBeNull();
    expect(verifyTotp(secret, totpCode(secret, step + 1), now, step)).toBe(step + 1);
  });

  it("arma la dirección que escanean las apps de autenticación", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "admin", "Clínica Demo");
    expect(uri.startsWith("otpauth://totp/NuHealth%20Cl%C3%ADnica%20Demo%3Aadmin?secret=JBSWY3DPEHPK3PXP&issuer=NuHealth%20Cl%C3%ADnica%20Demo")).toBe(true);
    expect(uri).toContain("digits=6&period=30");
  });

  it("los códigos de recuperación sirven una sola vez", () => {
    const { codes, hashes } = newRecoveryCodes();
    expect(codes).toHaveLength(8);
    expect(new Set(codes).size).toBe(8);
    expect(JSON.stringify(hashes)).not.toContain(codes[0]!.replace("-", ""));
    const left = spendRecoveryCode(hashes, codes[0]!.toLowerCase().replace("-", " "));
    expect(left).toHaveLength(7);
    expect(spendRecoveryCode(left!, codes[0]!)).toBeNull();
    expect(spendRecoveryCode(hashes, "AAAAA-BBBBB")).toBeNull();
  });
});

describe("inicio de sesión", () => {
  let env: TestEnv;
  let adminToken = "";
  let secret = "";
  let recovery: string[] = [];
  const code = (offset = 0) => totpCode(secret, totpStep() + offset);
  /**
   * Un código vigente y sin usar. En la vida real hay que esperar al siguiente (30 segundos);
   * aquí se olvida cuál fue el último usado para no detener las pruebas.
   */
  const fresh = async () => {
    await env.database.db.execute(sql`update users set totp_last_step = null where username = 'admin'`);
    return code();
  };

  beforeAll(async () => {
    env = await makeEnv();
    adminToken = await setupClinic(env);
    const admin = await env.callerFor(adminToken);
    await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: PASSWORD });
  }, 120_000);
  afterAll(() => env.close());

  it("quien falla desde un equipo no deja sin entrar a quien usa otro", async () => {
    const attacker = await env.callerFor(undefined, ATTACKER);
    for (let i = 0; i < 5; i++) await expect(attacker.auth.login({ username: "admin", password: "adivinando" })).rejects.toThrow(/incorrectos/);
    // El equipo que estuvo fallando queda frenado, incluso con la contraseña correcta.
    await expect(attacker.auth.login(ADMIN)).rejects.toThrow(/Demasiados intentos fallidos desde este equipo/);
    // El administrador entra desde su equipo como si nada.
    await expect((await env.callerFor(undefined, RECEPTION)).auth.login(ADMIN)).resolves.toHaveProperty("token");
    const log = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 30 })).items;
    expect(log.find((e) => e.action === "auth.device_blocked")?.detail).toMatchObject({ device: ATTACKER.ip });
  });

  it("ante un ataque desde muchos equipos se bloquea la cuenta, pero se entra desde el servidor", async () => {
    const limit = env.config.accountLockAttempts;
    for (let i = 0; i < limit; i++) {
      const device = await env.callerFor(undefined, { ip: `10.0.${Math.floor(i / 4)}.${i % 4}` });
      await expect(device.auth.login({ username: "rosa", password: "adivinando" })).rejects.toThrow(/incorrectos/);
    }
    await expect((await env.callerFor(undefined, RECEPTION)).auth.login({ username: "rosa", password: PASSWORD })).rejects.toThrow(/Cuenta bloqueada.*computadora del servidor/);
    expect((await (await env.callerFor(adminToken)).users.list()).find((u) => u.username === "rosa")?.locked).toBe(true);
    await expect((await env.callerFor(undefined, SERVER)).auth.login({ username: "rosa", password: PASSWORD })).resolves.toHaveProperty("token");
    // Entrar bien levanta el bloqueo.
    await expect((await env.callerFor(undefined, RECEPTION)).auth.login({ username: "rosa", password: PASSWORD })).resolves.toHaveProperty("token");
  });

  it("activar el segundo factor pide la contraseña y un código de la app", async () => {
    const admin = await env.callerFor(adminToken);
    expect(await admin.twoFactor.status()).toMatchObject({ enabled: false });
    await expect(admin.twoFactor.begin({ password: "otra" })).rejects.toThrow(/contraseña no es correcta/);
    const started = await admin.twoFactor.begin({ password: ADMIN.password });
    secret = started.secret;
    expect(started.uri).toContain(`secret=${secret}`);
    // Hasta confirmar no está activo: todavía se entra solo con la contraseña.
    expect((await admin.auth.me()).secondFactor).toBe(false);
    await expect(admin.twoFactor.confirm({ code: "000000" })).rejects.toThrow(/no coincide/);
    recovery = (await admin.twoFactor.confirm({ code: code() })).recoveryCodes;
    expect(recovery).toHaveLength(8);
    expect(await admin.twoFactor.status()).toMatchObject({ enabled: true, recoveryCodesLeft: 8 });
    expect((await admin.auth.me()).secondFactor).toBe(true);
    expect((await admin.users.list()).find((u) => u.username === "admin")?.secondFactor).toBe(true);
  });

  it("con segundo factor, la contraseña sola no alcanza", async () => {
    const pc = await env.callerFor(undefined, RECEPTION);
    await expect(pc.auth.login(ADMIN)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(pc.auth.login({ ...ADMIN, code: "000000" })).rejects.toThrow(/código no es correcto/);
    // Con la contraseña mal no se llega a pedir el código: no se revela nada.
    await expect(pc.auth.login({ username: "admin", password: "mala", code: code(1) })).rejects.toThrow(/incorrectos/);
    await expect(pc.auth.login({ ...ADMIN, code: code(1) })).resolves.toHaveProperty("token");
    // El mismo código no abre una segunda sesión.
    await expect(pc.auth.login({ ...ADMIN, code: code(1) })).rejects.toThrow(/código no es correcto/);
  });

  it("los códigos equivocados también frenan al equipo", async () => {
    const thief = await env.callerFor(undefined, { ip: "192.168.1.77" });
    for (let i = 0; i < 5; i++) await expect(thief.auth.login({ ...ADMIN, code: "111111" })).rejects.toThrow(/código no es correcto/);
    await expect(thief.auth.login({ ...ADMIN, code: "111111" })).rejects.toThrow(/Demasiados intentos/);
  });

  it("un código de recuperación entra una sola vez", async () => {
    const phoneLost = await env.callerFor(undefined, { ip: "192.168.1.30" });
    await expect(phoneLost.auth.login({ ...ADMIN, code: recovery[0] })).resolves.toHaveProperty("token");
    await expect(phoneLost.auth.login({ ...ADMIN, code: recovery[0] })).rejects.toThrow(/código no es correcto/);
    expect(await (await env.callerFor(adminToken)).twoFactor.status()).toMatchObject({ recoveryCodesLeft: 7 });
    const log = (await (await env.callerFor(adminToken)).audit.list({ pageSize: 200 })).items.map((e) => e.action);
    expect(log).toContain("auth.2fa_recovery_used");
    expect(log).toContain("auth.2fa_enabled");
  });

  it("las acciones delicadas piden un código vigente a quien tiene segundo factor", async () => {
    const admin = await env.callerFor(adminToken);
    const rosa = (await admin.users.list()).find((u) => u.username === "rosa")!;
    await expect(admin.users.resetPassword({ id: rosa.id, password: "OtraClave2026x" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(admin.users.resetPassword({ id: rosa.id, password: "OtraClave2026x", code: "000000" })).rejects.toThrow(/código no es correcto/);
    // Un código de recuperación no sirve para esto: hace falta el teléfono.
    await expect(admin.users.resetPassword({ id: rosa.id, password: "OtraClave2026x", code: recovery[1] })).rejects.toThrow(/código no es correcto/);
    await admin.users.resetPassword({ id: rosa.id, password: "OtraClave2026x", code: await fresh() });

    await admin.backups.enable();
    await expect(admin.backups.revealKey({ password: ADMIN.password })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(admin.backups.revealKey({ password: ADMIN.password, code: await fresh() })).resolves.toHaveProperty("recoveryKey");
  });

  it("quien no tiene segundo factor hace esas acciones como antes", async () => {
    const admin = await env.callerFor(adminToken);
    await admin.users.create({ fullName: "Otra Admin", username: "otra", role: "admin", password: PASSWORD });
    const { token } = await (await env.callerFor(undefined, SERVER)).auth.login({ username: "otra", password: PASSWORD });
    const other = await env.callerFor(token);
    await expect(other.backups.revealKey({ password: PASSWORD })).resolves.toHaveProperty("recoveryKey");
  });

  it("administración le quita el segundo factor a quien perdió el teléfono; el propio se desactiva con contraseña y código", async () => {
    const admin = await env.callerFor(adminToken);
    const me = await admin.auth.me();
    await expect(admin.users.resetSecondFactor({ id: me.id, code: await fresh() })).rejects.toThrow(/desde Ajustes/);

    // Rosa lo activa y luego pierde el teléfono.
    const rosaToken = (await (await env.callerFor(undefined, SERVER)).auth.login({ username: "rosa", password: "OtraClave2026x" })).token;
    const rosa = await env.callerFor(rosaToken);
    const started = await rosa.twoFactor.begin({ password: "OtraClave2026x" });
    await rosa.twoFactor.confirm({ code: totpCode(started.secret, totpStep()) });
    await expect(rosa.users.resetSecondFactor({ id: me.id })).rejects.toThrow(/no tiene permiso/);
    const rosaId = (await admin.users.list()).find((u) => u.username === "rosa")!.id;
    await expect(admin.users.resetSecondFactor({ id: rosaId })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await admin.users.resetSecondFactor({ id: rosaId, code: await fresh() });
    // Vuelve a entrar solo con su contraseña (y su sesión anterior quedó cerrada).
    await expect((await env.callerFor(rosaToken)).auth.me()).rejects.toThrow();
    await expect((await env.callerFor(undefined, SERVER)).auth.login({ username: "rosa", password: "OtraClave2026x" })).resolves.toHaveProperty("token");

    await expect(admin.twoFactor.disable({ password: "mala", code: await fresh() })).rejects.toThrow(/contraseña no es correcta/);
    await expect(admin.twoFactor.disable({ password: ADMIN.password, code: "000000" })).rejects.toThrow(/código no es correcto/);
    await admin.twoFactor.disable({ password: ADMIN.password, code: await fresh() });
    expect(await admin.twoFactor.status()).toMatchObject({ enabled: false, recoveryCodesLeft: 0 });
    await expect((await env.callerFor(undefined, SERVER)).auth.login(ADMIN)).resolves.toHaveProperty("token");
  });
});

describe("datos clínicos de la ficha según el rol", () => {
  let env: TestEnv;
  let adminToken = "";
  let patientId = "";
  const tokens: Record<string, string> = {};

  beforeAll(async () => {
    env = await makeEnv();
    adminToken = await setupClinic(env);
    const admin = await env.callerFor(adminToken);
    for (const role of ["medico", "enfermeria", "recepcion", "caja", "laboratorio", "farmacia", "auditor"] as const) {
      await admin.users.create({ fullName: `Persona ${role}`, username: role, role, password: PASSWORD });
      tokens[role] = (await (await env.callerFor()).auth.login({ username: role, password: PASSWORD })).token;
    }
    patientId = (await admin.patients.create({ ...SAMPLE_PATIENT, allergies: "Penicilina", background: "VIH en tratamiento. Depresión mayor." })).id;
  }, 120_000);
  afterAll(() => env.close());

  it("los antecedentes solo llegan a quien ve la historia; las alergias, también a quien las necesita para no hacer daño", async () => {
    const seen: Record<string, [string | null, string | null]> = {};
    for (const role of Object.keys(tokens)) {
      const p = await (await env.callerFor(tokens[role])).patients.get({ id: patientId });
      seen[role] = [p.allergies, p.background ? "sí" : null];
      expect(p.hidden).toEqual({ allergies: p.allergies === null, background: p.background === null });
    }
    expect(seen).toEqual({
      medico: ["Penicilina", "sí"],
      enfermeria: ["Penicilina", "sí"],
      recepcion: ["Penicilina", null],
      laboratorio: ["Penicilina", null],
      farmacia: ["Penicilina", null],
      caja: [null, null],
      auditor: [null, null],
    });
    // Ni siquiera viaja escondido en la respuesta.
    const raw = JSON.stringify(await (await env.callerFor(tokens.caja)).patients.get({ id: patientId }));
    expect(raw).not.toContain("VIH");
    expect(raw).not.toContain("Penicilina");
  });

  it("recepción edita la ficha sin borrar ni cambiar los antecedentes que no ve", async () => {
    const reception = await env.callerFor(tokens.recepcion);
    await reception.patients.update({ id: patientId, data: { ...SAMPLE_PATIENT, phone: "0412-0000000", allergies: "Penicilina, AINES", background: "" } });
    await reception.patients.update({ id: patientId, data: { ...SAMPLE_PATIENT, phone: "0412-0000000", allergies: "Penicilina, AINES", background: "Intento de escribir antecedentes" } });
    const full = await (await env.callerFor(tokens.medico)).patients.get({ id: patientId });
    expect(full).toMatchObject({ phone: "0412-0000000", allergies: "Penicilina, AINES", background: "VIH en tratamiento. Depresión mayor." });

    const created = await reception.patients.create({ ...SAMPLE_PATIENT, docNumber: "777", background: "No debería guardarse" });
    expect((await (await env.callerFor(tokens.medico)).patients.get({ id: created.id })).background).toBeNull();
  });

  it("el médico sí los actualiza", async () => {
    const doctor = await env.callerFor(tokens.medico);
    await doctor.patients.update({ id: patientId, data: { ...SAMPLE_PATIENT, allergies: "Penicilina", background: "Hipertensión arterial." } });
    expect((await doctor.patients.get({ id: patientId })).background).toBe("Hipertensión arterial.");
  });
});
