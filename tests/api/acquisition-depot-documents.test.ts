import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {createHash} from "node:crypto";
import {memorySql} from "../helpers/sql";
import {jobs} from "../../lib/api/handlers/acquisition/depot-documents";
import { manualReferral } from "../../lib/acquisition/manualReferral";
import {addAcquisitionEvidence,importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {layoutSourcePages} from "../../lib/acquisition/depotLayoutReadiness";
import {depotDocumentRead,depotDocumentStatus} from "../../lib/acquisition/depotDocumentRead";

test("backfills the source, leases once, retains an immutable reviewed result and withdraws expired or revoked evidence",async t=>{
  const sql=await memorySql(t);
  const migrate=(f:string)=>sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  for(const f of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-4])_/.test(f)).sort()) await migrate(f);
  const locator="https://example.org/listing", file="https://example.org/site.pdf";
  const row={sourceSystem:"sheets",sourceKey:"example",sourceUrl:"https://example.org/sheet",revision:"r1",recordKind:"lead",visibility:"restricted",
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
    status:"needs_review",sha256:sha,mimeType:"application/pdf",pageCount:2,pages:[{page:2,width:800,height:600,source:"text",match:"unresolved",regions:[],originalUrl:file}],reason:"Multi-offer document requires a premises match."}};
  assert.deepEqual(await run(complete),{completed:1,replayed:false});
  assert.deepEqual(await run(complete),{completed:1,replayed:true});
  assert.deepEqual((await list())[0].pages,[]);
  const region={kind:"service",text:"A bay door is shown on the east face. Gate width is marked on the dock approach.",box:[0.1,0.2,0.4,0.6]};
  const review={action:"reviewPages",jobId:job.jobId,revision:"r1",expectedResultId:job.leaseToken,sha256:sha,
    reviewer:"Internal review",pages:[{page:2,width:800,height:600,rationale:"Labeled suite, entrance and position match offered unit.",regions:[region]}]};
  await assert.rejects(()=>run({...review,sha256:"b".repeat(64)}));
  const verified=await run(review) as {resultId:string};
  assert.deepEqual(await run(review),{resultId:verified.resultId,replayed:true});
  assert.deepEqual((await list())[0].pages[0].regions,[{...region,basis:"reviewed"}]);
  const [readback]=await list();
  assert.deepEqual(layoutSourcePages(readback).map(p=>[p.resultId,p.page,p.passages.route]),[[verified.resultId,2,0]]);
  await assert.rejects(depotDocumentRead(sql,{siteId},{workspaceId:"101",projectId:"102"},null),/property or page was not found/i);
  assert.equal(readback.documentHref,file);
  assert.equal(readback.listingHref,locator);
  assert.ok(!("originalUrl" in readback.pages[0]));
  let status=await depotDocumentStatus(sql);
  assert.equal(status.counts.referralsWithMatchedPages,1);
  assert.equal(status.counts.eligibleReferrals,1);
  await sql.query("UPDATE acq_depot_documents SET due_at=now()-interval '1 day' WHERE id=$1",[job.jobId]);
  assert.deepEqual((await list())[0].pages,[]);
  assert.deepEqual((await list()).flatMap(layoutSourcePages),[]);
  const {jobs:[retry]}=await run({action:"claim"}) as {jobs:Array<{leaseToken:string}>};
  await run({...complete,leaseToken:retry.leaseToken});
  assert.equal((await list())[0].resultId,verified.resultId);
  const obs={action:"observeLinks",records:[{sourceSystem:"sheets",sourceKey:"example",revision:"r1",sourceCell:"Flyer / Links",locator}]};
  assert.equal((await run(obs) as {observed:number}).observed,1);
  assert.equal((await list())[0].resultId,verified.resultId);
  await run({action:"revoke",jobId:job.jobId,revision:"r1"});
  assert.deepEqual(await list(),[]);
  assert.deepEqual((await list()).flatMap(layoutSourcePages),[]);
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

