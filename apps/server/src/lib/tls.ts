import "reflect-metadata";
import { X509Certificate, createHash, randomBytes, webcrypto } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as x509 from "@peculiar/x509";
import { readSecretFile, writeSecretFile } from "./secrets";

/**
 * Conexión cifrada en la red local.
 *
 * Una clínica sin internet no puede pedir un certificado público, así que cada instalación crea su
 * propia autoridad certificadora (un archivo que se instala una vez en cada computadora o teléfono)
 * y con ella firma el certificado del servidor para las direcciones de la red local. El certificado
 * del servidor se renueva solo cuando está por vencer o cuando cambian las direcciones del equipo.
 */

x509.cryptoProvider.set(webcrypto as never);

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" } as const;
const DAY = 86_400_000;
/** La autoridad dura diez años: es lo que se instala en los equipos y no conviene repetirlo. */
const CA_DAYS = 3650;
/** Los teléfonos rechazan certificados de servidor de más de 398 días. */
const SERVER_DAYS = 390;
/** Se renueva con este margen antes de vencer. */
const RENEW_BEFORE_DAYS = 30;

export interface TlsHosts {
  names: string[];
  ips: string[];
}

export interface TlsMaterial {
  /** Certificado de la autoridad de la clínica: lo que se instala en cada equipo. */
  caPem: string;
  /** Certificado del servidor seguido del de la autoridad. */
  certPem: string;
  keyPem: string;
  /** Huella SHA-256 de la autoridad, para comprobar que el archivo instalado es el correcto. */
  fingerprint: string;
  /** Nombres y direcciones para los que vale el certificado del servidor. */
  hosts: string[];
  expiresAt: Date;
}

/** Nombres y direcciones por los que se llega a este equipo desde la red local. */
export function localHosts(): TlsHosts {
  const ips = Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((n) => !n.internal && (n.family === "IPv4" || !n.address.startsWith("fe80")))
    .map((n) => n.address);
  const hostname = os.hostname().toLowerCase();
  const names = ["localhost", ...(hostname && /^[a-z0-9.-]+$/.test(hostname) ? [hostname, `${hostname}.local`] : [])];
  return { names: [...new Set(names)], ips: [...new Set(["127.0.0.1", "::1", ...ips])] };
}

const serial = () => {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0]! & 0x7f) | 0x01; // positivo y sin ceros a la izquierda
  return bytes.toString("hex");
};

async function exportKey(key: webcrypto.CryptoKey): Promise<string> {
  const der = Buffer.from(await webcrypto.subtle.exportKey("pkcs8", key as never));
  return `-----BEGIN PRIVATE KEY-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
}

async function importKey(pem: string): Promise<webcrypto.CryptoKey> {
  const der = Buffer.from(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""), "base64");
  return webcrypto.subtle.importKey("pkcs8", der, ALGORITHM, true, ["sign"]);
}

/** Clave privada guardada, o null si falta o si la protegió otra computadora (carpeta de datos copiada). */
function readKey(file: string): string | null {
  try {
    return readSecretFile(file);
  } catch {
    return null;
  }
}

async function createAuthority(label: string, now: Date) {
  const keys = await webcrypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial(),
    name: [{ CN: [`NuHealth · ${label}`] }, { O: ["NuHealth"] }],
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + CA_DAYS * DAY),
    signingAlgorithm: ALGORITHM,
    keys: keys as never,
    extensions: [
      new x509.BasicConstraintsExtension(true, 0, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey as never),
    ],
  });
  return { certPem: cert.toString("pem") + "\n", keyPem: await exportKey(keys.privateKey as never) };
}

async function issueServer(caPem: string, caKeyPem: string, hosts: TlsHosts, now: Date) {
  const ca = new x509.X509Certificate(caPem);
  const keys = await webcrypto.subtle.generateKey(ALGORITHM, true, ["sign", "verify"]);
  const cert = await x509.X509CertificateGenerator.create({
    serialNumber: serial(),
    subject: [{ CN: ["Servidor NuHealth"] }, { O: ["NuHealth"] }],
    issuer: ca.subject,
    notBefore: new Date(now.getTime() - DAY),
    notAfter: new Date(now.getTime() + SERVER_DAYS * DAY),
    signingAlgorithm: ALGORITHM,
    publicKey: keys.publicKey as never,
    signingKey: (await importKey(caKeyPem)) as never,
    extensions: [
      new x509.BasicConstraintsExtension(false, undefined, true),
      new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
      new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth]),
      new x509.SubjectAlternativeNameExtension([
        ...hosts.names.map((value) => ({ type: "dns" as const, value })),
        ...hosts.ips.map((value) => ({ type: "ip" as const, value })),
      ]),
      await x509.SubjectKeyIdentifierExtension.create(keys.publicKey as never),
      await x509.AuthorityKeyIdentifierExtension.create(ca, false),
    ],
  });
  return { certPem: cert.toString("pem") + "\n", keyPem: await exportKey(keys.privateKey as never) };
}

/** Nombres y direcciones de un certificado, normalizados para comparar. */
export function certificateHosts(pem: string): string[] {
  const alt = new X509Certificate(pem).subjectAltName ?? "";
  return alt
    .split(",")
    .map((part) => part.trim().replace(/^(DNS|IP Address):/, ""))
    .filter(Boolean)
    .map(normalizeHost)
    .sort();
}

/** "0:0:0:0:0:0:0:1" y "::1" son la misma dirección. */
function normalizeHost(host: string): string {
  if (net.isIPv6(host)) {
    try {
      return new URL(`http://[${host}]`).hostname.slice(1, -1);
    } catch {
      return host.toLowerCase();
    }
  }
  return host.toLowerCase();
}

