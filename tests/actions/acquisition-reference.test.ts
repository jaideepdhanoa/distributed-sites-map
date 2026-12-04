import { test } from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {memorySql} from "../helpers/sql";
import {approvedReferencePacket,importPlanningReferences,verifyPlanningReferences} from "../../lib/acquisition/referenceIngest";
const row={market:"Sample",metric:"ports",sourceUnit:"charging ports",sourceUse:"fleet charging",needBy:"2027-12-31",periodBasis:"end of year",
  reportedGrossDemand:5,reportedSupply:null,reportedSupplyLabel:"supply untracked",reportedGapSupplyMinusDemand:null,coverage:"printed",
  limitations:["Reported supply was unavailable."],source:{title:"Synthetic projection",url:"https://docs.google.com/presentation/d/sample/edit#slide=id.s1",
  slide:2,lastModified:"2026-12-01T09:15:00.000Z",readOn:"2026-12-04",reportDataAsOf:null}};
test("supplement authority binds exact bytes and source kind before reference import or verification",()=>{
  const packet=JSON.stringify([row]),hash=createHash("sha256").update(packet).digest("hex");
  const body={action:"referenceImport",kind:"planning",packet},policy=JSON.stringify({planning:[hash]});
  assert.equal(approvedReferencePacket(body,policy).records.length,1);
  assert.throws(()=>approvedReferencePacket({...body,kind:"rag"},policy));
  assert.throws(()=>approvedReferencePacket({...body,packet:packet+" "},policy));
  assert.throws(()=>approvedReferencePacket(body,"{}"));
});
test("historical planning references retain unknown supply and reject conflicting versions",async t=>{
  const sql=await memorySql(t);
  await sql.exec(`CREATE TABLE acq_market_planning_references(id text PRIMARY KEY,market text,need_by date,payload jsonb);
      CREATE TABLE acq_receipts(actor text,operation text,request_key text,request_hash text,result jsonb,PRIMARY KEY(actor,operation,request_key));`);
  assert.equal((await importPlanningReferences(sql,"reference-1",[row])).processed,1);
  assert.equal((await importPlanningReferences(sql,"reference-1",[row])).replayed,true);
  assert.deepEqual(await verifyPlanningReferences(sql,[row]),{verified:1});
  const change={...row,reportedSupply:9};
  assert.deepEqual(await verifyPlanningReferences(sql,[change]),{verified:0});
  await assert.rejects(importPlanningReferences(sql,"reference-2",[change]),/different evidence/);
  assert.deepEqual(await verifyPlanningReferences(sql,[row]),{verified:1});
});
