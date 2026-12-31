import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { NextRequest } from "next/server";
import { allowHeader, apiRoutes, dispatch } from "../../lib/api/dispatch.ts";
import * as askHandler from "../../lib/api/handlers/ask.ts";
import * as askStatus from "../../lib/api/handlers/ask-status.ts";
import * as recommendations from "../../lib/api/handlers/actions/recommendations.ts";
import * as recommendationsDismiss from "../../lib/api/handlers/actions/recommendations-dismiss.ts";

const expected = [
  "GET /api/acquisition",
  "GET /api/acquisition/detail",
  "GET /api/acquisition/depot-documents",
  "GET /api/acquisition/depot-document-page",
  "GET /api/acquisition/depot-document-enrollment",
  "POST /api/acquisition/depot-document-enrollment",
  "POST /api/acquisition/depot-desk-research",
  "GET /api/acquisition/depot-document-jobs",
  "POST /api/acquisition/depot-document-jobs",
  "GET /api/acquisition/property-link",
  "POST /api/acquisition/property-link",
  "GET /api/acquisition/project-readings",
  "POST /api/acquisition/project-readings",
  "GET /api/acquisition/property-evidence",
  "GET /api/acquisition/property-research",
  "GET /api/acquisition/location",
  "POST /api/acquisition/location",
  "GET /api/acquisition/map",
  "GET /api/acquisition/property-search",
  "GET /api/acquisition/verification",
  "POST /api/acquisition/verification",
  "GET /api/property-photos",
  "POST /api/property-photos",
  "GET /api/acquisition/photos",
  "POST /api/acquisition/photos",
  "GET /api/cron/acquisition-location",
  "GET /api/cron/property-research",
  "GET /api/acquisition/publication",
  "POST /api/acquisition/publication",
  "GET /api/acquisition/import",
  "POST /api/acquisition/import",
  "POST /api/acquisition/evidence",
  "POST /api/acquisition/decision",
  "GET /api/acquisition/tracker",
  "POST /api/acquisition/tracker",
  "GET /api/acquisition/capacity",
  "POST /api/acquisition/capacity",
  "GET /api/acquisition/cases",
  "POST /api/acquisition/cases",
  "GET /api/acquisition/survey-revisions",
  "POST /api/acquisition/survey-revisions",
  "GET /api/acquisition/identity",
  "POST /api/acquisition/identity",
  "GET /api/acquisition/history",
  "GET /api/acquisition/rag-history",
  "GET /api/acquisition/report",
  "GET /api/actions/accounts",
  "GET /api/actions/audit",
  "POST /api/actions/exports",
  "POST /api/actions/notes/:id/reopen",
  "POST /api/actions/notes/:id/resolve",
  "PATCH /api/actions/notes/:id",
  "DELETE /api/actions/notes/:id",
  "GET /api/actions/notes",
  "POST /api/actions/notes",
  "GET /api/actions/status",
  "GET /api/actions/suggestions/export",
  "POST /api/actions/suggestions/:id/done",
  "POST /api/actions/suggestions/:id",
  "PATCH /api/actions/suggestions/:id",
  "GET /api/actions/suggestions",
  "POST /api/actions/suggestions",
  "POST /api/actions/recommendations/:id/dismiss",
  "GET /api/actions/recommendations",
  "DELETE /api/actions/views/:id",
  "GET /api/actions/views",
  "GET /api/actions/field-visits",
  "POST /api/actions/field-visits",
  "GET /api/actions/charging",
  "POST /api/actions/charging",
  "GET /api/loi",
  "POST /api/loi",
  "GET /api/actions/comparison-decision",
  "POST /api/actions/comparison-decision",
  "GET /api/actions/comparison-evidence",
  "POST /api/actions/comparison-evidence",
  "GET /api/actions/work",
  "POST /api/actions/views",
  "GET /api/alerts/digest",
  "GET /api/alerts/flush",
  "POST /api/alerts/flush",
  "GET /api/cron/alert-flush",
  "GET /api/cron/workbook-sync",
  "POST /api/cron/workbook-sync",
  "GET /api/alerts/preferences",
  "PUT /api/alerts/preferences",
  "POST /api/alerts/test",
  "POST /api/agent/inbox/ack",
  "POST /api/agent/inbox/:id/recommendation",
  "GET /api/agent/inbox",
  "GET /api/agent/search",
  "GET /api/agent/sites/:id",
  "GET /api/cron/space-review",
  "GET /api/cron/search",
  "GET /api/cron/agent-feed",
  "GET /api/cron/stale",
  "GET /api/search",
  "GET /api/ask/status",
  "POST /api/ask",
  "POST /api/changes",
  "GET /api/data/areas",
  "GET /api/data/deals",
  "GET /api/data/depots",
  "GET /api/data/financials/:id",
  "GET /api/data/comms",
  "GET /api/data/nda",
  "GET /api/data/open-loops",
  "GET /api/data/funnel",
  "GET /api/data/grid",
  "GET /api/data/parcels",
  "POST /api/data/revalidate",
  "GET /api/data/sites/:id",
  "GET /api/data/sites",
  "GET /api/data/selection-review",
  "GET /api/data/space-options",
  "POST /api/data/space-options",
  "GET /api/data/spaces",
  "GET /api/data/timeline/summary",
  "GET /api/data/timeline",
  "GET /api/data/unscreened",
  "GET /api/list/layout",
  "PUT /api/list/layout",
  "POST /api/login",
  "POST /api/logout",
  "GET /api/me",
  "POST /api/queue/flag",
  "GET /api/queue/follow",
  "POST /api/queue/follow",
  "POST /api/queue/mentions",
  "POST /api/queue/snooze",
  "GET /api/queue",
  "POST /api/queue",
];

