import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { closePool } from "../../lib/actions/db.ts";
import { migrate, resetReady, whenReady } from "../../lib/actions/migrate.ts";
import { withSql } from "../../lib/actions/db.ts";
import { loadMapDeals } from "../../lib/api/handlers/data/deals.ts";

test("deals load reads comms contacts in a bounded number of queries", { timeout: 60_000 }, async () => {
  const saved = {
    database: process.env.DATABASE_URL,
    comms: process.env.READ_COMMS_FROM_DB,
    api: process.env.CHANGES_API_ENABLED,
    vercel: process.env.VERCEL_ENV,
  };
  const db = new PGlite();
  const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 4 });
  await server.start();
  process.env.DATABASE_URL = `postgres://postgres:postgres@${server.getServerConn()}/postgres`;
  process.env.CHANGES_API_ENABLED = "1";
  process.env.READ_COMMS_FROM_DB = "1";
  delete process.env.VERCEL_ENV;
  await closePool();
  resetReady();
  const original = Client.prototype.query;
  let commsQueries = 0;
  Client.prototype.query = function (...args: Parameters<Client["query"]>) {
    const text = typeof args[0] === "string" ? args[0] : "";
    if (/from\s+comms_entries/i.test(text)) commsQueries += 1;
    return original.apply(this, args);
  } as Client["query"];
  try {
    await whenReady(() => withSql(async (sql) => {
      await migrate(sql);
      for (let index = 0; index < 8; index += 1) {
        const site = `PIPE-PHX-${1000 + index}`;
        await sql.query(
          `INSERT INTO comms_entries (entity_id, site_id, payload, version, updated_by)
           VALUES ($1, $2, $3::jsonb, 1, 'fixture')`,
          [`CM-Q-${index}`, site, JSON.stringify({
            site_ids: site,
            person: "Fixture broker",
            email: `broker${index}@example.test`,
            summary: "Asking price discussed.",
            at_iso: "2026-12-01T12:00:00-07:00",
          })],
        );
      }
    }));
    commsQueries = 0;
    const deals = await loadMapDeals("reviewer");
    const pipeline = deals.features.filter((feature) => feature.properties?.kind === "pipeline");
    assert.ok(pipeline.length > 8, "fixture needs more pipeline deals than the inserted comms rows");
    assert.ok(commsQueries <= 2, `comms_entries queries grew with deal count: ${commsQueries}`);
    assert.ok(commsQueries >= 1);
  } finally {
    Client.prototype.query = original;
    resetReady();
    await closePool();
    await server.stop();
    await db.close();
    if (saved.database === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved.database;
    if (saved.comms === undefined) delete process.env.READ_COMMS_FROM_DB;
    else process.env.READ_COMMS_FROM_DB = saved.comms;
    if (saved.api === undefined) delete process.env.CHANGES_API_ENABLED;
    else process.env.CHANGES_API_ENABLED = saved.api;
    if (saved.vercel === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = saved.vercel;
  }
});
