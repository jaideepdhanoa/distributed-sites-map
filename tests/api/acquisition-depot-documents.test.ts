import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {createHash} from "node:crypto";
import {memorySql} from "../helpers/sql";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {depotDocumentRead,depotDocumentStatus} from "../../lib/acquisition/depotDocumentRead";

test("backfills the source, leases once, retains an immutable reviewed result and withdraws expired or revoked evidence",async t=>{
  const sql=await memorySql(t);
  const migrate=(f:string)=>sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  for(const f of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-4])_/.test(f)).sort()) await migrate(f);
  const locator="https://example.org/site.pdf";
  const row={sourceSystem:"sheets",sourceKey:"example",revision:"r1",recordKind:"lead",visibility:"restricted",
    siteName:"Depot sample offer A",address:"Example unit A",observedAt:"2030-01-01T00:00:00Z",market:"Example",facts:{"Flyer / Links":locator}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"source","sample-a",{records:[row]});
  await migrate("055_acquisition_depot_documents.sql");
  const run=(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const list=async()=>{const r=await depotDocumentRead(sql,{siteId},null,null);if(Buffer.isBuffer(r)) throw Error();return r.documents;};
  assert.equal((await list())[0].status,"queued");
  const {jobs:[job]}=await run({action:"claim"}) as {jobs:Array<{jobId:string;leaseToken:string;rightsBasis:string;accessMode:string;locatorHash:string}>};
  assert.equal(job.accessMode,"public-source");
  assert.equal(job.locatorHash,createHash("sha256").update(locator).digest("hex"));
  assert.deepEqual(await run({action:"claim"}),{jobs:[]});
  const sha="a".repeat(64);
  const complete={action:"complete",jobId:job.jobId,leaseToken:job.leaseToken,revision:"r1",locatorHash:job.locatorHash,result:{
    status:"needs_review",sha256:sha,mimeType:"application/pdf",pageCount:2,pages:[],reason:"Multi-offer document requires a premises match."}};
  assert.deepEqual(await run(complete),{completed:1,replayed:false});
  assert.deepEqual(await run(complete),{completed:1,replayed:true});
  assert.deepEqual((await list())[0].pages,[]);
  const region={kind:"service",text:"A bay door is shown on the east face.",box:[0.1,0.2,0.4,0.6]};
  const review={action:"reviewPages",jobId:job.jobId,revision:"r1",expectedResultId:job.leaseToken,sha256:sha,
    reviewer:"Internal review",pages:[{page:2,width:800,height:600,rationale:"Labeled suite, entrance and position match offered unit.",regions:[region]}]};
  await assert.rejects(()=>run({...review,sha256:"b".repeat(64)}));
  const verified=await run(review) as {resultId:string};
  assert.deepEqual(await run(review),{resultId:verified.resultId,replayed:true});
  assert.deepEqual((await list())[0].pages[0].regions,[{...region,basis:"reviewed"}]);
  let status=await depotDocumentStatus(sql);
  assert.equal(status.counts.referralsWithMatchedPages,1);
  assert.equal(status.counts.eligibleReferrals,1);
  await sql.query("UPDATE acq_depot_documents SET due_at=now()-interval '1 day' WHERE id=$1",[job.jobId]);
  assert.deepEqual((await list())[0].pages,[]);
  const {jobs:[retry]}=await run({action:"claim"}) as {jobs:Array<{leaseToken:string}>};
  await run({...complete,leaseToken:retry.leaseToken});
  assert.equal((await list())[0].resultId,verified.resultId);
  const obs={action:"observeLinks",records:[{sourceSystem:"sheets",sourceKey:"example",revision:"r1",sourceCell:"Flyer / Links",locator}]};
  assert.equal((await run(obs) as {observed:number}).observed,1);
  assert.equal((await list())[0].resultId,verified.resultId);
  await run({action:"revoke",jobId:job.jobId,revision:"r1"});
  assert.deepEqual(await list(),[]);
  assert.equal((await run(obs) as {held:number}).held,1);
  assert.deepEqual(await run({action:"claim"}),{jobs:[]});
  assert.deepEqual((await depotDocumentStatus(sql)).counts.referralsWithoutReferences,1);
  await importAcquisitionRecords(sql,"source","sample-b",{records:[{...row,revision:"r2",observedAt:"2030-01-02T00:00:00Z",facts:{"Flyer":"Example-v2.pdf"}}]});
  assert.equal((await list())[0].revision,"r2");
  assert.equal((await list())[0].status,"needs_review");
  const publisher={sourceSystem:"sheets",sourceKey:"example",revision:"r2",sourceCell:"Offer row",
    locator:"https://example.org/publisher.pdf",title:"Independently sourced plan",origin:"publisher",sourceDate:"2030-01-03",
    matchBasis:"Matching offered suite, building and lane",rightsBasis:"Internal original-document review",allowPageImages:false};
  const registered=await run({action:"register",records:[publisher]}) as {ids:string[]};
  const repeat=await run({action:"register",records:[publisher]}) as {ids:string[]};
  assert.deepEqual(registered.ids,repeat.ids);
  const docs=await list();
  assert.equal(docs.find(d=>d.id===registered.ids[0])?.origin,"publisher");
  assert.equal(docs.find(d=>d.id===registered.ids[0])?.matchBasis,publisher.matchBasis);
  await run({action:"observeLinks",records:[{sourceSystem:"sheets",sourceKey:"example",revision:"r2",sourceCell:"Offer row",locator:publisher.locator}]});
  assert.equal((await list()).find(d=>d.id===registered.ids[0])?.rightsBasis,publisher.rightsBasis);
  const resolved=await run({action:"resolve",sources:[{sourceSystem:"sheets",sourceKey:"example"}]}) as {sources:{revision:string;siteId:string}[]};
  assert.equal(resolved.sources[0].revision,"r2");assert.equal(resolved.sources[0].siteId,siteId);
  await run({action:"revoke",jobId:registered.ids[0],revision:"r2"});
  await assert.rejects(()=>run(complete));
  const attachment="https://app.asana.com/app/asana/-/get_asset?asset_id=123";
  const fixture={...row,sourceSystem:"asana",sourceKey:"987",siteName:"Fabricated garage",
    sourceUrl:"https://app.asana.com/1/11/project/22/task/987",facts:{"Attachment 1":"plan.pdf "+attachment,"Site plan":"Option A https://example.org/a.pdf, option B https://example.org/b.pdf."}};
  await importAcquisitionRecords(sql,"source","attachment-seed",{records:[fixture]});
  const batch=await run({action:"claim",limit:8}) as {jobs:{accessMode:string;locator:string;sourceUrl?:string}[]};
  assert.equal(batch.jobs.length,3);
  assert.equal(batch.jobs.find(x=>x.locator===attachment)?.accessMode,"asana-task");
  assert.equal(batch.jobs.find(x=>x.locator===attachment)?.sourceUrl,fixture.sourceUrl);
  assert.deepEqual(batch.jobs.filter(x=>x.accessMode==="public-source").map(x=>x.locator).sort(),["https://example.org/a.pdf","https://example.org/b.pdf"]);
  assert.ok(batch.jobs.filter(x=>x.accessMode==="public-source").every(x=>!x.sourceUrl));
});
