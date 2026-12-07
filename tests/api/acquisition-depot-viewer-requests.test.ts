import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import {memorySql} from "../helpers/sql";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {depotDocumentRead} from "../../lib/acquisition/depotDocumentRead";
import {jobs} from "../../lib/api/handlers/acquisition/depot-documents";

const base={sourceKey:"ExampleBook:42:id:1",revision:"a",sourceCell:"Flyer / Links"};
const fileId="syntheticFileForReview";
const locator="https://drive.google.com/file/d/"+fileId+"/view";
const hash=(value:string)=>createHash("sha256").update(value).digest("hex");
const binding={...base,locatorHash:hash(locator)};
const viewer={requesterAccount:"reviewer@example.org",observedAt:"2020-02-01T00:00:00.000Z",role:"Viewer",providerConfirmation:"Request sent"};
type Report={inserted?:number;documents:{documentId?:string;current:boolean;observedAt?:string|null;sameFileRequestObservedAt?:string|null;retrievedSinceRequest?:boolean}[]};

test("records an observed Drive request once and preserves exact source and reader boundaries",async t=>{
  const sql=await memorySql(t);
  for (const file of readdirSync("db/migrations").filter(name=>/^0(?:4\d|5[0-5])_/.test(name)).sort()) {
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  }
  const run=(command:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(command));
  const row={sourceKey:base.sourceKey,sourceSystem:"sheets",sourceUrl:"https://example.org/workbook",market:"Fixture",siteName:"Example One",
    revision:base.revision,observedAt:"2020-01-01T00:00:00Z",recordKind:"lead",facts:{"Flyer / Links":locator}};
  const alias="https://drive.google.com/open?id="+fileId;
  const aliasBinding={...base,sourceKey:"ExampleBook:42:id:2",locatorHash:hash(alias)};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"source","seed",{records:[row,{...row,siteName:"Example Two",sourceKey:aliasBinding.sourceKey,facts:{"Flyer / Links":alias}}]});
  const registration={...base,sourceSystem:"sheets",locator,rightsBasis:"Internal review of the sample file"};
  await run({action:"register",records:[registration,{...registration,sourceKey:aliasBinding.sourceKey,locator:alias}]});
  const read=async(...bindings:(typeof binding)[])=>(await run({action:"readDriveViewerRequests",requesterAccount:viewer.requesterAccount,bindings}) as Report).documents;
  const incoming={...binding,...viewer};
  assert.equal((await read(binding))[0].observedAt,null);
  assert.ok(!depotJobCommand.safeParse({action:"recordDriveViewerRequests",requests:[{...incoming,providerConfirmation:"Opened request form"}]}).success);
  await assert.rejects(()=>run({action:"recordDriveViewerRequests",requests:[incoming,{...incoming,revision:"old"}]}));
  assert.equal((await read(binding))[0].observedAt,null);
  const save=async()=>await run({action:"recordDriveViewerRequests",requests:[incoming]}) as Report;
  assert.equal((await save()).inserted,1);
  assert.equal((await save()).inserted,0);
  const [record,other]=await read(binding,aliasBinding);
  assert.equal(record.observedAt,viewer.observedAt);
  assert.equal(record.retrievedSinceRequest,false);
  assert.equal(other.observedAt,null);
  assert.equal(other.sameFileRequestObservedAt,viewer.observedAt);
  const list=async()=>{
    const panel=await depotDocumentRead(sql,{siteId},null,null);
    assert.ok(!Buffer.isBuffer(panel));
    return panel.documents;
  };
  const docs=await list();
  assert.equal(docs.find(d=>d.id===record.documentId)?.viewerRequestObservedAt,viewer.observedAt);
  assert.ok(!JSON.stringify(docs).includes(viewer.requesterAccount));
  const state=await sql.query<{status:string;rights_basis:string}>("SELECT status,rights_basis FROM acq_depot_documents WHERE id=$1",[record.documentId]);
  assert.deepEqual(state.rows,[{status:"queued",rights_basis:registration.rightsBasis}]);
  const [saved]= (await sql.query<{result:unknown}>("SELECT result FROM acq_receipts WHERE operation='depot-drive-viewer-request'")).rows;
  assert.ok(!JSON.stringify(saved).includes(viewer.requesterAccount));
  const {jobs:leases}=await run({action:"claim",limit:8}) as {jobs:{jobId:string;leaseToken:string;revision:string;locatorHash:string}[]};
  const target=leases.find(x=>x.jobId===record.documentId)!;
  await run({action:"complete",jobId:target.jobId,leaseToken:target.leaseToken,revision:target.revision,locatorHash:target.locatorHash,
    result:{status:"needs_review",reason:"No page independently confirmed the offered premises.",sha256:"a".repeat(64),mimeType:"application/pdf",pageCount:1,pages:[]}});
  assert.equal((await read(binding))[0].retrievedSinceRequest,true);
  await run({action:"revoke",jobId:target.jobId,revision:target.revision});
  assert.equal((await read(binding))[0].current,false);
  assert.ok(!(await list()).find(d=>d.id===record.documentId));
});

test("worker credentials cannot read or write viewer request receipts",async ()=>{
  const key="s".repeat(50),release="d".repeat(40);
  const before=[process.env.ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256,process.env.VERCEL_GIT_COMMIT_SHA];
  process.env.ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256=hash(key);process.env.VERCEL_GIT_COMMIT_SHA=release;
  try {
    for(const command of [{action:"recordDriveViewerRequests",requests:[{...binding,...viewer}]},{action:"readDriveViewerRequests",bindings:[binding]}]) {
      const response=await jobs(new Request("https://example.org/api/acquisition/depot-document-jobs",{
        method:"POST",headers:{Authorization:"Bearer "+key,"X-Acquisition-Release":release,"Content-Type":"application/json"},body:JSON.stringify(command)}));
      assert.equal(response.status,403);
    }
  } finally {
    for(const [i,name] of ["ACQUISITION_DOCUMENT_WORKER_TOKEN_SHA256","VERCEL_GIT_COMMIT_SHA"].entries()) {
      if(before[i]===undefined) delete process.env[name];else process.env[name]=before[i];
    }
  }
});
