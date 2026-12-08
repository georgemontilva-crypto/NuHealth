import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ensureBackupKey, readBackupKey } from "../src/lib/backup";
import { diskProtection, parseBitLocker, parseFileVault } from "../src/lib/disk";
import { isProtectedFile, readSecretFile, secretsProtection, useProtector, writeSecretFile, type Protector } from "../src/lib/secrets";
import { ensureTls } from "../src/lib/tls";
import { makeEnv, setupClinic } from "./helpers";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-claves-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Imita la protección de Windows: lo guardado solo se abre "en este equipo". */
const fakeWindows = (machine: string): Protector => ({
  name: "windows",
  protect: (plain) => Buffer.from(`${machine}|${plain.toString("base64")}`),
  unprotect: (stored) => {
    const [owner, data] = stored.toString().split("|");
    if (owner !== machine) throw new Error("La clave pertenece a otro equipo");
    return Buffer.from(data ?? "", "base64");
  },
});

describe("claves guardadas en disco", () => {
  it("sin protección del sistema quedan en un archivo solo para la cuenta del servidor", () => {
    const restore = useProtector({ name: "archivo", protect: (b) => b, unprotect: (b) => b });
    try {
      const file = path.join(dir, "simple.key");
      writeSecretFile(file, "ABCD-EFGH\n");
      expect(fs.readFileSync(file, "utf8")).toBe("ABCD-EFGH\n");
      expect(readSecretFile(file)).toBe("ABCD-EFGH\n");
      expect(isProtectedFile(file)).toBe(false);
      if (process.platform !== "win32") expect(fs.statSync(file).mode & 0o077).toBe(0);
      expect(readSecretFile(path.join(dir, "no-existe.key"))).toBeNull();
    } finally {
      restore();
    }
  });

  it("con la protección de Windows el archivo no contiene la clave y no se abre en otra computadora", () => {
    const file = path.join(dir, "protegida.key");
    let restore = useProtector(fakeWindows("PC-SERVIDOR"));
    try {
      writeSecretFile(file, "CLAVE-SECRETA-1234");
      expect(fs.readFileSync(file, "utf8")).not.toContain("CLAVE-SECRETA-1234");
      expect(isProtectedFile(file)).toBe(true);
      expect(readSecretFile(file)).toBe("CLAVE-SECRETA-1234");
    } finally {
      restore();
    }
    restore = useProtector(fakeWindows("PC-DEL-LADRON"));
    try {
      expect(() => readSecretFile(file)).toThrow(/otro equipo/);
    } finally {
      restore();
    }
  });

  it("una clave guardada sin protección por una versión anterior se protege al leerla", () => {
    const file = path.join(dir, "vieja.key");
    fs.writeFileSync(file, "VIEJA-CLAVE\n");
    const restore = useProtector(fakeWindows("PC-SERVIDOR"));
    try {
      expect(readSecretFile(file)).toBe("VIEJA-CLAVE\n");
      expect(isProtectedFile(file)).toBe(true);
      expect(fs.readFileSync(file, "utf8")).not.toContain("VIEJA-CLAVE");
      expect(readSecretFile(file)).toBe("VIEJA-CLAVE\n");
    } finally {
      restore();
    }
  });

  it("la clave de respaldo y las de la conexión cifrada se guardan protegidas", async () => {
    const data = path.join(dir, "datos");
    const restore = useProtector(fakeWindows("PC-SERVIDOR"));
    try {
      const { key, created } = ensureBackupKey(data);
      expect(created).toBe(true);
      expect(fs.readFileSync(path.join(data, "backup.key"), "utf8")).not.toContain(key);
      expect(readBackupKey(data)).toBe(key);
      expect(ensureBackupKey(data)).toEqual({ key, created: false });

      const tls = await ensureTls(data, { names: ["localhost"], ips: ["127.0.0.1"] });
      for (const name of ["autoridad.clave.pem", "servidor.clave.pem"]) {
        expect(fs.readFileSync(path.join(data, "tls", name), "utf8")).not.toContain("PRIVATE KEY");
      }
      expect(tls.keyPem).toContain("PRIVATE KEY");
      // Al volver a arrancar se reutiliza todo: nada se regenera.
      expect((await ensureTls(data, { names: ["localhost"], ips: ["127.0.0.1"] })).certPem).toBe(tls.certPem);
    } finally {
      restore();
    }

    // La carpeta de datos copiada a otra computadora: las claves no se abren.
    const elsewhere = useProtector(fakeWindows("OTRA-PC"));
    try {
      expect(readBackupKey(data)).toBeNull();
    } finally {
      elsewhere();
    }
  });

  it.runIf(process.platform === "win32")("en Windows real, DPAPI protege y abre la clave", () => {
    expect(secretsProtection()).toBe("windows");
    const file = path.join(dir, "dpapi.key");
    writeSecretFile(file, "CLAVE-REAL-DE-WINDOWS\n");
    expect(isProtectedFile(file)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).not.toContain("CLAVE-REAL");
    // Sin caché: se abre de verdad con Windows.
    useProtector({ name: "archivo", protect: (b) => b, unprotect: (b) => b })();
    expect(readSecretFile(file)).toBe("CLAVE-REAL-DE-WINDOWS\n");
  });
});

