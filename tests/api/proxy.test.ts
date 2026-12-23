import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GET as spaceReview } from "../../lib/api/handlers/cron/space-review";
import test from "node:test";
import { NextRequest } from "next/server";
import { proxy } from "../../proxy";
import { POST as deskResearch } from "../../lib/api/handlers/acquisition/depot-desk";
import { signSession } from "../../lib/session";

function call(path: string, headers?: HeadersInit) {
  return proxy(new NextRequest(`http://local${path}`, { method: "POST", headers }));
}

test("both workspaces accept registered accounts and reject stale sessions after account removal", async t => {
  const saved = { AUTH_SECRET: process.env.AUTH_SECRET, AUTH_USERS: process.env.AUTH_USERS };
  t.after(() => {
    for (const [key,value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  process.env.AUTH_SECRET = "local-auth-fixture";
  for (const role of ["acquisition", "user"]) {
    process.env.AUTH_USERS = JSON.stringify([{ u:"fixture", h:"$2b$04$abcdefghijklmnopqrstuu", role, actionRole:"viewer" }]);
    const headers = { cookie:`sites_session=${await signSession("fixture")}` };
    for (const path of ["/", "/acquisition", "/api/acquisition", "/api/data/sites", "/api/data/selection-review?format=shared-csv"]) {
      assert.equal((await call(path, headers)).headers.get("x-middleware-next"), "1", path);
    }
    process.env.AUTH_USERS = "[]";
    for (const path of ["/api/acquisition", "/api/data/sites", "/api/data/selection-review?format=shared-csv"]) {
      assert.equal((await call(path, headers)).status, 401, path);
      assert.equal((await call(path)).status, 401, path);
    }
    for (const path of ["/", "/acquisition"]) {
      const res = await call(path, headers);
      assert.equal(res.status, 307, path);
      assert.equal(new URL(res.headers.get("location")!).pathname, "/login");
    }
  }
});

test("a bearer on /api/changes reaches the handler and other routes stay closed", async () => {
  const passed = await call("/api/changes", { authorization: "Bearer present" });
  assert.equal(passed.headers.get("x-middleware-next"), "1");
  assert.equal(passed.status, 200);
  assert.equal(passed.headers.get("cache-control"), "private, no-store");
  assert.equal(passed.headers.get("x-robots-tag"), "noindex, nofollow");

  const lower = await call("/api/changes?unused=1", { authorization: "bEaReR present" });
  assert.equal(lower.headers.get("x-middleware-next"), "1");
  assert.equal(lower.status, 200);

  const padded = await call("/api/changes", { authorization: "  Bearer present" });
  assert.equal(padded.headers.get("x-middleware-next"), "1");

  const missing = await call("/api/changes");
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("x-middleware-next"), null);
  assert.deepEqual(await missing.json(), { error: "Unauthorized" });

  const basic = await call("/api/changes", { authorization: "Basic present" });
  assert.equal(basic.status, 401);
  assert.deepEqual(await basic.json(), { error: "Unauthorized" });

  const noSpace = await call("/api/changes", { authorization: "Bearer" });
  assert.equal(noSpace.status, 401);

  const nested = await call("/api/changes/extra", { authorization: "Bearer present" });
  assert.equal(nested.status, 401);

  const sites = await call("/api/data/sites", { authorization: "Bearer present" });
  assert.equal(sites.status, 401);
  assert.deepEqual(await sites.json(), { error: "Unauthorized" });

  const page = await proxy(new NextRequest("http://local/map"));
  assert.equal(page.status, 307);
  assert.equal(new URL(page.headers.get("location") || "http://local/").pathname, "/login");
});

test("a bearer on the cron paths reaches the handler and other routes stay closed", async () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as {crons: {path: string}[]};
  const paths = new Set([...config.crons.map(job => job.path), "/api/alerts/flush", "/api/data/revalidate"]);
  for (const path of paths) {
    const passed = await call(path, { authorization: "Bearer present" });
    assert.equal(passed.headers.get("x-middleware-next"), "1", path);
    assert.equal(passed.status, 200, path);
    assert.equal(passed.headers.get("cache-control"), "private, no-store", path);
    assert.equal(passed.headers.get("x-robots-tag"), "noindex, nofollow", path);

    const open = await call(path);
    assert.equal(open.status, 401, path);
    assert.equal(open.headers.get("x-middleware-next"), null, path);
    assert.deepEqual(await open.json(), { error: "Unauthorized" });

    const basic = await call(path, { authorization: "Basic present" });
    assert.equal(basic.status, 401, path);
  }

  const lower = await call("/api/alerts/flush", { authorization: "bEaReR present" });
  assert.equal(lower.headers.get("x-middleware-next"), "1");

  const digest = await proxy(new NextRequest("http://local/api/alerts/digest", {
    method: "GET",
    headers: { authorization: "Bearer present" },
  }));
  assert.equal(digest.headers.get("x-middleware-next"), "1");
  assert.equal(digest.status, 200);

  const preferences = await call("/api/alerts/preferences", { authorization: "Bearer present" });
  assert.equal(preferences.status, 401);
  const sample = await call("/api/alerts/test", { authorization: "Bearer present" });
  assert.equal(sample.status, 401);
  const nestedFlush = await call("/api/alerts/flush/now", { authorization: "Bearer present" });
  assert.equal(nestedFlush.status, 401);
  const nestedCron = await call("/api/cron/workbook-sync/now", { authorization: "Bearer present" });
  assert.equal(nestedCron.status, 401);
  const nestedRefresh = await call("/api/data/revalidate/extra", { authorization: "Bearer present" });
  assert.equal(nestedRefresh.status, 401);
  const sites = await call("/api/data/sites");
  assert.equal(sites.status, 401);
  assert.deepEqual(await sites.json(), { error: "Unauthorized" });
});

test("a session cookie still opens the API and a bearer is not required", async () => {
  const saved = { secret: process.env.AUTH_SECRET, users: process.env.AUTH_USERS };
  process.env.AUTH_SECRET = "test-secret";
  process.env.AUTH_USERS = JSON.stringify([{ u: "jaideep", h: "$2b$04$abcdefghijklmnopqrstuu", role: "user" }]);
  try {
    const token = await signSession("jaideep");
    const session = await call("/api/changes", { cookie: `sites_session=${token}` });
    assert.equal(session.headers.get("x-middleware-next"), "1");
    assert.equal(session.status, 200);
    assert.equal(session.headers.get("x-robots-tag"), "noindex, nofollow");

    const read = await proxy(new NextRequest("http://local/api/data/sites", { headers: { cookie: `sites_session=${token}` } }));
    assert.equal(read.headers.get("x-middleware-next"), "1");
    assert.equal(read.status, 200);

    const stranger = await call("/api/data/sites", { cookie: "sites_session=not-a-session" });
    assert.equal(stranger.status, 401);
  } finally {
    if (saved.secret === undefined) delete process.env.AUTH_SECRET;
    else process.env.AUTH_SECRET = saved.secret;
    if (saved.users === undefined) delete process.env.AUTH_USERS;
    else process.env.AUTH_USERS = saved.users;
  }
});

test("the scheduled space review still validates the shared secret inside its handler", async () => {
  const savedSecret = process.env.CRON_SECRET, savedEnv = process.env.VERCEL_ENV;
  const route = "http://local/api/cron/space-review";
  process.env.CRON_SECRET = "example-scheduled-job";
  process.env.VERCEL_ENV = "preview";
  try {
    assert.equal((await spaceReview(new Request(route))).status, 401);
    assert.equal((await spaceReview(new Request(route, {headers:{authorization:"Bearer invalid"}}))).status, 401);
    // Valid authentication reaches the independent production-only guard without starting the worker.
    const valid = await spaceReview(new Request(route, {headers:{authorization:"Bearer example-scheduled-job"}}));
    assert.equal(valid.status, 403);
    assert.match((await valid.json()).error, /only in production/);
  } finally {
    if (savedSecret === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = savedSecret;
    if (savedEnv === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = savedEnv;
  }
});

test("the desk import bearer reaches its own source-custodian and release checks", async t => {
  const path = "/api/acquisition/depot-desk-research";
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { authorization: "Basic unsupported" })).status, 401);
  const unauthorized = { authorization: "Bearer synthetic-unknown" };
  assert.equal((await call(path, unauthorized)).headers.get("x-middleware-next"), "1");
  assert.equal((await deskResearch(new Request("http://local"+path, {method:"POST",headers:unauthorized}))).status, 403);
  const prior = process.env.ACQUISITION_IMPORT_TOKEN_SHA256;
  process.env.ACQUISITION_IMPORT_TOKEN_SHA256 = (await import("node:crypto")).createHash("sha256").update("synthetic-desk-custodian").digest("hex");
  t.after(()=>{if(prior===undefined) delete process.env.ACQUISITION_IMPORT_TOKEN_SHA256; else process.env.ACQUISITION_IMPORT_TOKEN_SHA256=prior;});
  const headers={authorization:"Bearer synthetic-desk-custodian"};
  assert.equal((await deskResearch(new Request("http://local"+path, {method:"POST",headers}))).status, 409);
  assert.equal((await call(path+"/other", headers)).status, 401);
});

test("tracker sign-in returns only to the fixed workspace",async()=>{
  const login=await proxy(new NextRequest("http://local/tracker?return=https://invalid.test/"));
  assert.equal(login.headers.get("location"),"http://local/login?return=tracker");
  const denied=await proxy(new NextRequest("http://local/api/acquisition/tracker"));
  assert.equal(denied.status,401);
});
