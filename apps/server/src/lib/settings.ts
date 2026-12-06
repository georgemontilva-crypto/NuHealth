import { eq } from "drizzle-orm";
import type { Executor } from "../db/client";
import { settings } from "../db/schema";

export async function getSetting<T>(exec: Executor, key: string): Promise<T | null> {
  const [row] = await exec.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).limit(1);
  return row ? (row.value as T) : null;
}

export async function setSetting(exec: Executor, key: string, value: unknown): Promise<void> {
  const now = new Date();
  await exec
    .insert(settings)
    .values({ key, value, updatedAt: now })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: now } });
}
