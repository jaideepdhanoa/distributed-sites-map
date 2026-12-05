import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords, addAcquisitionEvidence, listAcquisitionSites, decideAcquisition } from "../../lib/acquisition/serverStore";
import { canReadPrivateAcquisitionSources, canReviewAcquisition } from "../../lib/acquisition/serverMembership";
import { acquisitionEnrollmentCounts } from "../../lib/acquisition/serverEnrollment";
import { listAcquisitionSummaries } from "../../lib/acquisition/serverSummary";
import { acquisitionDetail } from "../../lib/acquisition/serverRead";
import type { SessionUser } from "../../lib/session";

const base = {
  sourceSystem:"asana", sourceKey:"synthetic-task", revision:"first", sourceUrl:"https://example.test/task",
  observedAt:"2026-01-10T10:00:00Z", market:"Example", siteName:"Example property",
  facts:{availability:"Unknown"}, uses:["Pit stop"],
};

test("source revisions, retries, decisions and evidence remain tied to the reviewed version", async t => {
  const sql = await memorySql(t);
  await sql.exec(readFileSync("db/migrations/040_acquisition_workspace.sql", "utf8"));
  const ingest = (key:string, records: unknown[]) => importAcquisitionRecords(sql,"fixture-import",key,{records});
  const initial = await ingest("batch-a",[base]);
  const siteId = initial.sites[0];
  assert.equal(initial.imported,1);
  assert.equal((await ingest("batch-a",[base])).replayed,true);
  assert.equal((await ingest("batch-b",[{...base,observedAt:"2026-01-11T10:00:00Z"}])).unchanged,1);
  await assert.rejects(ingest("batch-a",[{...base,siteName:"Changed"}]),/different request/);
  await assert.rejects(ingest("batch-c",[{...base,sourceKey:"new-key"},{...base,siteName:"Changed"}]),/reused/);
  assert.equal((await listAcquisitionSites(sql)).length,1);

  await ingest("current",[{...base,revision:"later",observedAt:"2026-01-20T10:00:00Z",facts:{availability:"Confirmed"}}]);
  await ingest("older",[{...base,revision:"archive",observedAt:"2026-01-01T10:00:00Z"}]);
  let site = (await listAcquisitionSites(sql))[0];
  assert.equal(site.version,3);
  assert.equal(site.sources.length,3);
  assert.deepEqual(site.sources.filter(source=>source.isCurrent).map(source=>source.revision),["later"]);
  const decision = {siteId, expectedVersion:3, decision:"pursue",reason:"Illustrative confirmed availability",owner:"Fixture",dueDate:"2026-02-05"};
  const saved = await decideAcquisition(sql,"reviewer","save-a",decision);
  assert.equal(saved.version,4);
  assert.equal((await decideAcquisition(sql,"reviewer","save-a",decision)).replayed,true);
  await assert.rejects(decideAcquisition(sql,"reviewer","save-b",decision),/Refresh/);
  const manual = {siteId,expectedVersion:4,record:{...base,sourceSystem:"manual",sourceKey:"note-1",sourceText:"Check access"}};
  const note = await addAcquisitionEvidence(sql,"contributor","note",manual);
  assert.equal(note.version,5);
  site = (await listAcquisitionSites(sql))[0];
  assert.equal(site.history[0].actor,"reviewer");
  assert.equal(site.history[0].dueDate,"2026-02-05");
  assert.equal(site.sources.filter(source=>source.isCurrent).length,2);
  assert.equal(site.history[0].version,4);
  const partial = await listAcquisitionSites(sql,{after:null,limit:1});
  assert.equal(partial[0].sourceCount,4);
  assert.equal(partial[0].sources.length,2);
  assert.deepEqual(await listAcquisitionSites(sql,{after:partial[0].id,limit:1}),[]);
  const first = await acquisitionDetail(sql,siteId,null,2);
  assert.equal(first.sources[0].siteVersion,5);
  assert.equal(first.history[0].version,4);
  assert.equal(first.nextCursor,4);
  const remaining = await acquisitionDetail(sql,siteId,first.nextCursor,10);
  assert.equal(remaining.sources.length,3);
  assert.equal(remaining.nextCursor,null);
});

