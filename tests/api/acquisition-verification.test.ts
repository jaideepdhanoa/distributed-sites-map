import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { memorySql } from "../helpers/sql";
import { listAcquisitionSites } from "../../lib/acquisition/serverRead";
import { addAcquisitionEvidence,decideAcquisition,importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { verificationCommand } from "../../lib/acquisition/verification";
import { verificationChecklist } from "../../lib/acquisition/screening";
import { readVerifications,saveVerification } from "../../lib/acquisition/verificationStore";

const record={sourceSystem:"asana",sourceKey:"201",revision:"first",recordKind:"lead",visibility:"workspace",identityKey:"example-case",
  sourceUrl:"https://app.asana.com/1/101/project/102/task/201",observedAt:"2026-01-04T10:00:00Z",market:"Example",siteName:"Synthetic property"};
const basis={state:"reported",asOf:"2026-01-05",note:"A provider claimed sufficient capacity.",source:"Example provider note",sourceUrl:null,
  method:null,nextSource:"Dated utility letter"};
const scope={workspaceId:"101",projectId:"102"};

test("checks are specific to use and independent findings require a method and citation",()=>{
  const ids=(use:Parameters<typeof verificationChecklist>[0])=>verificationChecklist(use).map(q=>q.id);
  assert(ids("charging").includes("power"));
  assert(ids("distributed").includes("cashflow"));
  assert(ids("service").includes("service"));
  assert(!ids("employee").includes("power"));
  assert(ids("employee").includes("walk"));
  assert(ids("offhail").includes("daily"));
  assert(ids("defleet").includes("emergency"));
  const cmd={siteId:"20904885-0d24-46c6-8d24-55e2d0c8be90",siteVersion:1,use:"charging",criterion:"power",expectedRevision:0,finding:basis};
  assert(verificationCommand.safeParse(cmd).success);
  assert(!verificationCommand.safeParse({...cmd,use:"employee"}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...basis,state:"verified"}}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...basis,nextSource:null}}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...basis,sourceUrl:"https://user:pass@example.org"}}).success);
  assert(verificationCommand.safeParse({...cmd,finding:{...basis,state:"verified",method:"official-record",nextSource:null}}).success);
});

test("private and project findings have independent revisions, repeatable saves and revoked project readback",async t=>{
  const sql=await memorySql(t);
  for(const file of ["040_acquisition_workspace.sql","044_acquisition_project_review.sql","050_acquisition_verification.sql"]) {
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  }
  const {sites:[id]}=await importAcquisitionRecords(sql,"fixture","seed",{records:[record]});
  const cmd=verificationCommand.parse({siteId:id,siteVersion:1,use:"charging",criterion:"power",expectedRevision:0,finding:basis});
  const first=await saveVerification(sql,"project-user","entry",cmd,scope);
  assert.equal((await saveVerification(sql,"project-user","entry",cmd,scope)).id,first.id);
  assert.equal((await saveVerification(sql,"project-user","entry",cmd,scope)).replayed,true);
  await saveVerification(sql,"custodian","private",{...cmd,finding:{...cmd.finding,note:"Private term sheet."}},null);
  await assert.rejects(saveVerification(sql,"project-user","stale",cmd,scope),/check changed/);
  const correction={...cmd,expectedRevision:1,finding:{...cmd.finding,state:"verified" as const,method:"official-record" as const,source:"Signed utility letter"}};
  const second=await saveVerification(sql,"project-user","correction",correction,scope);
  assert.equal(second.revision,2);
  assert.equal((await readVerifications(sql,id,"charging",null,null,scope)).rows.length,1);
  assert.equal((await readVerifications(sql,id,"charging",null,null,null)).rows.length,2);
  const history=await readVerifications(sql,id,"charging","power",null,scope);
  assert.deepEqual(history.rows.map(r=>r.finding.source),["Signed utility letter","Example provider note"]);
  assert.deepEqual((await readVerifications(sql,id,"charging","power",second.id,scope)).rows.map(r=>r.id),[first.id]);
  assert.equal((await readVerifications(sql,id,"employee",null,null,scope)).rows.length,0);
  await importAcquisitionRecords(sql,"fixture","mixed",{records:[{...record,sourceSystem:"sheets",sourceKey:"row-key",sourceUrl:"https://example.org/sheet",visibility:"restricted"}]});
  await assert.rejects(readVerifications(sql,id,"charging",null,null,scope),/not found/);
  await assert.rejects(saveVerification(sql,"project-user","entry",cmd,scope),/not found/);
  await assert.rejects(saveVerification(sql,"custodian","outdated",{...cmd,expectedRevision:1},null),/Property evidence changed/);
  assert.equal((await sql.query("SELECT COUNT(*)::int AS n FROM acq_decisions")).rows[0].n,0);

  const listing={sourceSystem:"manual",sourceKey:"listing",revision:"first",recordKind:"unresolved",sourceUrl:"https://example.org/listing",
    observedAt:"2026-02-01T00:00:00Z",market:"Unassigned",siteName:"Listing from example.org"};
  const pending=await addAcquisitionEvidence(sql,"fixture","new-location",{record:listing});
  await addAcquisitionEvidence(sql,"fixture","identify-location",{siteId:pending.siteId,expectedVersion:pending.version,
    record:{...listing,sourceKey:"survey",sourceUrl:"https://example.org/survey",recordKind:"lead",market:"Example city",
      siteName:"10 Synthetic Avenue",address:"10 Synthetic Avenue",observedAt:"2026-01-02T00:00:00Z"}});
  const result=(await listAcquisitionSites(sql,{after:null,limit:20})).find(row=>row.id===pending.siteId);
  assert.equal(result?.recordKind,"lead");
  assert.equal(result?.market,"Example city");
  assert.equal(result?.currentSourceCount,2);
});

test("a changed site decision keeps a verification current while an updated source requires another inspection",async t=>{
  const sql=await memorySql(t);
  for (const file of ["040_acquisition_workspace.sql","050_acquisition_verification.sql"])
    await sql.exec(readFileSync("db/migrations/"+file,"utf8"));
  const row={...record,address:"13 Example Street",facts:{Suite:"A"}};
  const {sites:[siteId]}=await importAcquisitionRecords(sql,"fixture","base",{records:[row]});
  const cmd=verificationCommand.parse({siteId,siteVersion:1,use:"service",criterion:"service-bays",expectedRevision:0,finding:basis});
  await saveVerification(sql,"reviewer","initial-inspection",cmd,null);
  await decideAcquisition(sql,"reviewer","decision",{siteId,expectedVersion:1,decision:"hold",reason:"Awaiting the lease."});
  const current=async()=>(await readVerifications(sql,siteId,"service",null,null,null)).rows[0].currentSource;
  assert.equal(await current(),true);
  await importAcquisitionRecords(sql,"fixture","changed-suite",{records:[{...row,facts:{Suite:"B"},revision:"second",observedAt:"2026-01-06T10:00:00Z"}]});
  assert.equal(await current(),false);
  const {rows:[site]}=await sql.query<{version:number}>("SELECT version FROM acq_sites WHERE id=$1",[siteId]);
  await saveVerification(sql,"reviewer","updated-inspection",{...cmd,siteVersion:site.version,expectedRevision:1},null);
  assert.equal(await current(),true);
  const history=await readVerifications(sql,siteId,"service","service-bays",null,null);
  assert.deepEqual(history.rows.map(r=>r.currentSource),[true,false]);
});
