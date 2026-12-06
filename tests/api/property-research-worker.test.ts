import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { readProjectResearchPacket, readPropertyResearch, runPropertyResearchJobs } from "../../lib/acquisition/propertyResearchStore";
import { reviewIdentity } from "../../lib/acquisition/identityReview";
import { emptyPropertyResearch } from "../../lib/acquisition/propertyResearch";
import { acquisitionPropertyStatus } from "../../lib/acquisition/propertyStatus";
import { installSnapshotForTests, resetSnapshotForTests } from "../../lib/snapshot/read";

const catalog={targets:new Map(),sites:[],deals:[]};
test("identical deliveries, changed current premises and verified shared research are atomic, invalidated and retryable",async t=>{
  const db=await memorySql(t);
  t.after(resetSnapshotForTests);
  installSnapshotForTests({id:"first",createdAt:"2030-01-01",files:{}});
  const migration=(name:string)=>db.exec(readFileSync("db/migrations/"+name,"utf8"));
  for (const file of readdirSync("db/migrations").filter(f=>/^0(?:4[0-9]|5[0-3])_/.test(f)).sort()) await migration(file);
  const source=(key:string,revision:string,day:number,address:string)=>({
    sourceSystem:"sheets",sourceKey:key,revision,sourceUrl:"https://example.test/facilities",
    recordKind:"lead",visibility:"restricted",siteName:"Example maintenance yard",market:"Example market",address,
    uses:["Service center"],facts:{},observedAt:`2030-01-${String(day).padStart(2,"0")}T12:00:00Z`});
  const first=source("prior","a",1,"12 Example Yard Lane");
  const second=source("incoming","a",1,"12 Example Yard Lane");
  const ingest=async (row:ReturnType<typeof source>)=>(await importAcquisitionRecords(db,"test",randomUUID(),{records:[row]})).sites[0];
  const a=await ingest(first);
  const sample=await ingest({...source("example","one",1,"42 Example Way"),recordKind:"example"});
  await migration("054_acquisition_property_research.sql");
  assert.equal((await db.query("SELECT 1 FROM acq_property_research_inputs WHERE site_id=$1",[sample])).rows.length,0);
  const b=await ingest(second);
  const builds:string[][]=[];
  async function build(_db:typeof db,members:string[]){
    builds.push(members); return emptyPropertyResearch();
  }
  const run=()=>runPropertyResearchJobs(db,catalog,12,build);
  assert.equal((await run()).completed,2,"identical addresses carry independent property work until confirmed");
  assert.equal((await readPropertyResearch(db,a,catalog)).state,"ready");
  await ingest(first);

  // A different idempotency key replaying the exact revision cannot queue a new run.
  await ingest(second);
  assert.equal((await readPropertyResearch(db,b,catalog)).state,"ready");
  await run();
  const versions=await db.query<{id:string;version:number}>("SELECT id,version FROM acq_sites");
  const v=(id:string)=>versions.rows.find(row=>row.id===id)!.version;
  // Review one shared physical site without combining either opportunity.
  await reviewIdentity(db,"reviewer",{siteId:a,otherId:b,siteVersion:v(a),otherVersion:v(b),action:"set",expectedRevision:0,relation:"same_place",reason:"Reviewed the submitted premises."});
  assert.equal((await readPropertyResearch(db,a,catalog)).state,"pending");
  const shared=await run();
  assert.equal(shared.completed,1);
  assert.equal(shared.referrals,2);
  assert.deepEqual(builds.at(-1),[a,b].sort());
  await ingest(second);
  assert.equal((await run()).completed,0);
  await ingest(source("incoming","b",3,"64 Other Premises Lane"));
  assert.equal((await readPropertyResearch(db,a,catalog)).report,null);
  assert.equal((await readPropertyResearch(db,b,catalog)).report,null);
  assert.equal((await run()).completed,2,"a relocated referral splits from the former shared run");
  assert.equal((await readPropertyResearch(db,a,catalog)).placeId,a);
  assert.equal((await readPropertyResearch(db,b,catalog)).placeId,b);

  installSnapshotForTests({id:"repeat",createdAt:"2030-01-02",files:{}});
  assert.equal((await run()).completed,0,"republishing equivalent physical layers requires no rework");
  installSnapshotForTests({id:"updated",createdAt:"2030-01-03",files:{"areas.geojson":'{"type":"FeatureCollection","features":[],"metadata":{"edition":"alternate-example"}}'}});
  assert.equal((await readPropertyResearch(db,a,catalog)).state,"pending");
  const failure=await runPropertyResearchJobs(db,catalog,1,async()=>{throw Error("temporary research error");});
  assert.equal(failure.retried,1);
  assert.equal(failure.delayed,1);
  const rest=await run();
  assert.equal(rest.completed,1,"other properties can complete during backoff");
  await db.query("UPDATE acq_property_research_inputs SET due_at=now() WHERE attempts>0");
  assert.equal((await run()).completed,1);
  const status=await acquisitionPropertyStatus(db,false);
  assert.ok("research" in status && status.research.currentCompletedPlaces===2 && status.research.pendingReferrals===0);
  await ingest({...source("example","two",4,"42 Example Way"),recordKind:"lead"});
  assert.equal((await run()).completed,1);
  assert.equal((await readPropertyResearch(db,sample,catalog)).state,"ready");
  await ingest({...source("example","three",5,"42 Example Way"),recordKind:"example"});
  assert.equal((await readPropertyResearch(db,sample,catalog)).checkedAt,null);
  const retired=await run();
  assert.equal(retired.completed,0);
  assert.equal(retired.skipped,1);
  assert.equal((await db.query("SELECT run_id FROM acq_property_research_inputs WHERE site_id=$1",[sample])).rows[0].run_id,null);
});

