import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { readPropertyResearch, runPropertyResearchJobs } from "../../lib/acquisition/propertyResearchStore";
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
  await migration("054_acquisition_property_research.sql");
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
});