test("only explicit identities group unrelated native records, and examples retain their kind", async t => {
  const sql = await memorySql(t);
  await sql.exec(readFileSync("db/migrations/040_acquisition_workspace.sql","utf8"));
  const records = [
    {...base,sourceKey:"one",identityKey:"fixture-property"}, {...base,sourceKey:"two",identityKey:"fixture-property"},
    {...base,sourceKey:"three",recordKind:"example"},
  ];
  const result = await importAcquisitionRecords(sql,"fixture-import","seed",{records});
  assert.equal(result.sites.length,2);
  const sites = await listAcquisitionSites(sql);
  assert.equal(sites.filter(site=>site.recordKind==="example").length,1);
  assert.equal(sites.find(site=>site.recordKind==="lead")?.sources.length,2);
  await assert.rejects(importAcquisitionRecords(sql,"fixture-import","rebind",{records:[{...records[0],identityKey:"different"}]}),/different identity/);
});

test("workspace access follows the account directory and source and decision grants are counted independently", t => {
  const keys = ["AUTH_USERS","ACQUISITION_PRIVATE_VIEWERS","ACQUISITION_REVIEWERS"];
  const original = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key,i) => {
    if (original[i] === undefined) delete process.env[key]; else process.env[key] = original[i];
  }));
  const user: SessionUser = {u:"fixture",actionRole:"reviewer",role:"admin"};
  process.env.AUTH_USERS = JSON.stringify([
    {u:user.u,h:"$2b$test",role:"admin"}, {u:"legacy",h:"$2b$test",role:"acquisition"},
  ]);
  delete process.env.ACQUISITION_PRIVATE_VIEWERS;
  process.env.ACQUISITION_REVIEWERS = "fixture";
  assert.deepEqual(acquisitionEnrollmentCounts(), {workspace:2,privateSources:0,reviewers:0,unresolved:0});
  assert.equal(canReadPrivateAcquisitionSources(user),false);
  assert.equal(canReviewAcquisition(user),false);
  process.env.ACQUISITION_PRIVATE_VIEWERS = "fixture,missing";
  assert.deepEqual(acquisitionEnrollmentCounts(), {workspace:2,privateSources:1,reviewers:1,unresolved:1});
  assert.equal(canReadPrivateAcquisitionSources(user),true);
  assert.equal(canReviewAcquisition(user),true);
  assert.equal(canReviewAcquisition({...user,actionRole:"viewer"}),false);
  delete process.env.ACQUISITION_REVIEWERS;
  assert.equal(canReviewAcquisition(user),false);
});

test("summary visibility is explicit and unchanged by confidential input, retries or private decisions", async t => {
  const sql = await memorySql(t);
  await sql.exec(readFileSync("db/migrations/040_acquisition_workspace.sql","utf8"));
  const ingest = (key:string, records: unknown[]) => importAcquisitionRecords(sql,"fixture-import",key,{records});
  const published = {...base,visibility:"workspace",identityKey:"synthetic-property",facts:{Status:"Contracted",Price:"confidential amount"}};
  const result = await ingest("summary-1",[published]);
  const initial = await listAcquisitionSummaries(sql);
  assert.equal(initial[0].sourceLifecycle,"advanced");
  assert.deepEqual(initial[0].sources,[]);
  assert.doesNotMatch(JSON.stringify(initial),/confidential|synthetic-task|example\.test/i);
  await ingest("summary-2",[{...published,revision:"2",sourceText:"confidential update"}]);
  await ingest("summary-3",[{...published,sourceSystem:"gmail",sourceKey:"private-email",siteName:"confidential address"}]);
  await ingest("summary-4",[{...base,sourceKey:"private-only",recordKind:"lead"}]);
  await decideAcquisition(sql,"reviewer","private-decision",{siteId:result.sites[0], expectedVersion:3,decision:"hold",reason:"confidential"});
  assert.deepEqual(await listAcquisitionSummaries(sql),initial);
  await ingest("summary-5",[{...published,revision:"3",visibility:"restricted",observedAt:"2026-02-01T05:00:00Z"}]);
  assert.deepEqual(await listAcquisitionSummaries(sql),[]);
});
