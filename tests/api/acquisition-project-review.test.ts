import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { acquisitionProjectReview, qualifyProjectSummaries } from "../../lib/acquisition/serverProjectReview";
import { decideAcquisition, importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { listAcquisitionSummaries } from "../../lib/acquisition/serverSummary";
import { acquisitionDetail } from "../../lib/acquisition/serverRead";
import type { SessionUser } from "../../lib/session";

const scope = { workspaceId:"10001", projectId:"20002" };
const task = (key:string, project:string=scope.projectId) => ({
  sourceSystem:"asana",sourceKey:key,revision:"first",recordKind:"lead",visibility:"workspace",
  sourceUrl:"https://app.asana.com/1/10001/project/" + project + "/task/" + key,
  observedAt:"2026-01-10T10:00:00Z",market:"Example",siteName:"Example property",sourceText:"Original intake",
});
const denied = (error:unknown) => Boolean(error && typeof error === "object" && "status" in error && error.status === 404);

test("project grant needs a named workspace account with write capacity", () => {
  const vars = ["ACQUISITION_VIEWERS","ACQUISITION_REVIEWERS","ACQUISITION_ASANA_PROJECT_REVIEW"] as const;
  const before = vars.map(key=>process.env[key]);
  const user:SessionUser = {u:"fixture",role:"user",actionRole:"contributor"};
  try {
    delete process.env.ACQUISITION_REVIEWERS;
    process.env.ACQUISITION_VIEWERS="fixture";
    process.env.ACQUISITION_ASANA_PROJECT_REVIEW=JSON.stringify({...scope,reviewers:["fixture"]});
    assert.deepEqual(acquisitionProjectReview(user),scope);
    assert.equal(acquisitionProjectReview({...user,actionRole:"viewer"}),null);
    assert.equal(acquisitionProjectReview({...user,u:"elsewhere"}),null);
    delete process.env.ACQUISITION_VIEWERS;
    assert.equal(acquisitionProjectReview(user),null);
    process.env.ACQUISITION_VIEWERS="fixture";
    process.env.ACQUISITION_ASANA_PROJECT_REVIEW="{}";
    assert.equal(acquisitionProjectReview(user),null);
  } finally {
    vars.forEach((key,i)=>{ if (before[i]===undefined) delete process.env[key]; else process.env[key]=before[i]; });
  }
});

test("all historical sources, project decisions, and published summary establish site-level authority",async t=>{
  const sql=await memorySql(t);
  for (const migration of ["040_acquisition_workspace.sql","044_acquisition_project_review.sql"]) {
    await sql.exec(readFileSync("db/migrations/"+migration,"utf8"));
  }
  const records=[
    {...task("310"),identityKey:"published-property"},
    task("320","999"),
    {...task("330"),visibility:"restricted"},
    {...task("340"),recordKind:"example"},
    {...task("350"),sourceUrl:task("350").sourceUrl+"?from=elsewhere"},
    {...task("360"),sourceUrl:task("999").sourceUrl},
    task("370","999"),
    task("380"),
  ];
  const { sites } = await importAcquisitionRecords(sql,"fixture-import","seed",{records});
  const [eligible,foreign,unpublished,example,query,mismatch,revised,globallyDecided]=sites;
  // Even a now-correct latest URL cannot erase the older foreign-project original.
  await importAcquisitionRecords(sql,"fixture-import","fix-url",{records:[{...task("370"),revision:"second",observedAt:"2026-01-11T10:00:00Z"}]});
  // Notes from a globally authorized review are private even on a project-owned source.
  await decideAcquisition(sql,"global","private",{siteId:globallyDecided,expectedVersion:1,decision:"hold",reason:"Other-source research"});
  const qualified=await qualifyProjectSummaries(sql,await listAcquisitionSummaries(sql),scope);
  assert.deepEqual(qualified.filter(site=>site.projectReview).map(site=>site.id),[eligible]);
  assert.deepEqual(qualified.find(site=>site.id===eligible)?.sources,[]);
  for(const id of [foreign,unpublished,example,query,mismatch,revised,globallyDecided]) {
    await assert.rejects(acquisitionDetail(sql,id,null,10,scope),denied);
    await assert.rejects(decideAcquisition(sql,"staff","guessed-"+id,
      {siteId:id,expectedVersion:1,decision:"hold",reason:"Check"},scope),denied);
  }
  const detail=await acquisitionDetail(sql,eligible,null,10,scope);
  assert.equal(detail.sources[0].sourceText,"Original intake");
  const body={siteId:eligible,expectedVersion:1,decision:"hold",reason:"Verify access"};
  const saved=await decideAcquisition(sql,"staff","site-decision",body,scope);
  assert.equal(saved.version,2);
  assert.equal((await decideAcquisition(sql,"staff","site-decision",body,scope)).replayed,true);
  assert.equal((await acquisitionDetail(sql,eligible,null,10,scope)).history[0].reason,"Verify access");
  await assert.rejects(decideAcquisition(sql,"staff","stale",body,scope),/Refresh/);
  await importAcquisitionRecords(sql,"fixture-import","private-evidence",{records:[{...task("550"),sourceSystem:"gmail",sourceText:"Confidential email",identityKey:"published-property",visibility:"restricted"}]});
  // Same safe summary is still available; version and decision/evidence details are private.
  const after=(await qualifyProjectSummaries(sql,await listAcquisitionSummaries(sql),scope)).find(site=>site.id===eligible)!;
  assert.equal(after.projectReview,undefined);
  assert.equal(after.version,1);
  assert.equal(after.decision,null);
  await assert.rejects(acquisitionDetail(sql,eligible,2,10,scope),denied);
  await assert.rejects(decideAcquisition(sql,"staff","site-decision",body,scope),denied);
  assert.equal((await acquisitionDetail(sql,eligible,null,10)).sources.length,2);
});