test("holds every binding of an expressly restricted original until scoped written consent and fresh processing",async t=>{
  const sql=await memorySql(t);
  for(const name of readdirSync("db/migrations").filter(name=>/^0(?:4\d|5[0-5])_/.test(name)).sort()) {
    await sql.exec(readFileSync("db/migrations/"+name,"utf8"));
  }
  const run=(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const locator="https://example.org/held.pdf",sha="c".repeat(64);
  const seed={sourceSystem:"sheets",sourceUrl:"https://example.org/sheet",revision:"r1",recordKind:"lead",visibility:"restricted",market:"Example",
    observedAt:"2030-01-01T00:00:00Z",address:"Example premises",facts:{"Flyer":locator}};
  await importAcquisitionRecords(sql,"source","hold-seed",{records:[
    {...seed,sourceKey:"held-a",siteName:"Synthetic A"},{...seed,sourceKey:"held-b",siteName:"Synthetic B"}]});
  type Lease={jobId:string;leaseToken:string;revision:string;locatorHash:string;rightsBasis:string;sourceKey:string;
    writtenConsent:{sha256:string;basis:string;reference:string}|null;allowPageImages:boolean};
  const lease=async()=>((await run({action:"claim",limit:8})) as {jobs:Lease[]}).jobs;
  const [a,b]=await lease();
  const extracted={status:"extracted",sha256:sha,mimeType:"application/pdf",pageCount:1,
    pages:[{page:1,width:100,height:100,match:"matched",source:"text",regions:[{kind:"service",text:"Bay",box:[0,0,1,1]}]}]};
  const done=(j:Lease,result:object)=>run({action:"complete",jobId:j.jobId,leaseToken:j.leaseToken,revision:j.revision,locatorHash:j.locatorHash,result});
  await done(a,{...extracted,rightsBasis:a.rightsBasis});
  const held={status:"needs_review",sha256:sha,pageCount:1,mimeType:"application/pdf",reason:"Source restricts use or disclosure without written consent.",pages:[]};
  await done(b,held);
  assert.deepEqual(await done(b,held),{completed:1,replayed:true});
  const inspect=async()=>((await run({action:"inspect",jobIds:[a.jobId,b.jobId]})) as {
    documents:{jobId:string;rightsHeld:boolean;sha256:string;pages:unknown;resultId:string|null}[]}).documents;
  assert.ok((await inspect()).every(d=>d.rightsHeld && d.sha256===sha && !d.pages && !d.resultId));
  assert.equal((await depotDocumentStatus(sql)).counts.rightsHeld,2);
  assert.deepEqual(await lease(),[]);
  const record={sourceSystem:"sheets",sourceKey:a.sourceKey,revision:"r1",sourceCell:"Flyer",locator,rightsBasis:"New generic rights",allowSharedProperty:true};
  assert.equal((await run({action:"register",records:[record]}) as {held:number}).held,1);
  await assert.rejects(()=>run({action:"reviewPages",jobId:a.jobId,revision:"r1",expectedResultId:a.leaseToken,sha256:sha,
    reviewer:"Review custodian",pages:[{page:1,rationale:"Example match",regions:[]}]}));
  const consent={action:"consent",jobId:a.jobId,revision:"r1",sha256:sha,basis:"Written owner permission for internal review",reference:"Private permission record A"};
  await assert.rejects(()=>run({...consent,sha256:"b".repeat(64)}));
  await run(consent);
  assert.deepEqual(await run(consent),{consented:1,replayed:true});
  const jobs=await lease();assert.equal(jobs.length,1);
  const only=jobs[0];
  assert.equal(only.jobId,a.jobId);assert.equal(only.allowPageImages,false);
  assert.deepEqual(only.writtenConsent,{sha256:sha,basis:consent.basis,reference:consent.reference});
  await done(only,{...extracted,rightsBasis:only.rightsBasis});
  const docs=await inspect();
  assert.ok(docs.find(d=>d.jobId===a.jobId)?.resultId);
  assert.equal(docs.find(d=>d.jobId===b.jobId)?.resultId,null);
  assert.equal((await depotDocumentStatus(sql)).counts.rightsHeld,1);
});

test("limits standing Drive access to the current native worksheet and withdraws policy-only evidence",async t=>{
  const sql=await memorySql(t);
  for(const name of readdirSync("db/migrations").filter(name=>/^0(?:4\d|5[0-5])_/.test(name)).sort()) {
    await sql.exec(readFileSync("db/migrations/"+name,"utf8"));
  }
  const run=(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const book="ExampleWorkbook0001",sheet=book+":41",other=book+":42",base="https://docs.google.com/spreadsheets/d/"+book+"/edit#gid=";
  const urlA="https://drive.google.com/file/d/firstExampleDoc001/view",urlB="https://drive.google.com/open?id=secondExampleFile002";
  const row={sourceKey:sheet+":id:1",sourceSystem:"sheets",sourceUrl:base+"41",market:"Example",siteName:"Example One",revision:"a",
    observedAt:"2030-02-01T00:00:00Z",recordKind:"lead",facts:{"Flyer / Links":"Original brochure"}};
  await importAcquisitionRecords(sql,"source","worksheet",{records:[row,{...row,sourceKey:other+":id:1",sourceUrl:base+"42",siteName:"Other offer"}]});
  const policy={action:"setWorksheetPolicy",sourceSystem:"sheets",sourceKey:row.sourceKey,revision:"a",nativeWorksheet:sheet,sourceCell:base+"41&range=B2",rightsBasis:"Owner permitted internal original-document review."};
  assert.deepEqual(await run({...policy,nativeWorksheet:other}),{configured:0,held:1});
  assert.deepEqual(await run(policy),{configured:1,held:0});
  const record={sourceSystem:"sheets",sourceKey:row.sourceKey,revision:"a",sourceCell:base+"41&range=D2",sourceValue:"Original brochure",locator:urlA};
  assert.ok(!depotJobCommand.safeParse({action:"observeLinks",nativePolicy:true,records:[{...record,origin:"publisher",sourceDate:"2030-02-01",matchBasis:"Example",rightsBasis:"Owner"}]}).success);
  const richer={...record,nativeWorksheet:sheet,rightsBasis:policy.rightsBasis};
  assert.equal((await run({action:"observeLinks",nativePolicy:true,records:[{...richer,sourceCell:base+"42&range=B2"}]}) as {held:number}).held,1);
  const got=await run({action:"observeLinks",records:[record]}) as {ids:string[]};
  const second=await run({action:"observeLinks",nativePolicy:true,records:[richer]}) as {ids:string[]};
  assert.deepEqual(got.ids,second.ids);
  const elsewhere={...record,sourceKey:other+":id:1",sourceCell:base+"42&range=D2"};
  const otherReg=await run({action:"observeLinks",records:[elsewhere]}) as {ids:string[]};
  type L={jobId:string;accessMode:string;allowPageImages:boolean;rightsBasis:string;revision:string};
  const claim=async()=>((await run({action:"claim",limit:8})) as {jobs:L[]}).jobs;
  const batch=await claim();
  assert.equal(batch.find(d=>d.jobId===got.ids[0])?.accessMode,"registered");
  assert.equal(batch.find(d=>d.jobId===got.ids[0])?.allowPageImages,false);
  assert.equal(batch.find(d=>d.jobId===otherReg.ids[0])?.accessMode,"public-source");
  await importAcquisitionRecords(sql,"source","new-referral",{records:[{...row,sourceKey:sheet+":id:2",siteName:"Example Two",
    revision:"b",facts:{"Flyer / Links":urlB}}]});
  const auto=await claim();
  assert.equal(auto.filter(d=>d.accessMode==="registered" && d.rightsBasis===policy.rightsBasis).length,1);
  await run({action:"withdrawWorksheetPolicy",nativeWorksheet:sheet});
  assert.deepEqual(await run(policy),{configured:0,held:1});
  assert.equal((await run({action:"observeLinks",nativePolicy:true,records:[richer]}) as {held:number}).held,1);
  const rows=await sql.query<{rights_basis:string|null;allow_shared_property:boolean}>("SELECT rights_basis,allow_shared_property FROM acq_depot_documents WHERE native_worksheet=$1",[sheet]);
  assert.ok(rows.rows.length>=2 && rows.rows.every(d=>!d.rights_basis && !d.allow_shared_property));
  const outside=await sql.query<{status:string}>("SELECT status FROM acq_depot_documents WHERE id=$1",[otherReg.ids[0]]);
  assert.equal(outside.rows[0].status,"processing");
});

test("progress reconciles exact current and historical receipt IDs without disclosing their source or content",async t=>{
  const sql=await memorySql(t);
  for(const name of readdirSync("db/migrations").filter(n=>/^0(?:4\d|5[0-5])_/.test(n)).sort()) {
    await sql.exec(readFileSync("db/migrations/"+name,"utf8"));
  }
  const states=["queued","processing","unavailable","unsupported","extracted","needs_review","revoked"];
  const records=states.map((state,index)=>({
    sourceSystem:"sheets",sourceKey:"receipt-"+state,sourceUrl:"https://example.org/source",siteName:"Sample offer "+index,
    recordKind:"lead",market:"Example",revision:"r1",observedAt:"2030-01-01T00:00:00Z",
    facts:{"Flyer / Links":"https://example.org/private-"+index+".pdf"}
  }));
  await importAcquisitionRecords(sql,"source","progress-fixtures",{records});
  const sha="c".repeat(64);
  await sql.query("INSERT INTO acq_depot_document_rights_holds(sha256) VALUES($1)",[sha]);
  const expected=[];
  for(const [i,status] of states.entries()) {
    const {rows:[row]}=await sql.query<{id:string}>(`UPDATE acq_depot_documents SET status=$2,attempts=$3,
      reason='Sensitive worker detail',rights_basis=$4,blocked_sha256=$5 WHERE source_key=$1 RETURNING id`,
      [records[i].sourceKey,status,i,status==="revoked"?null:"Sample permission",status==="needs_review"?sha:null]);
    expected.push({jobId:row.id,status,attempts:i,hasRightsBasis:status!=="revoked",rightsHeld:status==="needs_review",currentBinding:true});
  }
  const ids=expected.map(r=>r.jobId);
  const run=(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const progress=(selection:string[])=>run({action:"progress",jobIds:selection});
  const unknown="10000000-0000-4000-8000-000000000001";
  const linkOnly=await run({action:"register",records:[{sourceSystem:"sheets",sourceKey:records[0].sourceKey,revision:"r1",
    sourceCell:"Offer source",origin:"publisher",sourceDate:"2030-01-01",matchBasis:"Synthetic offer reference",
    locator:"https://example.org/consent-needed.pdf",title:"Synthetic locator"}]}) as {ids:string[]};
  assert.deepEqual(await progress(linkOnly.ids),{documents:[{jobId:linkOnly.ids[0],status:"needs_review",attempts:0,
    hasRightsBasis:false,rightsHeld:false,currentBinding:true}]});
  assert.deepEqual(await progress([unknown]),{documents:[]});
  assert.deepEqual(await progress([ids[0],ids[0],unknown]),{documents:[expected[0]]});
  const sorted=()=>[...expected].sort((a,b)=>a.jobId.localeCompare(b.jobId));
  assert.deepEqual(await progress(ids),{documents:sorted()});
  const queued=records[0];
  await importAcquisitionRecords(sql,"source","changed-progress-source",{records:[{...queued,revision:"r2",observedAt:"2030-01-02T00:00:00Z"}]});
  expected[0].currentBinding=false;
  assert.deepEqual(await progress(ids),{documents:sorted()});
  assert.deepEqual(await run({action:"inspect",jobIds:[ids[0],ids[2],ids[6]]}),{documents:[]});
  for(const invalid of [[],["invalid"],Array(41).fill(ids[0])]) {
    assert.equal(depotJobCommand.safeParse({action:"progress",jobIds:invalid}).success,false);
  }
});

test("progress rejects the scheduled worker credential even on the current release",async t=>{
  const token="synthetic-worker-token-for-progress-only";
  const release="7".repeat(40);
  const values={ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256:createHash("sha256").update(token).digest("hex"),
    VERCEL_GIT_COMMIT_SHA:release,VERCEL_ENV:"production"};
  for(const [key,value] of Object.entries(values)) {
    const old=process.env[key];process.env[key]=value;
    t.after(()=>{if(old===undefined) delete process.env[key];else process.env[key]=old;});
  }
  const call=(authorization:string,releasePin:string)=>jobs(new Request("https://example.org/api/acquisition/depot-document-jobs",{
    method:"POST",headers:{Authorization:authorization,"X-Acquisition-Release":releasePin},
    body:JSON.stringify({action:"progress",jobIds:["10000000-0000-4000-8000-000000000001"]})
  }));
  assert.equal((await call("",release)).status,403);
  assert.equal((await call("Bearer "+token,"8".repeat(40))).status,409);
  const denied=await call("Bearer "+token,release);
  assert.equal(denied.status,403);
  assert.match(await denied.text(),/source custodian/i);
});

test("adding an original to an existing offer enters the private document queue",async t=>{
  const sql=await memorySql(t);
  for(const file of readdirSync("db/migrations").filter(name=>/^0(?:4\d|5[0-5])_/.test(name)).sort()) {
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  }
  const blank={address:"100 Example Rd",name:"Example depot",market:"Example",sourceUrl:"",uses:"Parking",fact:"",reading:"",notes:""};
  const observedAt="2030-01-01T00:00:00Z";
  const saved=await addAcquisitionEvidence(sql,"reviewer","original-offer",{record:{
    ...manualReferral(blank),sourceKey:"offer",revision:"1",observedAt}});
  const url="https://example.org/depot-plan.pdf";
  const record=manualReferral({...blank,documentUrl:url});
  await addAcquisitionEvidence(sql,"reviewer","plan-evidence",{siteId:saved.siteId,expectedVersion:saved.version,record:{
    ...record,sourceKey:"original",revision:"1",observedAt}});
  const {rows}=await sql.query<{locator:string;status:string;allow_shared_property:boolean;allow_page_images:boolean}>(`
    SELECT locator,status,allow_shared_property,allow_page_images FROM acq_current_depot_documents WHERE site_id=$1`,[saved.siteId]);
  assert.deepEqual(rows,[{locator:url,status:"queued",allow_shared_property:false,allow_page_images:false}]);
});

test("claims by current offer priority across markets and recovers only a specific current failed attempt",async t=>{
  const sql=await memorySql(t);
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-5])_/.test(f)).sort())
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  const run=(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const sources=[
    {sourceKey:"closed",market:"Las Vegas",stage:"Dropped"},
    {sourceKey:"active",market:"Example City",stage:"LOI Pursuit"}
  ].map(s=>({sourceSystem:"sheets",sourceKey:s.sourceKey,revision:"r1",recordKind:"lead",visibility:"restricted",
    sourceUrl:"https://example.org/"+s.sourceKey,market:s.market,siteName:"Sample "+s.sourceKey,
    observedAt:"2030-01-01T00:00:00Z",facts:{Status:s.stage}}));
  await importAcquisitionRecords(sql,"source","offer-priority",{records:sources});
  const records=sources.map(s=>({sourceSystem:s.sourceSystem,sourceKey:s.sourceKey,revision:s.revision,sourceCell:s.sourceUrl,
    locator:s.sourceKey==="active"?"https://town.example/AgendaCenter/ViewFile/Item/12?fileID=34":"https://example.org/closed.pdf",
    rightsBasis:"Internal review of the source.",
    origin:"publisher",matchBasis:"Exact fictional premises",sourceDate:"2030-01-01"}));
  const {ids}=await run({action:"register",records}) as {ids:string[]};
  const lookup=records.map(r=>({sourceSystem:r.sourceSystem,sourceKey:r.sourceKey,revision:r.revision,sourceCell:r.sourceCell,
    locatorHash:createHash("sha256").update(r.locator).digest("hex")}));
  const open=lookup[1];
  const {documents}=await run({action:"sourceProgress",sources:[{...open,sourceCell:"wrong"},open]}) as
    {documents:{idx:number;jobId:string;siteId:string;status:string}[]};
  assert.deepEqual(documents.map(d=>[d.idx,d.jobId,d.status]),[[1,ids[1],"queued"]]);
  const sourcePin={action:"permitPublisherOriginal",jobId:ids[1],revision:open.revision,locatorHash:open.locatorHash};
  const municipalIssuer={publicationUrl:"https://town.example/AgendaCenter/meeting/12",originalSha256:"1".repeat(64)};
  await assert.rejects(()=>run(sourcePin));
  await assert.rejects(()=>run({...sourcePin,municipalIssuer:{...municipalIssuer,publicationUrl:"https://another.example/meeting"}}));
  await assert.rejects(()=>run({...sourcePin,municipalIssuer:{...municipalIssuer,publicationUrl:records[1].locator}}));
  const pin={...sourcePin,municipalIssuer};
  await assert.rejects(()=>run({...pin,locatorHash:"0".repeat(64)}));
  assert.deepEqual(await run(pin),{permitted:1});
  assert.deepEqual(await run(pin),{permitted:1});
  type Lease={jobId:string;revision:string;leaseToken:string;locatorHash:string;permittedPublisherFile:boolean;permittedMunicipalSha256:string|null};
  const claim=async()=>(await run({action:"claim",queuedOnly:true}) as {jobs:Lease[]}).jobs;
  assert.deepEqual(await run({action:"claim",queuedOnly:true,jobIds:["00000000-0000-4000-8000-000000000000"]}),{jobs:[]});
  const [first]=await claim();
  assert.equal(first.jobId,ids[1]);assert.equal(first.permittedPublisherFile,true);assert.equal(first.permittedMunicipalSha256,municipalIssuer.originalSha256);
  const failed={status:"unavailable",reason:"Fixture original requires source access.",pages:[]};
  const complete=(j:Lease)=>run({action:"complete",jobId:j.jobId,revision:j.revision,locatorHash:j.locatorHash,leaseToken:j.leaseToken,result:failed});
  await complete(first);
  const selected={jobId:first.jobId,revision:open.revision,locatorHash:open.locatorHash,attempts:1,status:"unavailable"};
  const retry=(s:typeof selected)=>run({action:"retrySources",sources:[s]});
  const none={queued:0,jobIds:[]};
  assert.deepEqual(await retry({...selected,attempts:0}),none);
  assert.deepEqual(await retry({...selected,revision:"r0"}),none);
  assert.deepEqual(await retry({...selected,locatorHash:"0".repeat(64)}),none);
  assert.deepEqual(await retry(selected),{queued:1,jobIds:[first.jobId]});
  assert.deepEqual(await retry(selected),none);
  const [second]=await claim();assert.equal(second.jobId,first.jobId);
  await complete(second);
  assert.deepEqual(await retry(selected),none);
  const {documents:[readback]}=await run({action:"sourceProgress",sources:[open]}) as
    {documents:{attempts:number;reason:string}[]};
  assert.deepEqual([readback.attempts,readback.reason],[2,failed.reason]);
  const [closed]=await claim();assert.equal(closed.jobId,ids[0]);assert.equal(closed.permittedPublisherFile,false);
  await sql.query("UPDATE acq_depot_documents SET due_at=now()-interval '1 minute' WHERE id=$1",[first.jobId]);
  assert.deepEqual(await claim(),[]);
  await run({action:"revoke",jobId:first.jobId,revision:"r1"});
  assert.deepEqual(await retry({...selected,attempts:2}),none);
});
