/**
 * Freno a quien adivina contraseñas, por equipo y no por cuenta.
 *
 * Antes, cinco intentos fallidos bloqueaban la cuenta entera: cualquiera en la red podía dejar
 * al administrador sin entrar con solo escribir mal su clave. Ahora los intentos se cuentan por
 * equipo (dirección de red):
 *   - 5 fallos de un equipo contra un usuario: ese equipo no puede probar con ese usuario por 15 minutos;
 *   - 20 fallos de un equipo contra cualquier usuario: ese equipo queda fuera 15 minutos.
 * Los demás equipos siguen entrando. La cuenta completa solo se bloquea ante un ataque desde
 * muchos equipos a la vez, y aun así se puede entrar desde la propia computadora del servidor.
 */
const WINDOW_MS = 15 * 60_000;
export const PAIR_LIMIT = 5;
export const DEVICE_LIMIT = 20;

export class LoginThrottle {
  private readonly failures = new Map<string, number[]>();

  private recent(key: string, now: number): number[] {
    const list = (this.failures.get(key) ?? []).filter((at) => now - at < WINDOW_MS);
    if (list.length) this.failures.set(key, list);
    else this.failures.delete(key);
    return list;
  }

  /** Minutos que faltan para que ese equipo pueda volver a intentar con ese usuario; 0 si puede ya. */
  blockedMinutes(device: string, username: string, now = Date.now()): number {
    const waits = [
      { list: this.recent(`par|${device}|${username}`, now), limit: PAIR_LIMIT },
      { list: this.recent(`equipo|${device}`, now), limit: DEVICE_LIMIT },
    ]
      .filter(({ list, limit }) => list.length >= limit)
      .map(({ list, limit }) => list[list.length - limit]! + WINDOW_MS - now);
    return waits.length ? Math.max(1, Math.ceil(Math.max(...waits) / 60_000)) : 0;
  }

  /** Anota un intento fallido. Devuelve true si con este el equipo quedó bloqueado. */
  fail(device: string, username: string, now = Date.now()): boolean {
    for (const key of [`par|${device}|${username}`, `equipo|${device}`]) {
      this.failures.set(key, [...this.recent(key, now), now]);
    }
    // Para que la memoria no crezca sin límite bajo un ataque con direcciones inventadas.
    if (this.failures.size > 20_000) {
      for (const key of this.failures.keys()) {
        this.recent(key, now);
        if (this.failures.size <= 10_000) break;
      }
    }
    return this.blockedMinutes(device, username, now) > 0;
  }

  /** Un inicio de sesión correcto limpia los fallos de ese equipo con ese usuario. */
  succeed(device: string, username: string): void {
    this.failures.delete(`par|${device}|${username}`);
  }
}

const perDatabase = new WeakMap<object, LoginThrottle>();

/** Un contador por base de datos abierta (en producción hay una sola). */
export function throttleFor(database: object): LoginThrottle {
  let throttle = perDatabase.get(database);
  if (!throttle) perDatabase.set(database, (throttle = new LoginThrottle()));
  return throttle;
}
