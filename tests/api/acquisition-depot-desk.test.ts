import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {plan} from "../helpers/depotLayoutFixture";
import {memorySql} from "../helpers/sql";
import {deskCommand} from "../../lib/acquisition/depotDeskTypes";
import {readDeskAssessments,runDeskCommand} from "../../lib/acquisition/depotDeskStore";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";

const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
test("native, independently cited and private workbook evidence respect current bindings and grant intersections",async t=>{
  const sql=await memorySql(t);
  const files=readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-6])_/.test(f)).sort();
  for(const file of files.filter(f=>!f.startsWith("056_"))) await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  const record={sourceSystem:"sheets",sourceKey:"sample-book:0:row1",revision:"r1",sourceUrl:"https://docs.google.com/spreadsheets/d/sample-book/edit#gid=0&range=A2",
    recordKind:"lead",visibility:"restricted",siteName:"Example premises",address:"Example street",market:"Example",uses:["Service Center"],
    observedAt:"2026-11-30T12:00:00Z",facts:{Status:"LOI Pursuit"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"source","desk-fixture",{records:[record]});
  assert.deepEqual(await readDeskAssessments(sql,siteId,"example-reviewer"),[]);
  await sql.exec(readFileSync("db/migrations/"+files.find(f=>f.startsWith("056_"))!,"utf8"));
  const view=(user="reader")=>readDeskAssessments(sql,siteId,user);
  assert.match((await view())[0].question,/door and lift/);
  const run=async(cmd:unknown)=>runDeskCommand(sql,deskCommand.parse(cmd));
  const source={siteId,sourceSystem:record.sourceSystem,sourceKey:record.sourceKey,revision:record.revision};
  const {records:[bound]}=await run({action:"resolveDesk",sources:[source]}) as {records:{siteVersion:number;sourceEpoch:string}[]};
  const base={...source,siteVersion:bound.siteVersion,sourceEpoch:bound.sourceEpoch,expectedHash:null};
  const asOf=new Date().toISOString().slice(0,10),resourceHash=hash("fictional-workbook");
  const proof={kind:"source-review",asOf,note:"Public source floor-plan observation",question:"Confirm measured clearance.",
    citations:[{label:"Public source",url:"https://example.org/official"}],documents:[],basis:"Public original; private internal factual use only."};
  const personal={kind:"intake",asOf,note:"Owner-only working observation",question:"Private source follow-up",citations:[],documents:[],resourceHash};
  const update=(assessment:unknown,expectedHash:string|null=null)=>run({action:"saveDesk",changes:[{...base,expectedHash,assessment}]});
  const {records:[saved]}=await update({privateWorkOrder:personal,independent:proof}) as {records:{hash:string}[]};
  assert.equal((await view())[0].note,proof.note);
  const readerGrant={action:"deskReader",resourceHash,reader:"owner",checkedAt:new Date().toISOString(),permissionSnapshotHash:hash("native ACL"),allowed:true};
  await run(readerGrant);
  assert.deepEqual((await view("owner")).map(v=>[v.provenance,v.note]),[["work-order",personal.note],["independent",proof.note]]);
  assert.equal((await view("other"))[0].note,proof.note);
  await assert.rejects(()=>update({privateWorkOrder:personal},hash("conflicting edit")));
  const doc=async(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const {ids:[jobId]}=await doc({action:"register",records:[{sourceSystem:record.sourceSystem,sourceKey:record.sourceKey,sourceCell:record.sourceUrl,
    revision:record.revision,locator:"https://example.org/fixture.pdf",rightsBasis:"Factual review only",origin:"publisher",sourceDate:asOf,matchBasis:"Example offer"}]}) as {ids:string[]};
  const sha256=hash("fictional document"),withDoc={...proof,documents:[{jobId,sha256}]};
  const {records:[updated]}=await update({independent:withDoc},saved.hash) as {records:{hash:string}[]};
  const withheld=(await view())[0];
  assert.equal(withheld.note,null);assert.equal(withheld.withheld,true);assert.doesNotMatch(withheld.question,/Private|measured clearance/);
  const {jobs:[j]}=await doc({action:"claim",limit:1}) as {jobs:{jobId:string;revision:string;leaseToken:string;locatorHash:string}[]};
  await doc({action:"complete",jobId,revision:j.revision,leaseToken:j.leaseToken,locatorHash:j.locatorHash,result:{
    status:"needs_review",sha256,mimeType:"application/pdf",pageCount:1,reason:"Offered suite unconfirmed.",pages:[]}});
  assert.equal((await view())[0].note,proof.note);
  const layout={...plan,jobId,resultId:j.leaseToken,page:1};
  await assert.rejects(()=>update({independent:{...withDoc,layout}},updated.hash));
  const review={action:"reviewPages",jobId,revision:j.revision,expectedResultId:j.leaseToken,sha256,reviewer:"Example reviewer",
    pages:[{page:1,width:200,height:200,rationale:"Matched the offered exhibit.",regions:[]}]};
  const {resultId}=await doc(review) as {resultId:string};
  const currentLayout={...layout,resultId};
  const {records:[filed]}=await update({independent:{...withDoc,layout:currentLayout}},updated.hash) as {records:{hash:string}[]};
  assert.deepEqual((await view())[0].layout,currentLayout);
  await assert.rejects(()=>update({independent:{...withDoc,layout:{...currentLayout,page:2}}},filed.hash));
  const {resultId:nextResult}=await doc({...review,expectedResultId:resultId,pages:[{...review.pages[0],rationale:"Updated premises review."}]}) as {resultId:string};
  assert.notEqual(nextResult,resultId);
  assert.equal((await view())[0].withheld,true);
  assert.equal((await view())[0].layout,undefined);
  await update({independent:withDoc},filed.hash);
  await sql.query("UPDATE acq_depot_documents SET origin='source' WHERE id=$1",[jobId]);
  assert.equal((await view())[0].withheld,true);
  await assert.rejects(()=>update({independent:{...withDoc,note:"Mistaken private source"}},updated.hash));
  const {records:[privateOriginal]}=await update({privateWorkOrder:{...personal,documents:[{jobId,sha256}]}},updated.hash) as {records:{hash:string}[]};
  assert.equal((await view("owner"))[0].note,null);
  await run({...readerGrant,resourceHash:j.locatorHash});
  assert.equal((await view("owner"))[0].note,personal.note);
  assert.equal((await view("other"))[0].note,null);
  await doc({action:"revoke",jobId,revision:record.revision});
  assert.equal((await view("owner"))[0].withheld,true);
  await update({privateWorkOrder:personal},privateOriginal.hash);
  assert.equal((await view("reader"))[0].withheld,false);
  assert.equal((await view("reader"))[0].note,null);
  await run({...readerGrant,allowed:false,checkedAt:new Date(Date.now()+1).toISOString()});
  assert.equal((await view("owner"))[0].note,null);
  await importAcquisitionRecords(sql,"source","desk-changed",{records:[{...record,revision:"r2",facts:{Status:"Dropped"},observedAt:"2026-12-01T12:00:00Z"}]});
  assert.deepEqual(await view("owner"),[]);
  await assert.rejects(()=>update({independent:proof}));
  assert.equal((await sql.query("SELECT FROM acq_property_verifications")).rows.length,0);
});
