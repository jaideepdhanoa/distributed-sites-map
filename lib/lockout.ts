import { isolatedKey } from "@/lib/preview/safety";

const WINDOW = 60 * 15;

type RedisConfig = { url: string; token: string };

export function redisConfig(): RedisConfig | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/$/, ""), token };
}

export function lockoutRequired(): boolean {
  return Boolean(process.env.VERCEL_ENV);
}

async function command(parts: (string | number)[]): Promise<unknown> {
  const cfg = redisConfig();
  if (!cfg) throw new Error("lockout store is not configured");
  const response = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(parts),
    cache: "no-store",
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    throw new Error(`lockout store rejected the command (HTTP ${response.status}) ${detail}`.trim());
  }
  const payload = (await response.json()) as { result?: unknown };
  return payload.result;
}

export async function lockStatus(bucket: string): Promise<"open" | "locked" | "unconfigured"> {
  if (!redisConfig()) return lockoutRequired() ? "unconfigured" : "open";
  const locked = await command(["GET", isolatedKey(`sites:lock:${bucket}`)]);
  return locked ? "locked" : "open";
}

export async function recordFailure(bucket: string, limit: number): Promise<void> {
  if (!redisConfig()) return;
  const key = isolatedKey(`sites:fail:${bucket}`);
  const count = Number(await command(["INCR", key]));
  if (count === 1) await command(["EXPIRE", key, WINDOW]);
  if (count >= limit) await command(["SET", isolatedKey(`sites:lock:${bucket}`), "1", "EX", WINDOW]);
}

export async function clearFailures(bucket: string): Promise<void> {
  if (!redisConfig()) return;
  await command(["DEL", isolatedKey(`sites:fail:${bucket}`)]);
}

/** A short, secret-free reason for the logs when the lockout store fails. */
export function lockoutFailure(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 300);
}