export function fingerprintOf(pem: string): string {
  const der = Buffer.from(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""), "base64");
  return createHash("sha256").update(der).digest("hex").toUpperCase().match(/.{2}/g)!.join(":");
}

/**
 * Deja listos la autoridad y el certificado del servidor en `<datos>/tls`, creando lo que falte.
 * La autoridad nunca se reemplaza sola (habría que reinstalarla en todos los equipos); el
 * certificado del servidor sí, cuando está por vencer o cuando no cubre alguna dirección actual.
 */
export async function ensureTls(dataDir: string, hosts: TlsHosts = localHosts(), label = "clínica", now = new Date()): Promise<TlsMaterial> {
  const dir = path.join(dataDir, "tls");
  mkdirSync(dir, { recursive: true });
  const file = (name: string) => path.join(dir, name);

  if (!existsSync(file("autoridad.pem")) || !readKey(file("autoridad.clave.pem"))) {
    const authority = await createAuthority(label, now);
    writeSecretFile(file("autoridad.clave.pem"), authority.keyPem);
    writeFileSync(file("autoridad.pem"), authority.certPem);
  }
  const caPem = readFileSync(file("autoridad.pem"), "utf8");

  const wanted = [...hosts.names, ...hosts.ips].map(normalizeHost).sort();
  let reissue = !existsSync(file("servidor.pem")) || !readKey(file("servidor.clave.pem"));
  if (!reissue) {
    try {
      const current = readFileSync(file("servidor.pem"), "utf8");
      const cert = new X509Certificate(current);
      const covered = new Set(certificateHosts(current));
      reissue =
        new Date(cert.validTo).getTime() - now.getTime() < RENEW_BEFORE_DAYS * DAY ||
        wanted.some((host) => !covered.has(host)) ||
        !cert.checkIssued(new X509Certificate(caPem));
    } catch {
      reissue = true;
    }
  }
  if (reissue) {
    const server = await issueServer(caPem, readKey(file("autoridad.clave.pem"))!, hosts, now);
    writeSecretFile(file("servidor.clave.pem"), server.keyPem);
    writeFileSync(file("servidor.pem"), server.certPem);
  }

  const certPem = readFileSync(file("servidor.pem"), "utf8");
  return {
    caPem,
    certPem: certPem + caPem,
    keyPem: readKey(file("servidor.clave.pem"))!,
    fingerprint: fingerprintOf(caPem),
    hosts: certificateHosts(certPem),
    expiresAt: new Date(new X509Certificate(certPem).validTo),
  };
}
