import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { currentPublication, reviewPublication } from "../../lib/acquisition/serverPublication";
import { grantSummaries } from "../../lib/acquisition/serverIngest";
import { listAcquisitionSummaries } from "../../lib/acquisition/serverSummary";
import { acquisitionDetail } from "../../lib/acquisition/serverRead";
import { canReviewAcquisition } from "../../lib/acquisition/serverMembership";

const stamp="2026-01-10T10:00:00Z";
const gmail={sourceSystem:"gmail",sourceKey:"a".repeat(64)+"/option/"+"b".repeat(24),revision:"one",
  observedAt:stamp,sourceUpdatedAt:stamp,siteName:"41 Example Street",address:"41 Example Street",market:"Sample City",
  sourceText:"View this confidential parcel at 41 Example Street. Talk to a private contact.",recordKind:"lead",
  sourceUrl:new URL("/mail/u/"+encodeURIComponent("forwarder@example.org")+"/#all/testmessage","https://mail.google.com").href,facts:{"Intake channel":"Forwarded acquisition submission"}};
const privateScope=JSON.stringify({sheets:["demo:5"],asanaWorkspace:"10",asanaProject:"11",mailbox:"forwarder@example.org"});
const notFound = (e:unknown)=>!!e&&typeof e==="object"&&"status" in e&&e.status===404;
const conflict = (e:unknown)=>!!e&&typeof e==="object"&&"status" in e&&e.status===409;

test("only full-source reviewers can publish a vetted forward; an approved projection has its own history and no raw message fields",async t=>{
  const keys=["ACQUISITION_INTAKE_SCOPE","ACQUISITION_VIEWERS","ACQUISITION_REVIEWERS","ACQUISITION_PRIVATE_VIEWERS"];
  const old=keys.map(key=>process.env[key]);
  t.after(()=>keys.forEach((key,i)=>{ if(old[i]===undefined) delete process.env[key]; else process.env[key]=old[i]; }));
  process.env.ACQUISITION_INTAKE_SCOPE=privateScope;
  process.env.ACQUISITION_REVIEWERS="custodian";process.env.ACQUISITION_PRIVATE_VIEWERS="custodian";
  process.env.ACQUISITION_VIEWERS="project-member";
  assert.equal(canReviewAcquisition({u:"project-member",role:"user",actionRole:"reviewer"}),false);
  assert.equal(canReviewAcquisition({u:"custodian",role:"user",actionRole:"reviewer"}),true);
  const sql=await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"intake-gmail","accepted",{records:[gmail]},"gmail");
  const ref={siteId,sourceSystem:"gmail",sourceKey:gmail.sourceKey};
  const before=await currentPublication(sql,ref);
  assert.equal(before.canPublish,true);
  assert.equal(before.suggested.market,"Pending review");
  assert.equal(before.suggested.address,null);
  assert.equal(before.summary,null);
  assert.deepEqual(await listAcquisitionSummaries(sql),[]);
  const input={...ref,revision:"one",expectedSummaryVersion:0,action:"publish",summary:before.suggested};
  await assert.rejects(reviewPublication(sql,"custodian","bad", {...input,summary:{...before.suggested,name:gmail.sourceText}}),/generic label/);
  await assert.rejects(reviewPublication(sql,"custodian","bad", {...input,summary:{...before.suggested,address:"99 Other Road"}}),/verified address/);
  await assert.rejects(reviewPublication(sql,"custodian","bad", {...input,summary:{...before.suggested,name:"person@example.org"}}),/invalid/);
  await assert.rejects(reviewPublication(sql,"custodian","bad", {...input,summary:{...before.suggested,sourceText:gmail.sourceText}}),/invalid/);
  assert.throws(()=>grantSummaries(sql,"machine",{action:"summaries",records:[{...ref,revision:"one",summary:before.suggested}]}));
  const saved=await reviewPublication(sql,"custodian","explicit",input);
  assert.equal(saved.summaryVersion,1);assert.equal(saved.previousSummary,null);
  assert.equal((await reviewPublication(sql,"custodian","explicit",input)).replayed,true);
  assert.deepEqual((await currentPublication(sql,ref)).summary,before.suggested);
  const published=(await listAcquisitionSummaries(sql))[0];
  assert.equal(published.name,before.suggested.name);
  for(const secret of [gmail.sourceText,gmail.address,gmail.sourceKey,gmail.sourceUrl,gmail.market]) assert.equal(JSON.stringify(published).includes(secret),false);
  assert.equal((await acquisitionDetail(sql,siteId,null,10)).sources[0].sourceText,gmail.sourceText);
  const audit=await sql.query<{actor:string;result:{action:string}}>("SELECT actor,result FROM acq_receipts WHERE operation='human-summary-publication'");
  assert.deepEqual(audit.rows.map(r=>[r.actor,r.result.action]),[["custodian","publish"]]);
  await assert.rejects(reviewPublication(sql,"custodian","stale-summary",{...input,action:"withdraw",summary:null}),conflict);
  await importAcquisitionRecords(sql,"intake-gmail","new-version",{records:[{...gmail,revision:"two",sourceUpdatedAt:"2026-01-11T10:00:00Z",observedAt:"2026-01-11T10:00:00Z"}]},"gmail");
  await assert.rejects(reviewPublication(sql,"custodian","stale-source",{...input,expectedSummaryVersion:1}),conflict);
  process.env.ACQUISITION_INTAKE_SCOPE="";
  assert.equal((await currentPublication(sql,ref)).canPublish,false);
  const withdrawn=await reviewPublication(sql,"custodian","explicit-withdraw",{...ref,revision:"two",expectedSummaryVersion:1,action:"withdraw",summary:null});
  assert.equal(withdrawn.summary,null);assert.equal(withdrawn.summaryVersion,2);
  assert.deepEqual(await listAcquisitionSummaries(sql),[]);
  await assert.rejects(currentPublication(sql,ref),notFound);
});

test("custodian actions bind each current eligible source to its actual site and keep unsupported origins private",async t=>{
  const sql=await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  for(const system of ["asana","sheets"]) {
    const record={...gmail,sourceSystem:system,sourceKey:"source-"+system};
    const {sites:[id]}=await importAcquisitionRecords(sql,"baseline","seed-"+system,{records:[record]});
    const ref={siteId:id,sourceSystem:system,sourceKey:record.sourceKey};
    const before=await currentPublication(sql,ref);
    assert.equal(before.canPublish,true);
    await reviewPublication(sql,"custodian","publish-"+system,{...ref,action:"publish",expectedSummaryVersion:0,revision:record.revision,
      summary:{name:"Reviewed property",address:null,market:record.market,uses:["Pit stop"],sourceStatus:null}});
    const published=await currentPublication(sql,ref);
    assert.equal(published.summary?.name,"Reviewed property");
    await assert.rejects(currentPublication(sql,{...ref,sourceSystem:"gmail"}),notFound);
  }
  const {sites:[id]}=await importAcquisitionRecords(sql,"baseline","untrusted",{records:[gmail]});
  await assert.rejects(currentPublication(sql,{siteId:id,sourceSystem:"gmail",sourceKey:gmail.sourceKey}),notFound);
});
