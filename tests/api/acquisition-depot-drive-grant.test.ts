import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {memorySql} from "../helpers/sql";
import {privateGrantReason} from "../../lib/acquisition/depotDriveGrant";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {depotDocumentRead} from "../../lib/acquisition/depotDocumentRead";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";

const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
test("a current named grant alone exposes zero facts; separate original-specific permission follows normal expiry and withdrawal",async t=>{
  const sql=await memorySql(t);
  for(const f of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-5])_/.test(f)).sort()) await sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  const run=async(cmd:unknown)=>runDepotDocumentCommand(sql,depotJobCommand.parse(cmd));
  const src={sourceSystem:"sheets",sourceKey:"sample:1:referral",sourceUrl:"https://docs.google.com/spreadsheets/d/sample/edit#gid=1&range=A2",
    revision:"r1",recordKind:"lead",visibility:"restricted",market:"Example",siteName:"Example garage",address:"Example place",observedAt:"2030-01-01T00:00:00Z",facts:{Status:"LOI Pursuit"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"source","fictional-import",{records:[src]});
  const reader=digest("fictional-reader"),fileDigest=digest("sample bytes"),fileId="fictional_file_id";
  const locator="https://drive.google.com/file/d/"+fileId+"/view",basis="Private source assessment";
  const {ids:[id]}=await run({action:"register",records:[{sourceSystem:src.sourceSystem,sourceKey:src.sourceKey,sourceCell:src.sourceUrl,
    revision:src.revision,locator,origin:"source",rightsBasis:basis}]}) as {ids:string[]};
  const lease=async()=>{
    const {jobs:[j]}=await run({action:"claim",limit:1,jobIds:[id],queuedOnly:true}) as {jobs:{leaseToken:string}[]};
    return j.leaseToken;
  };
  const cmd={action:"completeDriveGrant",jobId:id,leaseToken:await lease(),revision:src.revision,locatorHash:digest(locator),providerFileId:fileId,
    providerVersion:"8",readerHash:reader,sha256:fileDigest,size:12,checkedAt:new Date().toISOString(),rightsBasisHash:digest(basis),
    result:{status:"needs_review",reason:privateGrantReason,pages:[]}};
  const extracted={status:"extracted",sha256:fileDigest,rightsBasis:basis,mimeType:"text/plain",pageCount:1,
    pages:[{page:1,width:800,height:600,source:"text",match:"matched",regions:[{kind:"access",text:"Synthetic service court",box:[0.1,0.2,0.4,0.6]}]}]};
  for(const invalid of [{result:extracted},{providerFileId:"wrong_file_id"},{checkedAt:"2000-01-01T00:00:00Z"},{rightsBasisHash:digest("withdrawn")}]) {
    await assert.rejects(()=>run({...cmd,...invalid}));
  }
  assert.deepEqual(await run(cmd),{completed:1,replayed:false});
  assert.deepEqual(await run(cmd),{completed:1,replayed:true});
  await assert.rejects(()=>run({...cmd,providerVersion:"9"}));
  const panel=async()=>{
    const r=await depotDocumentRead(sql,{siteId},null,null);
    if(Buffer.isBuffer(r)) throw Error();
    return r.documents.find(d=>d.id===id);
  };
  assert.deepEqual((await panel())?.pages,[]);
  const receipt=await sql.query<{result:{scope:string;providerFileIdHash:string}}>("SELECT result FROM acq_receipts WHERE operation='named-drive-grant'");
  assert.equal(receipt.rows[0].result.scope,"individual-reader");
  assert.equal(receipt.rows[0].result.providerFileIdHash,digest(fileId));
  await run({action:"retrySources",sources:[{jobId:id,revision:src.revision,locatorHash:digest(locator),attempts:1,status:"needs_review"}]});
  const permit={sha256:fileDigest,basis:"The owner permits internal factual review",reference:"Synthetic permission record"};
  const allowed={...cmd,leaseToken:await lease(),result:extracted,internalFactsPermission:permit};
  await assert.rejects(()=>run({...allowed,internalFactsPermission:{...permit,sha256:digest("different")}}));
  await run(allowed);
  assert.equal((await panel())?.pages[0].regions[0].text,"Synthetic service court");
  assert.equal((await panel())?.pages[0].imageHref,null);
  await sql.query("UPDATE acq_depot_documents SET due_at=now()-interval '1 hour' WHERE id=$1",[id]);
  assert.deepEqual((await panel())?.pages,[]);
  await run({action:"revoke",jobId:id,revision:src.revision});
  await assert.rejects(()=>run(allowed));
  assert.equal(await panel(),undefined);
});