test("project reads keep their own cached facts and timestamp across changes to a confirmed private peer",async t=>{
  const db=await memorySql(t);
  const env=process.env.ACQUISITION_ASANA_PROJECT_REVIEW;
  const scope={workspaceId:"101",projectId:"202"};
  process.env.ACQUISITION_ASANA_PROJECT_REVIEW=JSON.stringify({...scope,reviewers:["operator"]});
  t.after(()=>{if(env===undefined) delete process.env.ACQUISITION_ASANA_PROJECT_REVIEW; else process.env.ACQUISITION_ASANA_PROJECT_REVIEW=env;});
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4[0-9]|5[0-4])_/.test(f)).sort()){
    await db.exec(readFileSync("db/migrations/"+file,"utf8"));
  }
  const common={address:"20 Example Access Road",siteName:"Example campus",market:"Example market",recordKind:"lead",uses:["Service center"],observedAt:"2030-01-01T12:00:00Z"};
  const asana={...common,sourceSystem:"asana",sourceKey:"303",sourceUrl:"https://app.asana.com/1/101/project/202/task/303",revision:"one",
    visibility:"workspace",facts:{"Power availability":"Project source service reading","Flyer / Links":"https://example.test/project-drawing"}};
  const sheet={...common,sourceSystem:"sheets",sourceKey:"sample-peer",sourceUrl:"https://example.test/facility",revision:"one",
    visibility:"restricted",facts:{"Power availability":"Private peer reading","Flyer / Links":"https://example.test/private-annex"}};
  const a=(await importAcquisitionRecords(db,"fixture","project",{records:[asana]})).sites[0];
  const b=(await importAcquisitionRecords(db,"fixture","peer",{records:[sheet]})).sites[0];
  await reviewIdentity(db,"reviewer",{siteId:a,otherId:b,siteVersion:1,otherVersion:1,action:"set",expectedRevision:0,relation:"same_place",reason:"Reviewed premises identity."});
  const run=()=>runPropertyResearchJobs(db,catalog);
  assert.equal((await run()).completed,1);
  const first=await readProjectResearchPacket(db,a,scope);
  assert.equal(first.state,"ready");
  assert.match(JSON.stringify(first.report),/Project source service reading/);
  assert.doesNotMatch(JSON.stringify(first.report),/Private peer|private-annex/);
  assert.match(JSON.stringify(first.report?.sourceDocuments),/project-drawing/);
  assert.match(JSON.stringify((await readPropertyResearch(db,a,catalog)).report?.sourceDocuments),/private-annex/);
  await assert.rejects(readProjectResearchPacket(db,b,scope),/not found/);
  await importAcquisitionRecords(db,"fixture","peer-refresh",{records:[{...sheet,revision:"two",facts:{"Power availability":"Updated private peer reading"},observedAt:"2030-01-02T12:00:00Z"}]});
  assert.equal((await readPropertyResearch(db,a,catalog)).state,"pending");
  assert.deepEqual(await readProjectResearchPacket(db,a,scope),first);
  assert.equal((await run()).completed,1);
  assert.deepEqual(await readProjectResearchPacket(db,a,scope),first);
  await importAcquisitionRecords(db,"fixture","own-refresh",{records:[{...asana,revision:"two",facts:{"Power availability":"Updated project reading"},observedAt:"2030-01-03T12:00:00Z"}]});
  assert.equal((await readProjectResearchPacket(db,a,scope)).state,"pending");
  assert.equal((await run()).completed,1);
  assert.match(JSON.stringify((await readProjectResearchPacket(db,a,scope)).report),/Updated project reading/);
  await db.query("DELETE FROM acq_source_summaries WHERE site_id=$1",[a]);
  await assert.rejects(readProjectResearchPacket(db,a,scope),/not found/);
});
