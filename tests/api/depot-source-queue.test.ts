import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {memorySql} from "../helpers/sql";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {depotSourceQueue,nextSourceAction} from "../../lib/acquisition/depotSourceQueue";
import {completedEnrollment} from "../../lib/acquisition/depotEnrollment";
import {semanticEnrollmentDigest} from "../../lib/acquisition/depotEnrollmentManifest";

test("uses live offer stages, preserves exact source failures, and scopes enrolled or project reads",async t=>{
  const sql=await memorySql(t);
  for(const file of readdirSync("db/migrations").filter(f=>/^0(?:4\d|5[0-5])_/.test(f)).sort())
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  const records=["Dropped","Shortlist Backup","LOI Pursuit","Lease Pursuit","Submitted","Contracted"].map((stage,i)=>({
    sourceSystem:"sheets",sourceKey:"sample-"+i,sourceUrl:"https://example.org/referral/"+i,revision:"v1",recordKind:"lead",visibility:"restricted",
    siteName:"Example offer "+i,observedAt:"2030-01-01T00:00:00Z",market:i%2===0?"West":"East",
    facts:{" STATUS ":stage,...(i<3?{"Flyer / Links":"https://example.org/original-"+i+".pdf"}:{})},
  }));
  const {sites}=await importAcquisitionRecords(sql,"source","test-sources",{records});
  const exact="The test original did not grant access.";
  await sql.query("UPDATE acq_depot_documents SET status='unavailable',reason=$1 WHERE site_id=$2",[exact,sites[2]]);
  const active=await depotSourceQueue(sql,null);
  assert.deepEqual(active!.map(row=>row.stage),["LOI Pursuit","Lease Pursuit","Shortlist Backup","Submitted"]);
  assert.equal(active![0].reason,exact);
  assert.equal(active![0].locator,"https://example.org/original-2.pdf");
  assert.match(nextSourceAction(active![0].status,active![0].reason),/permission/);
  assert.equal(active![1].status,"missing");
  assert.equal(active![1].source_url,"https://example.org/referral/3");
  assert.equal(active![1].locator,null);
  assert.deepEqual(await depotSourceQueue(sql,{workspaceId:"10",projectId:"20"}),[]);
  const {rows:docs}=await sql.query("SELECT id FROM acq_depot_documents WHERE site_id=ANY($1::uuid[])",[[sites[0],sites[2]]]);
  await sql.query("INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result) VALUES ('sample',$1,$2,$2,$3::jsonb)",
    [completedEnrollment,semanticEnrollmentDigest,JSON.stringify({ids:docs.map(row=>row.id)})]);
  assert.deepEqual((await depotSourceQueue(sql,null,true))!.map(row=>row.stage),["LOI Pursuit","Dropped"]);
  await assert.rejects(depotSourceQueue(sql,{workspaceId:"10",projectId:"20"},true),/custodian/);
  await sql.query("UPDATE acq_depot_documents SET status='revoked' WHERE site_id=$1",[sites[2]]);
  assert.equal((await depotSourceQueue(sql,null))!.find(row=>row.site_id===sites[2])?.locator,null);
});
