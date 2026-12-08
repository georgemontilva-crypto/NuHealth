import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { certificateHosts, ensureTls } from "../src/lib/tls";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nuhealth-tls-"));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const HOSTS = { names: ["localhost", "recepcion-pc"], ips: ["127.0.0.1", "::1", "192.168.1.20"] };
const DAY = 86_400_000;

function get(port: number, options: https.RequestOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    https
      .get({ host: "127.0.0.1", port, path: "/", ...options }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve(body));
      })
      .on("error", reject);
  });
}

describe("conexión cifrada en la red local", () => {
  it("crea la autoridad de la clínica y un certificado de servidor para las direcciones de la red", async () => {
    const tls = await ensureTls(dir, HOSTS, "Clínica Demo");
    const ca = new X509Certificate(tls.caPem);
    const server = new X509Certificate(tls.certPem);
    expect(ca.ca).toBe(true);
    expect(ca.subject).toContain("NuHealth · Clínica Demo");
    expect(server.ca).toBe(false);
    expect(server.checkIssued(ca)).toBe(true);
    expect(server.verify(ca.publicKey)).toBe(true);
    expect(tls.hosts).toEqual(["127.0.0.1", "192.168.1.20", "::1", "localhost", "recepcion-pc"]);
    expect(server.checkIP("192.168.1.20")).toBe("192.168.1.20");
    expect(server.checkHost("recepcion-pc")).toBe("recepcion-pc");
    expect(server.checkIP("192.168.1.99")).toBeUndefined();
    // Los teléfonos rechazan certificados de servidor de más de 398 días.
    expect(new Date(server.validTo).getTime() - Date.now()).toBeLessThan(398 * DAY);
    expect(tls.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it("un equipo con la autoridad instalada confía en el servidor; uno sin ella, no", async () => {
    const tls = await ensureTls(dir, HOSTS);
    const server = https.createServer({ key: tls.keyPem, cert: tls.certPem }, (_req, res) => res.end("hola")).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      expect(await get(port, { ca: tls.caPem })).toBe("hola");
      await expect(get(port, {})).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it("conserva la autoridad y el certificado entre arranques", async () => {
    const first = await ensureTls(dir, HOSTS);
    const second = await ensureTls(dir, HOSTS);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.certPem).toBe(first.certPem);
  });

  it("vuelve a emitir el certificado del servidor si cambia la dirección o está por vencer, sin tocar la autoridad", async () => {
    const first = await ensureTls(dir, HOSTS);
    const moved = await ensureTls(dir, { ...HOSTS, ips: ["127.0.0.1", "::1", "10.0.0.7"] });
    expect(moved.fingerprint).toBe(first.fingerprint);
    expect(moved.certPem).not.toBe(first.certPem);
    expect(certificateHosts(moved.certPem)).toContain("10.0.0.7");

    const later = new Date(Date.now() + 370 * DAY);
    const renewed = await ensureTls(dir, { ...HOSTS, ips: ["127.0.0.1", "::1", "10.0.0.7"] }, "clínica", later);
    expect(renewed.fingerprint).toBe(first.fingerprint);
    expect(renewed.expiresAt.getTime()).toBeGreaterThan(moved.expiresAt.getTime());
  });

  it("guarda las claves privadas sin acceso para otros usuarios del equipo", () => {
    if (process.platform === "win32") return;
    for (const name of ["autoridad.clave.pem", "servidor.clave.pem"]) {
      expect(fs.statSync(path.join(dir, "tls", name)).mode & 0o077).toBe(0);
    }
  });
});
