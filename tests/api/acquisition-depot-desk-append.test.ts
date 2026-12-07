import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import test, {type TestContext} from "node:test";
import {plan} from "../helpers/depotLayoutFixture";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {InputError} from "../../lib/actions/text";
import {deskCommand,type DeskAssessment} from "../../lib/acquisition/depotDeskTypes";
import {readDeskAssessments,runDeskCommand} from "../../lib/acquisition/depotDeskStore";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {memorySql} from "../helpers/sql";

const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const date=(days:number)=>new Date(Date.now()+days*86_400_000).toISOString();

async function setup(t:TestContext) {
  const sql=await memorySql(t);
  for(const name of readdirSync("db/migrations").filter(name=>/^0(?:4\d|5[0-6])_/.test(name)).sort())
    await sql.exec(readFileSync("db/migrations/"+name,"utf8"));
  const record={sourceSystem:"sheets",sourceKey:"example-source:0:row2",revision:"first",recordKind:"lead",visibility:"restricted",
    siteName:"Example workshop",address:"Example industrial yard",market:"Example",uses:["Service Center"],observedAt:date(-5),
    sourceUrl:"https://docs.google.com/spreadsheets/d/example-source/edit",facts:{Status:"LOI Pursuit"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"fixture","seed-referral",{records:[record]});
  const run=async(command:unknown)=>(await runDeskCommand(sql,deskCommand.parse(command))).records;
  const binding={siteId,sourceSystem:record.sourceSystem,sourceKey:record.sourceKey,revision:record.revision};
  const [resolved]=await run({action:"resolveDesk",sources:[binding]});
  const base={...binding,siteVersion:resolved.siteVersion,sourceEpoch:resolved.sourceEpoch};
  const resourceHash=hash("fictional-work-order");
  const owner={kind:"intake",asOf:date(-2).slice(0,10),note:"Owner's recorded terms.",question:"Which gate is included?",
    resourceHash,documents:[],citations:[]};
  const independent={kind:"source-review",asOf:date(-4).slice(0,10),note:"Public site plan depicts two entrances.",question:"Measure the clear opening.",
    citations:[{label:"Published plan",url:"https://example.test/site-plan"}],documents:[],basis:"Published drawing."};
  const grant={action:"deskReader",resourceHash,reader:"fixture-owner",allowed:true,checkedAt:date(0),permissionSnapshotHash:hash("example permission")};
  const save=(assessment:unknown,expectedHash:string|null=null)=>run({action:"saveDesk",changes:[{...base,expectedHash,assessment}]});
  const views=(reader="fixture-owner")=>readDeskAssessments(sql,siteId,reader);
  const current=async()=>(await sql.query<{assessment:DeskAssessment;record_hash:string}>(`SELECT assessment,record_hash FROM acq_depot_desk_assessments
    WHERE site_id=$1 ORDER BY id DESC`,[siteId])).rows;
  const preview=async(patch:unknown)=>{
    const [receipt]=await run({action:"previewDeskPatch",changes:[{...bindingSelector,patch}]});
    const {idx,...target}=receipt;
    assert.equal(idx,0);
    return {...target,patch};
  };
  const bindingSelector={siteId,sourceSystem:record.sourceSystem,sourceKey:record.sourceKey};
  const apply=(change:unknown)=>run({action:"patchDesk",changes:[change]});
  const addition={kind:"work-order",reader:grant.reader,resourceHash,asOf:date(0).slice(0,10),
    note:"Desk review found a second access drawing.",question:"Is the second gate included?",citations:[{label:"Dated source",url:"https://example.test/access"}]};
  return {preview,apply,addition,sql,siteId,record,run,base,resourceHash,owner,independent,grant,save,views,current};
}

const conflict=(e:unknown)=>e instanceof InputError && e.status===409;
const refused=(e:unknown)=>e instanceof InputError && [403,409].includes(e.status);

test("work-order preview, append and replay preserve revisions, evidence dates and reader scope",async t=>{
  const f=await setup(t);
  const oldCitation={label:"Original plan",url:"https://example.test/original"};
  const owner={...f.owner,citations:[oldCitation]};
  const [initial]=await f.save({independent:f.independent,privateWorkOrder:owner});
  await assert.rejects(()=>f.preview(f.addition),refused);
  await f.run(f.grant);
  await assert.rejects(()=>f.preview({...f.addition,resourceHash:hash("unrelated workbook")}),refused);
  const change=await f.preview(f.addition);
  assert.equal(change.expectedHash,initial.hash);
  assert.equal(typeof change.targetHash,"string");
  assert.equal((await f.current()).length,1);
  const {patch,...receipt}=change;
  assert.doesNotMatch(JSON.stringify(receipt),/Owner's recorded|two entrances|second access/);
  await assert.rejects(()=>f.apply({...change,targetHash:hash("different target")}),conflict);
  await assert.rejects(()=>f.apply({...change,expectedHash:hash("different baseline")}),conflict);
  await assert.rejects(()=>f.apply({...change,sourceEpoch:String(BigInt(f.base.sourceEpoch)+1n)}),conflict);
  await assert.rejects(()=>f.apply({...change,revision:"unrelated revision"}),conflict);
  await assert.rejects(()=>f.run({action:"patchDesk",changes:[change,change]}),conflict);
  assert.equal((await f.current()).length,1);
  const [written]=await f.apply(change);
  assert.equal(written.hash,change.targetHash);
  assert.equal(written.replayed,false);
  const [retry]=await f.apply(change);
  assert.equal(retry.hash,written.hash);
  assert.equal(retry.replayed,true);
  const rows=await f.current();
  assert.equal(rows.length,2);
  assert.deepEqual(rows[0].assessment.independent,f.independent);
  assert.deepEqual(rows[1].assessment.privateWorkOrder,owner);
  const amended=rows[0].assessment.privateWorkOrder!;
  assert.equal(amended.asOf,owner.asOf);
  assert.equal(amended.resourceHash,owner.resourceHash);
  for (const piece of [owner.note,f.addition.note,f.addition.asOf]) assert.ok(amended.note.includes(piece));
  for (const piece of [owner.question,f.addition.question]) assert.ok(amended.question.includes(piece));
  assert.deepEqual(new Set(amended.citations.map(c=>c.url)),new Set([oldCitation.url,f.addition.citations[0].url]));
  assert.equal((await f.views())[0].note,amended.note);
  assert.deepEqual((await f.views("another-reader")).map(v=>v.note),[f.independent.note]);
  await f.run({...f.grant,allowed:false,checkedAt:new Date(Date.now()+300).toISOString()});
  assert.deepEqual((await f.views()).map(v=>v.note),[f.independent.note]);
  await assert.rejects(()=>f.apply(change),refused);
  await f.run({...f.grant,checkedAt:new Date(Date.now()+600).toISOString()});
  await importAcquisitionRecords(f.sql,"fixture","correct-referral",{records:[{...f.record,revision:"second",observedAt:date(1)}]});
  await assert.rejects(()=>f.apply(change),conflict);
  assert.equal((await f.current()).length,2);
});

test("appending to a work order retains withheld dates and the outstanding publisher edition check",async t=>{
  const f=await setup(t);
  const publisher={url:f.independent.citations[0].url,sha256:hash("original edition")};
  const independent={...f.independent,recheck:{until:date(4),editions:[publisher]}};
  const owner={...f.owner,asOf:date(-40).slice(0,10)};
  await f.save({independent,privateWorkOrder:owner});
  await f.run(f.grant);
  const [pending]=await f.run({action:"claimDeskCheck"});
  const change=await f.preview(f.addition);
  await f.apply(change);
  const [checked]=await f.run({action:"finishDeskCheck",lease:pending.lease,observed:{kind:"publisher",hashes:[publisher.sha256]}});
  assert.equal(checked.recorded,1);
  assert.deepEqual((await f.views()).map(v=>v.note),[independent.note]);
  const [row]=await f.current();
  assert.equal(row.assessment.privateWorkOrder?.asOf,owner.asOf);
  assert.deepEqual(row.assessment.independent,independent);
  await f.sql.query("UPDATE acq_receipts SET result=result||jsonb_build_object('dueAt',now()-interval '1 minute') WHERE actor='depot-desk-recheck' AND operation='publisher'");
  const [due]=await f.run({action:"claimDeskCheck"});
  await f.run({action:"finishDeskCheck",lease:due.lease,observed:{kind:"changed"}});
  await f.apply(await f.preview({...f.addition,note:"Later desk observation."}));
  assert.equal((await f.views()).some(v=>v.note),false);
  assert.deepEqual(await f.run({action:"claimDeskCheck"}),[]);
});

test("a layout append needs the currently matched publisher page and remains bound to that edition",async t=>{
  const f=await setup(t);
  await f.save({independent:f.independent,privateWorkOrder:f.owner});
  const document=async(command:unknown)=>runDepotDocumentCommand(f.sql,depotJobCommand.parse(command));
  const {ids:[jobId]}=await document({action:"register",records:[{sourceSystem:f.record.sourceSystem,sourceKey:f.record.sourceKey,
    sourceCell:f.record.sourceUrl,revision:f.record.revision,locator:"https://example.test/exhibit.pdf",rightsBasis:"Internal factual review",
    origin:"publisher",sourceDate:f.independent.asOf,matchBasis:"Fictional premises"}]}) as {ids:string[]};
  const sha256=hash("fixture page edition");
  const {jobs:[job]}=await document({action:"claim",limit:1}) as {jobs:{revision:string;leaseToken:string;locatorHash:string}[]};
  await document({action:"complete",jobId,leaseToken:job.leaseToken,revision:job.revision,locatorHash:job.locatorHash,result:{
    status:"needs_review",sha256,mimeType:"application/pdf",pageCount:1,reason:"Premises review pending.",pages:[]}});
  const layoutPatch=(resultId:string,page=1)=>({kind:"layout",layout:{...plan,jobId,resultId,page},sha256});
  await assert.rejects(()=>f.preview(layoutPatch(job.leaseToken)),conflict);
  const {resultId}=await document({action:"reviewPages",jobId,revision:job.revision,expectedResultId:job.leaseToken,sha256,
    reviewer:"Example reviewer",pages:[{page:1,width:200,height:200,rationale:"Matched the sample premises.",regions:[]}]}) as {resultId:string};
  await assert.rejects(()=>f.preview(layoutPatch(resultId,2)),conflict);
  await assert.rejects(()=>f.preview({...layoutPatch(resultId),sha256:hash("other edition")}),conflict);
  const change=await f.preview(layoutPatch(resultId));
  await f.sql.query("UPDATE acq_depot_documents SET origin='source' WHERE id=$1",[jobId]);
  await assert.rejects(()=>f.apply(change),refused);
  await f.sql.query("UPDATE acq_depot_documents SET origin='publisher' WHERE id=$1",[jobId]);
  const [written]=await f.apply(change);
  const [row]=await f.current();
  assert.deepEqual(row.assessment.privateWorkOrder,f.owner);
  assert.deepEqual(row.assessment.independent,{...f.independent,layout:layoutPatch(resultId).layout,documents:[{jobId,sha256}]});
  assert.equal((await f.views())[0].layout?.resultId,resultId);
  assert.equal((await f.apply(change))[0].hash,written.hash);
  await assert.rejects(()=>f.preview({...layoutPatch(resultId),layout:{...layoutPatch(resultId).layout,vehicle:"Different vehicle"}}),conflict);
  await document({action:"revoke",jobId,revision:job.revision});
  assert.equal((await f.views())[0].withheld,true);
  assert.equal((await f.views())[0].layout,undefined);
  await assert.rejects(()=>f.apply(change),refused);
  assert.equal((await f.current()).length,2);
});

test("preview and application require a custodian and an existing private reader for work-order changes",async t=>{
  const {POST}=await import("../../lib/api/handlers/acquisition/depot-desk");
  const token="fixture-worker".repeat(3),release="1".repeat(40);
  const custodian="fixture-custodian".repeat(3);
  for(const [key,value] of Object.entries({ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256:hash(token),ACQUISITION_IMPORT_TOKEN_SHA256:hash(custodian),
    VERCEL_GIT_COMMIT_SHA:release,AUTH_USERS:"[]",ACQUISITION_PRIVATE_VIEWERS:""})) {
    const prior=process.env[key];
    process.env[key]=value;
    t.after(()=>{if(prior===undefined) delete process.env[key]; else process.env[key]=prior;});
  }
  const patch={kind:"work-order",reader:"fixture-owner",resourceHash:hash("fixture"),asOf:date(0).slice(0,10),note:"Additional finding.",question:"Confirm access.",citations:[]};
  const change={sourceSystem:"sheets",sourceKey:"example-source",siteId:randomUUID(),patch};
  for(const command of [
    {action:"previewDeskPatch",changes:[change]},
    {action:"patchDesk",changes:[{...change,revision:"first",siteVersion:1,sourceEpoch:"1",expectedHash:hash("old"),targetHash:hash("new")}]},
  ]) {
    for (const bearer of [token,custodian]) {
      const result=await POST(new Request("https://example.test/api/acquisition/depot-desk-research",{
        method:"POST",headers:{Authorization:"Bearer "+bearer,"Content-Type":"application/json","X-Acquisition-Release":release},
        body:JSON.stringify(command)}));
      assert.equal(result.status,403);
      assert.match((await result.json()).error,bearer===token ? /custodian/ : /private source reader/);
    }
  }
});
