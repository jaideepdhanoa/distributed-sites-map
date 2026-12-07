import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {memorySql} from "../helpers/sql";
import {decideAcquisition,importAcquisitionRecords,listAcquisitionSites} from "../../lib/acquisition/serverStore";
import {depotSourceQueue,nextSourceAction} from "../../lib/acquisition/depotSourceQueue";
import {openIntakeCandidate} from "../../lib/acquisition/openIntake";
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
  await decideAcquisition(sql,"reviewer","record-follow-up",{siteId:sites[4],expectedVersion:1,decision:"hold",
    reason:"Review the loading area",owner:"Sample reviewer",nextStep:"Confirm the loading area width.",dueDate:"2030-02-01"});
  const active=await depotSourceQueue(sql,null);
  assert.deepEqual(active!.map(row=>row.stage),["LOI Pursuit","Lease Pursuit","Shortlist Backup","Submitted"]);
  const mapOpen=(await listAcquisitionSites(sql,{after:null,limit:100,actionable:true})).filter(openIntakeCandidate);
  assert.deepEqual(new Set(active!.filter(row=>row.inOpenIntake).map(row=>row.referralId)), new Set(mapOpen.map(site=>site.id)));
  assert.equal(mapOpen.length,2);
  assert.equal(active!.filter(row=>!row.inOpenIntake).length,2);
  assert.deepEqual([active![3].owner,active![3].due_date,active![3].next_step],["Sample reviewer","2030-02-01","Confirm the loading area width."]);
  assert.deepEqual([active![2].owner,active![2].due_date,active![2].next_step],[null,null,null]);
  assert.equal(active![0].viewer_request_at,null);
  const requestAt="2030-01-21T11:00:00.000Z";
  await sql.query(`INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result) VALUES
    ('depot-source-custodian','depot-drive-viewer-request','fixture-request','fixture-hash',$1::jsonb)`,
    [JSON.stringify({documentId:active![0].id,observedAt:requestAt})]);
  assert.equal((await depotSourceQueue(sql,null))!.find(row=>row.id===active![0].id)?.viewer_request_at,requestAt);
  assert.equal((await depotSourceQueue(sql,null))!.find(row=>row.id===active![2].id)?.viewer_request_at,null);
  assert.match(nextSourceAction("needs_review","Drive sources require a registered reader scope.",requestAt),/registered reader can now open/);
  assert.match(nextSourceAction("unavailable",exact,requestAt),/registered reader can now open/);
  assert.match(nextSourceAction("needs_review","No page independently confirmed the offered premises.",requestAt),/offered|matching/);
  assert.match(nextSourceAction("needs_review","Drive sources require a registered reader scope.",null),/request the appropriate source permission/);
  assert.equal(active![0].reason,exact);
  assert.equal(active![0].locator,"https://example.org/original-2.pdf");
  assert.match(nextSourceAction(active![0].status,active![0].reason),/permission/);
  assert.equal(active![1].status,"missing");
  assert.equal(active![1].source_url,"https://example.org/referral/3");
  assert.equal(active![1].locator,null);
  const project={workspaceId:"10",projectId:"20"};
  assert.deepEqual(await depotSourceQueue(sql,project),[]);
  const {sites:[projectId]}=await importAcquisitionRecords(sql,"source","project-source",{records:[{
    ...records[5],sourceSystem:"asana",sourceKey:"101",sourceUrl:"https://app.asana.com/1/10/project/20/task/101",
    visibility:"workspace",facts:{Status:"Shortlist Pursuit"}}]});
  await decideAcquisition(sql,"reviewer","scoped-follow-up",{siteId:projectId,expectedVersion:1,decision:"pursue",
    reason:"Check the gates",owner:"Project reviewer",dueDate:"2030-02-03"},project);
  const projectQueue=await depotSourceQueue(sql,project);
  assert.deepEqual(projectQueue?.map(row=>[row.site_id,row.owner,row.due_date]),[[projectId,"Project reviewer","2030-02-03"]]);
  await decideAcquisition(sql,"reviewer","private-follow-up",{siteId:projectId,expectedVersion:2,decision:"hold",reason:"Private decision"});
  assert.deepEqual(await depotSourceQueue(sql,project),[]);
  const {rows:docs}=await sql.query("SELECT id FROM acq_depot_documents WHERE site_id=ANY($1::uuid[])",[[sites[0],sites[2]]]);
  await sql.query("INSERT INTO acq_receipts(actor,operation,request_key,request_hash,result) VALUES ('sample',$1,$2,$2,$3::jsonb)",
    [completedEnrollment,semanticEnrollmentDigest,JSON.stringify({ids:docs.map(row=>row.id)})]);
  assert.deepEqual((await depotSourceQueue(sql,null,true))!.map(row=>row.stage),["LOI Pursuit","Dropped"]);
  await assert.rejects(depotSourceQueue(sql,{workspaceId:"10",projectId:"20"},true),/custodian/);
  await sql.query("UPDATE acq_depot_documents SET status='revoked' WHERE site_id=$1",[sites[2]]);
  const withdrawn=(await depotSourceQueue(sql,null))!.find(row=>row.site_id===sites[2]);
  assert.equal(withdrawn?.locator,null);
  assert.equal(withdrawn?.viewer_request_at,null);
});
