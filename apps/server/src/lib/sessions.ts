import { eq } from "drizzle-orm";
import type { Role } from "@nuhealth/shared";
import type { Config } from "../config";
import type { Db, Executor } from "../db/client";
import { sessions, users } from "../db/schema";
import { newToken, sha256 } from "./security";

export interface SessionUser {
  id: string;
  username: string;
  fullName: string;
  role: Role;
}

/** Crea una sesión y devuelve el token. En la base solo se guarda su hash. */
export async function createSession(exec: Executor, config: Config, userId: string): Promise<string> {
  const token = newToken();
  const now = new Date();
  await exec.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + config.sessionMaxHours * 3_600_000),
  });
  return token;
}

export async function resolveSession(
  db: Db,
  config: Config,
  token: string,
): Promise<{ user: SessionUser; sessionId: string } | null> {
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, sha256(token)))
    .limit(1);
  if (!row) return null;

  const now = Date.now();
  const idleMs = config.sessionIdleMinutes * 60_000;
  const expired = row.session.expiresAt.getTime() <= now || now - row.session.lastSeenAt.getTime() > idleMs;
  if (expired || !row.user.active) {
    await db.delete(sessions).where(eq(sessions.id, row.session.id));
    return null;
  }
  if (now - row.session.lastSeenAt.getTime() > 30_000) {
    await db.update(sessions).set({ lastSeenAt: new Date(now) }).where(eq(sessions.id, row.session.id));
  }
  return {
    sessionId: row.session.id,
    user: {
      id: row.user.id,
      username: row.user.username,
      fullName: row.user.fullName,
      role: row.user.role,
    },
  };
}
