import type { DocType } from "@nuhealth/shared";

const LOCALE = "es-VE";

export function fullName(person: { firstName: string; lastName: string }): string {
  return `${person.firstName} ${person.lastName}`;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (first + last).toUpperCase();
}

/** Iniciales de una persona con nombres y apellidos separados: primer nombre + primer apellido. */
export function personInitials(person: { firstName: string; lastName: string }): string {
  return ((person.firstName.trim()[0] ?? "") + (person.lastName.trim()[0] ?? "")).toUpperCase();
}

/** Número de historia con ceros a la izquierda: 12 → "000012". */
export function recordNo(n: number): string {
  return String(n).padStart(6, "0");
}

/** Documento con separadores: ("V", "12345678") → "V-12.345.678". */
export function formatDoc(type: DocType, number: string | null): string {
  if (type === "SD" || !number) return "Sin documento";
  const pretty = /^\d+$/.test(number) ? Number(number).toLocaleString("de-DE") : number;
  return type === "P" ? `Pasaporte ${pretty}` : `${type}-${pretty}`;
}

/** Edad a partir de una fecha AAAA-MM-DD: "34 años", "8 meses", "12 días". */
export function age(birthDate: string | null): string | null {
  if (!birthDate) return null;
  const [y, m, d] = birthDate.split("-").map(Number);
  if (!y || !m || !d) return null;
  const now = new Date();
  let years = now.getFullYear() - y;
  let months = now.getMonth() + 1 - m;
  if (now.getDate() < d) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years >= 2) return `${years} años`;
  if (years === 1) return "1 año";
  if (months >= 2) return `${months} meses`;
  if (months === 1) return "1 mes";
  const days = Math.max(0, Math.floor((now.getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000));
  return days === 1 ? "1 día" : `${days} días`;
}

/** Fecha AAAA-MM-DD → "14 may 1990", sin corrimientos por zona horaria. */
export function formatDay(isoDay: string | null): string | null {
  if (!isoDay) return null;
  const [y, m, d] = isoDay.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d).toLocaleDateString(LOCALE, { day: "numeric", month: "short", year: "numeric" });
}

export function formatDateTime(date: Date): string {
  return date.toLocaleString(LOCALE, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function formatLongDate(date: Date): string {
  const text = date.toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "hace 5 min", "hace 3 h", o la fecha si pasó más de un día. */
export function timeAgo(date: Date): string {
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "ahora";
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `hace ${hours} h`;
  return formatDateTime(date);
}

export function greeting(now = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return "Buenos días";
  if (hour < 19) return "Buenas tardes";
  return "Buenas noches";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Copia un texto al portapapeles. Devuelve true si lo logró.
 * En la red local (sin HTTPS) el portapapeles moderno no está disponible, así que hay un respaldo.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** Hora en formato de 24 horas: "09:30". */
export function formatTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}