describe("cifrado del disco", () => {
  it("interpreta la respuesta de BitLocker", () => {
    expect(parseBitLocker("volumen=On|FullyEncrypted")).toBe("protegido");
    expect(parseBitLocker("volumen=On|EncryptionInProgress")).toBe("en_proceso");
    expect(parseBitLocker("volumen=Off|FullyDecrypted\r\n")).toBe("sin_proteger");
    expect(parseBitLocker("propiedad=1")).toBe("protegido");
    expect(parseBitLocker("propiedad=3")).toBe("en_proceso");
    expect(parseBitLocker("propiedad=2")).toBe("sin_proteger");
    // Suspendido: la clave queda expuesta en el disco, así que no cuenta como protegido.
    expect(parseBitLocker("propiedad=5")).toBe("sin_proteger");
    expect(parseBitLocker("")).toBe("desconocido");
    expect(parseBitLocker(null)).toBe("desconocido");
    expect(parseBitLocker("propiedad=99")).toBe("desconocido");
  });

  it("interpreta la respuesta de FileVault", () => {
    expect(parseFileVault("FileVault is On.")).toBe("protegido");
    expect(parseFileVault("FileVault is Off.")).toBe("sin_proteger");
    expect(parseFileVault("Encryption in progress: Percent completed = 40")).toBe("en_proceso");
    expect(parseFileVault(null)).toBe("desconocido");
  });

  it("revisa la unidad donde están los datos", async () => {
    const asked: string[] = [];
    const windows = await diskProtection("D:\\NuHealth\\datos", "win32", async (_cmd, args) => {
      asked.push(args.at(-1) ?? "");
      return "volumen=On|FullyEncrypted";
    });
    expect(windows).toEqual({ state: "protegido", volume: "D:", tool: "BitLocker" });
    expect(asked[0]).toContain("-MountPoint 'D:'");
    expect(await diskProtection("\\\\servidor\\datos", "win32", async () => "volumen=On|x")).toMatchObject({ state: "desconocido" });
    expect(await diskProtection("/datos", "darwin", async () => "FileVault is Off.")).toEqual({ state: "sin_proteger", volume: null, tool: "FileVault" });
    expect(await diskProtection("/datos", "linux", async () => "lo que sea")).toEqual({ state: "desconocido", volume: null, tool: null });
    expect(await diskProtection("C:\\datos", "win32", async () => null)).toMatchObject({ state: "desconocido", volume: "C:" });
  });
});

describe("protección de los datos en la API", () => {
  it("la consulta administración; los demás roles no", async () => {
    const env = await makeEnv();
    try {
      const admin = await env.callerFor(await setupClinic(env));
      const status = await admin.system.protection();
      expect(["protegido", "en_proceso", "sin_proteger", "desconocido"]).toContain(status.disk.state);
      expect(["windows", "archivo"]).toContain(status.secrets);
      await admin.users.create({ fullName: "Rosa Recepción", username: "rosa", role: "recepcion", password: "ClaveSegura2026", specialty: "", professionalId: "" });
      const { token } = await (await env.callerFor()).auth.login({ username: "rosa", password: "ClaveSegura2026" });
      await expect((await env.callerFor(token)).system.protection()).rejects.toThrow(/no tiene permiso/);
    } finally {
      await env.close();
    }
  });
});