function listed() {
  return apiRoutes.flatMap((route) => Object.keys(route.methods).map((method) => `${method} ${route.path}`));
}

test("the dispatcher preserves the API routes and leaves original snapshot photo bytes on their dedicated route", () => {
  assert.deepEqual(listed().sort(), [...expected].sort());
  assert.equal(apiRoutes.some((route) => route.path.startsWith("/api/data/photos")), false);
});

test("allow headers match a route file that exports only those methods", () => {
  assert.equal(allowHeader(["POST"]), "OPTIONS, POST");
  assert.equal(allowHeader(["GET"]), "GET, HEAD, OPTIONS");
  assert.equal(allowHeader(["GET", "POST"]), "GET, HEAD, OPTIONS, POST");
  assert.equal(allowHeader(["DELETE", "PATCH"]), "DELETE, OPTIONS, PATCH");
});

async function call(method: string, path: string) {
  const parts = path.split("/").filter(Boolean).slice(1);
  return dispatch(method, new NextRequest(`http://localhost${path}`), parts);
}

test("an unsupported method is an empty 405", async () => {
  const response = await call("GET", "/api/login");
  assert.equal(response.status, 405);
  assert.equal(await response.text(), "");
  assert.equal(response.headers.get("allow"), null);
});

test("options advertises the methods of that path", async () => {
  assert.equal((await call("OPTIONS", "/api/login")).headers.get("allow"), "OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/data/deals")).headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal((await call("OPTIONS", "/api/actions/notes")).headers.get("allow"), "GET, HEAD, OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/actions/notes/abc")).headers.get("allow"), "DELETE, OPTIONS, PATCH");
  assert.equal((await call("OPTIONS", "/api/actions/suggestions/export")).headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal((await call("OPTIONS", "/api/actions/suggestions/abc")).headers.get("allow"), "OPTIONS, PATCH, POST");
  assert.equal((await call("OPTIONS", "/api/alerts/flush")).headers.get("allow"), "GET, HEAD, OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/agent/inbox")).headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal((await call("OPTIONS", "/api/agent/inbox/ack")).headers.get("allow"), "OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/agent/inbox/inbox-row-1/recommendation")).headers.get("allow"), "OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/actions/recommendations")).headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal((await call("OPTIONS", "/api/actions/recommendations/rec-1/dismiss")).headers.get("allow"), "OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/ask")).headers.get("allow"), "OPTIONS, POST");
  assert.equal((await call("OPTIONS", "/api/ask/status")).headers.get("allow"), "GET, HEAD, OPTIONS");
  assert.equal((await call("OPTIONS", "/api/data/revalidate")).headers.get("allow"), "OPTIONS, POST");
});

