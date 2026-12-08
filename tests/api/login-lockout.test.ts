import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import test from "node:test";
import { POST } from "../../lib/api/handlers/login";

const hash = bcrypt.hashSync("correct-horse", 4);
const SAVED = { ...process.env };

function setup(redis: "down" | "rejecting" | "unset") {
  process.env.AUTH_USERS = JSON.stringify([{ u: "indie", h: hash, role: "user", name: "Indie" }]);
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123456";
  process.env.VERCEL_ENV = "production";
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  if (redis === "unset") {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  } else {
    process.env.KV_REST_API_URL = "https://redis.invalid";
    process.env.KV_REST_API_TOKEN = "not-a-real-token";
  }
  globalThis.fetch = (async () => {
    if (redis === "down") throw new Error("connect ECONNREFUSED");
    return new Response(JSON.stringify({ error: "ERR max daily request limit exceeded" }), { status: 400 });
  }) as typeof fetch;
}

function attempt(password: string) {
  return POST(new Request("https://example.test/api/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: JSON.stringify({ username: "indie", password }),
  }));
}

test.afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in SAVED)) delete process.env[key];
  Object.assign(process.env, SAVED);
});

for (const mode of ["down", "rejecting"] as const) {
  test(`sign-in still checks the password when the attempt counter is ${mode}`, async () => {
    setup(mode);
    const logs: string[] = [];
    const original = console.error;
    console.error = (line: unknown) => { logs.push(String(line)); };
    try {
      const good = await attempt("correct-horse");
      assert.equal(good.status, 200);
      assert.match(good.headers.get("set-cookie") || "", /sites_session=/);
      const bad = await attempt("wrong");
      assert.equal(bad.status, 401);
    } finally {
      console.error = original;
    }
    assert.ok(logs.some((line) => line.includes('"event":"lockout_error"') && line.includes('"failOpen":true')));
    assert.ok(logs.every((line) => !line.includes("not-a-real-token")));
  });
}

test("a missing counter configuration still refuses sign-in on Vercel", async () => {
  setup("unset");
  const response = await attempt("correct-horse");
  assert.equal(response.status, 503);
});
