import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256 } from "./security";

/**
 * Segundo factor con códigos de 30 segundos (TOTP, RFC 6238): el mismo estándar que usan Google
 * Authenticator, Microsoft Authenticator, Authy y los demás. La app del teléfono y el servidor
 * comparten un secreto; con él y la hora, ambos calculan el mismo código de 6 dígitos sin
 * necesidad de internet.
 */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_SECONDS = 30;
const DIGITS = 6;

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of text.toUpperCase().replace(/[^A-Z2-7]/g, "")) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Secreto nuevo de 160 bits, en el formato que leen las apps de autenticación. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export const totpStep = (at: Date = new Date()) => Math.floor(at.getTime() / 1000 / STEP_SECONDS);

/** Código de 6 dígitos para un paso de tiempo dado. */
export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const number = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) | (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(number % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * Comprueba un código. Acepta el paso actual y los dos vecinos (el reloj del teléfono y el del
 * servidor nunca coinciden al segundo) y rechaza un código ya usado: `lastStep` es el último
 * paso aceptado. Devuelve el paso que coincidió, o null.
 */
export function verifyTotp(secret: string, code: string, at: Date = new Date(), lastStep: number | null = null): number | null {
  const given = code.replace(/\D/g, "");
  if (given.length !== DIGITS) return null;
  const now = totpStep(at);
  for (const step of [now, now - 1, now + 1]) {
    if (lastStep !== null && step <= lastStep) continue;
    const expected = totpCode(secret, step);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(given))) return step;
  }
  return null;
}

/** Dirección que se codifica en el código QR para agregar la cuenta a la app del teléfono. */
export function otpauthUri(secret: string, username: string, clinic: string): string {
  const issuer = `NuHealth ${clinic}`.trim();
  const label = encodeURIComponent(`${issuer}:${username}`);
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const cleanRecovery = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** Códigos de un solo uso para entrar si se pierde el teléfono. Se guardan solo sus hashes. */
export function newRecoveryCodes(count = 8): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: count }, () => {
    const bytes = randomBytes(10);
    const raw = Array.from(bytes, (b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join("");
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  return { codes, hashes: codes.map((code) => sha256(cleanRecovery(code))) };
}

export const looksLikeRecoveryCode = (code: string) => cleanRecovery(code).length === 10 && /[A-Z]/.test(cleanRecovery(code));

/** Si el código de recuperación es válido devuelve la lista sin él (ya quedó gastado); si no, null. */
export function spendRecoveryCode(hashes: string[], code: string): string[] | null {
  const hash = sha256(cleanRecovery(code));
  return hashes.includes(hash) ? hashes.filter((h) => h !== hash) : null;
}