test("the new agent and ask routes dispatch to their handlers", async () => {
  assert.equal((await call("GET", "/api/agent/inbox/ack")).status, 405);
  assert.equal((await call("POST", "/api/ask/status")).status, 405);
  assert.equal((await call("GET", "/api/ask")).status, 405);
  const previous = process.env.AGENT_INBOX_SECRET;
  delete process.env.AGENT_INBOX_SECRET;
  try {
    assert.equal((await call("GET", "/api/agent/inbox")).status, 401);
    assert.equal((await call("POST", "/api/agent/inbox/ack")).status, 401);
    assert.equal((await call("POST", "/api/agent/inbox/inbox-row-1/recommendation")).status, 401);
  } finally {
    if (previous === undefined) delete process.env.AGENT_INBOX_SECRET;
    else process.env.AGENT_INBOX_SECRET = previous;
  }
  const byPath = new Map(apiRoutes.map((route) => [route.path, route]));
  assert.equal(byPath.get("/api/ask")?.methods.POST, askHandler.POST);
  assert.equal(byPath.get("/api/ask/status")?.methods.GET, askStatus.GET);
  assert.equal(byPath.get("/api/actions/recommendations")?.methods.GET, recommendations.GET);
  assert.equal(byPath.get("/api/actions/recommendations/:id/dismiss")?.methods.POST, recommendationsDismiss.POST);
});

test("ask streams from the catch-all instead of its own function", () => {
  const ask = readFileSync("lib/api/handlers/ask.ts", "utf8");
  const route = readFileSync("app/api/[...route]/route.ts", "utf8");
  assert.match(ask, /streamAnswer/);
  assert.equal(ask.includes("maxDuration"), false);
  assert.match(route, /maxDuration = 300/);
  assert.match(route, /return dispatch/);
  assert.equal(route.includes("app/api/ask"), false);
});

test("changes is on the catch-all and rejects a writer with no credential", async () => {
  const indie = process.env.AGENT_WRITE_TOKEN_INDIE;
  const muse = process.env.AGENT_WRITE_TOKEN_MUSE;
  const chatgpt = process.env.AGENT_WRITE_TOKEN_CHATGPT;
  delete process.env.AGENT_WRITE_TOKEN_INDIE;
  delete process.env.AGENT_WRITE_TOKEN_MUSE;
  delete process.env.AGENT_WRITE_TOKEN_CHATGPT;
  try {
    assert.equal((await call("GET", "/api/changes")).status, 405);
    const missing = await call("POST", "/api/changes");
    assert.equal(missing.status, 401);
    const request = new NextRequest("http://localhost/api/changes", {
      method: "POST",
      headers: { authorization: "Bearer not-a-configured-token" },
    });
    const response = await dispatch("POST", request, ["changes"]);
    assert.equal(response.status, 401);
    const body = (await response.json()) as { error: string };
    assert.match(body.error, /AGENT_WRITE_TOKEN_INDIE/);
  } finally {
    if (indie === undefined) delete process.env.AGENT_WRITE_TOKEN_INDIE;
    else process.env.AGENT_WRITE_TOKEN_INDIE = indie;
    if (chatgpt === undefined) delete process.env.AGENT_WRITE_TOKEN_CHATGPT;
    else process.env.AGENT_WRITE_TOKEN_CHATGPT = chatgpt;
    if (muse === undefined) delete process.env.AGENT_WRITE_TOKEN_MUSE;
    else process.env.AGENT_WRITE_TOKEN_MUSE = muse;
  }
});

test("snapshot revalidate is on the catch-all and rejects a missing secret", async () => {
  const previous = process.env.CRON_SECRET;
  delete process.env.CRON_SECRET;
  try {
    assert.equal((await call("GET", "/api/data/revalidate")).status, 405);
    const response = await call("POST", "/api/data/revalidate");
    assert.equal(response.status, 401);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});

test("an unknown path is the app not-found", async () => {
  await assert.rejects(() => call("GET", "/api/no-such-route"));
  await assert.rejects(() => call("GET", "/api/data/timeline/summary/extra"));
});

test("the one-off verification rejects unauthenticated and unapproved requests", async () => {
  const prior = { env: process.env.VERCEL_ENV, secret: process.env.CRON_SECRET };
  try {
    process.env.VERCEL_ENV = "production";
    process.env.CRON_SECRET = "synthetic-test-job";
    const endpoint = "https://example.test/api/cron/workbook-sync";
    for (const authorization of ["", "Bearer synthetic-test-job"]) {
      const request = new NextRequest(endpoint, { method: "POST", headers: { authorization }, body: "{}" });
      const response = await dispatch("POST", request, ["cron", "workbook-sync"]);
      assert.equal(response.status, 403);
    }
  } finally {
    if (prior.env == null) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = prior.env;
    if (prior.secret == null) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = prior.secret;
  }
});
