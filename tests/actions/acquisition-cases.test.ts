import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { caseCommand, caseEvent, deliveryIssue, monthlyCosts, reviewEvents, tourResult, type CaseEvent } from "../../lib/acquisition/caseReview";
import { acquisitionCases, applyCaseCommand } from "../../lib/acquisition/caseStore";
import { withAcquisitionReceipt } from "../../lib/acquisition/serverStore";
import { memorySql } from "../helpers/sql";

const base = { date: "2026-01-12", owner: "Reviewer", nextCheck: "Verify the evidence", evidence: "Synthetic verification memo", source: "https://example.test/memo" };
const delivery = (status: "Agreement executed" | "Package submitted" | "Returned for evidence" | "Accepted in writing", date = base.date) =>
  reviewEvents.delivery.parse({ ...base, kind: "delivery", receiver: "Receiving team", date, status });

test("tour coverage, monthly offer units, and independent delivery evidence", () => {
  const tour = reviewEvents.tour.parse({ ...base, kind: "tour", power: 5, price: 1, layout: null, entitlement: null, location: null,
    weights: { power: 30, price: 10, location: 30, layout: 20, entitlement: 10 } });
  assert.deepEqual(tourResult(tour), { coverage: 40, score: 4 });
  assert.deepEqual(tourResult({ ...tour, weights: null }), { coverage: null, score: null });
  assert.deepEqual(tourResult({ ...tour, price: null, power: null }), { coverage: 0, score: null });
  const terms = reviewEvents.economics.parse({ ...base, kind: "economics", currency: "JPY", rent: 400, infrastructure: 30, maintenance: 0, additional: 20, stalls: 5 });
  assert.deepEqual(monthlyCosts(terms), { total: 450, perStall: 90 });
  assert.equal(caseEvent.safeParse({ ...terms, stalls: 0 }).success, false);
  assert.equal(caseEvent.safeParse({ ...terms, source: "http://example.test" }).success, false);
  assert.equal(caseEvent.safeParse({ ...terms, source: "https://sample:sample@example.test/private" }).success, false);
  const history: CaseEvent[] = [];
  for (const status of ["Agreement executed", "Package submitted", "Returned for evidence", "Package submitted", "Accepted in writing"] as const) {
    assert.equal(deliveryIssue(history, delivery(status)), null);
    history.push(delivery(status));
  }
  assert.ok(deliveryIssue(history, delivery("Agreement executed")));
  assert.ok(deliveryIssue([delivery("Agreement executed")], delivery("Package submitted", "2025-12-30")));
  assert.ok(deliveryIssue([], delivery("Accepted in writing")));
});

test("independent offers at a property have replay-safe, versioned evidence histories", async t => {
  const sql = await memorySql(t);
  for (const name of ["040_acquisition_workspace", "041_acquisition_cases"]) {
    await sql.exec(await readFile("db/migrations/" + name + ".sql", "utf8"));
  }
  const siteId = randomUUID();
  await sql.query("INSERT INTO acq_sites (id,identity_key) VALUES ($1,$2)", [siteId,"synthetic-property"]);
  const run = (key: string, input: unknown) => {
    const cmd = caseCommand.parse(input);
    return withAcquisitionReceipt(sql, "reviewer", "case", key, cmd, tx => applyCaseCommand(tx, "reviewer", cmd));
  };
  const create = { action: "create", siteId, name: "Direct offer", use: "Charging pit stop", route: "Lease" };
  const first = await run("first", create);
  assert.equal((await run("first", create)).id, first.id);
  const other = await run("other", { ...create, name: "Alternate offer" });
  assert.notEqual(first.id, other.id);
  const record = { action: "record", siteId, caseId: first.id, version: 0, event: delivery("Agreement executed") };
  await assert.rejects(run("premature", { ...record, event: delivery("Accepted in writing") }), /package submission/i);
  assert.equal((await run("entry", record)).version, 1);
  assert.equal((await run("entry", record)).replayed, true);
  await assert.rejects(run("stale", record), /changed/i);
  await assert.rejects(run("wrong-site", { ...record, siteId: randomUUID() }), /found/i);
  const readback = await acquisitionCases(sql,siteId);
  assert.equal(readback.find(c => c.id === first.id)?.events.length, 1);
  assert.equal(readback.find(c => c.id === other.id)?.version, 0);
});

test("dated decision reports include earlier revisions and support deterministic continuation", async t => {
  const { readDecisionPeriod, reportQuery } = await import("../../lib/acquisition/decisionReportStore");
  const sql = await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  const siteId = randomUUID();
  await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES ($1,'report')",[siteId]);
  await sql.query(`INSERT INTO acq_decisions(site_id,version,decision,reason,actor,decided_at)
    SELECT $1,n,'hold','Recorded review','reviewer','2026-03-01T22:30:00-05:00'::timestamptz FROM generate_series(1,102) n`,[siteId]);
  const window = {start:"2026-03-02",end:"2026-03-02",afterSite:null,afterVersion:null};
  assert.equal(reportQuery.safeParse({...window, start:"no"}).success,false);
  const page = await readDecisionPeriod(sql,window);
  assert.equal(page.events.length,100);
  assert.deepEqual(page.next,{siteId,version:100});
  const next = await readDecisionPeriod(sql,{...window,afterSite:siteId,afterVersion:100});
  assert.deepEqual(next.events.map(e => e.version),[101,102]);
  assert.equal(next.next,null);
  assert.deepEqual((await readDecisionPeriod(sql, {...window,start:"2026-03-01",end:"2026-03-01"})).events,[]);
});
