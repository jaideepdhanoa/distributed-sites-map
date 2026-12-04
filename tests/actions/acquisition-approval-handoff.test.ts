import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { basisChanges, approvalBasis, packageText, type ApprovalBasis } from "../../lib/acquisition/approvalHandoff";
import { caseCommand, caseEvent, type CaseEvent } from "../../lib/acquisition/caseReview";
import { applyCaseCommand, acquisitionCases } from "../../lib/acquisition/caseStore";
import { withAcquisitionReceipt } from "../../lib/acquisition/serverStore";
import { memorySql } from "../helpers/sql";

const link="https://example.test/external-memo";
const shared={date:"2026-08-01",owner:"Example owner",nextCheck:"Verify delivery access",source:link,evidence:"A dated external record names the accountable team."};
const cite={source:link,asOf:"2026-07-31"};
const basis:ApprovalBasis={
  economics:{...cite,amount:1200,currency:"USD",unit:"per property/month"},
  power:{...cite,capacityKw:530,availableOn:"2027-06-01"},
  zoning:{...cite,position:"Conditional use review filed"},
};
const revised:ApprovalBasis={
  economics:{...basis.economics!,amount:1450},
  power:{...basis.power!,availableOn:"2027-08-01"},
  zoning:{...basis.zoning!,position:"A use permit is required"},
};
const approval=(previousRevision:number|null,outcome:string,withBasis=basis,route="Finance review")=>caseEvent.parse({
  ...shared,kind:"review",route,outcome,authority:"Named external committee",
  versioned:{previousRevision,documentVersion:"Example file "+(previousRevision??0),basis:withBasis,
    localRule:{scope:"Example market, specific offer",terms:"Refer a change to the committee named in this letter.",source:link}}
});
const delivery=(status:string,extra={})=>caseEvent.parse({...shared,kind:"delivery",receiver:"Example receiving lead",status,...extra});

test("version evidence requires sources and compares matching units without inventing a threshold",()=>{
  assert.equal(approvalBasis.safeParse({economics:null,power:null,zoning:null}).success,false);
  assert.equal(approvalBasis.safeParse({...basis,power:{...basis.power,source:"http://example.test/insecure"}}).success,false);
  assert.equal(approvalBasis.safeParse({...basis,power:{...basis.power,source:"https://user:pass@example.test"}}).success,false);
  assert.equal(basisChanges(basis,revised).length,3);
  const changes=basisChanges(basis,{...basis,economics:{...basis.economics!,currency:"EUR",unit:"per stall/month"}});
  assert.equal(changes.length,1);assert.match(changes[0],/common basis.*USD.*EUR/);assert.doesNotMatch(changes[0],/threshold|approved/i);
  assert.deepEqual(basisChanges(basis,{...basis,power:null}),["power evidence omitted from revised basis"]);
  const a=approval(null,"Approved in source");
  if(a.kind!=="review")throw Error();
  assert.equal(caseEvent.safeParse({...a,versioned:{...a.versioned,localRule:{scope:"",terms:"Example documented policy",source:link}}}).success,false);
});

test("record earlier and revised authorities, request re-review, then pin the exported evidence and receipt",async t=>{
  const sql=await memorySql(t);
  for(const name of ["040_acquisition_workspace","041_acquisition_cases"])await sql.exec(await readFile("db/migrations/"+name+".sql","utf8"));
  const siteId=randomUUID();await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES($1,$2)",[siteId,siteId]);
  async function run(key:string,input:unknown) {
    const command=caseCommand.parse(input);
    return withAcquisitionReceipt(sql,"example-custodian","case",key,command,tx=>applyCaseCommand(tx,"example-custodian",command));
  }
  const created=await run("create-case",{action:"create",siteId,name:"Example lease offer",use:"Service center",route:"Lease"});
  let v=0;
  const book=(entry:CaseEvent,version=v,key=randomUUID())=>run(key,{action:"record",siteId,caseId:created.id,version,event:entry});
  const save=async(entry:CaseEvent)=>{v=(await book(entry)).version;};
  await assert.rejects(book(approval(null,"Re-review requested")),/earlier external/);
  await save(approval(null,"Approved in source"));
  await assert.rejects(book(approval(1,"Basis revised")),/changed assumption/);
  await assert.rejects(book(approval(1,"Basis revised",revised,"Legal review")),/prior review revision/);
  await save(approval(1,"Basis revised",revised));
  await save(approval(2,"Re-review requested",revised));
  await save(approval(3,"Conditions outstanding",revised));
  await save(approval(null,"Approved in source",revised,"Legal review"));
  await save(approval(null,"Submitted",revised,"Partner review"));
  await save(delivery("Agreement executed"));
  await assert.rejects(book(delivery("Package reviewed for handoff",{reviewedPackage:{throughRevision:2,conditions:"Confirm utility date"}})),/current evidence/);
  await save(delivery("Package reviewed for handoff",{reviewedPackage:{throughRevision:v,conditions:"Hold construction until access is confirmed."}}));
  const pack=v;
  const submitted=delivery("Package submitted",{receipt:{packageRevision:pack,reference:"Synthetic receiving reference 15"}});
  const token=randomUUID();
  const first=await book(submitted,v,token);assert.equal((await book(submitted,v,token)).replayed,true);v=first.version;
  await assert.rejects(book(delivery("Accepted in writing",{receipt:{packageRevision:2,reference:"bad"}})),/reviewed package/);
  await save(delivery("Accepted in writing",{receipt:{packageRevision:pack,reference:"Synthetic signed receipt 16"}}));
  const [record]=await acquisitionCases(sql,siteId);
  assert.equal(record.version,10);
  const file=packageText(record,pack);
  assert.ok(file);assert.match(file,/Hold construction until access/);assert.match(file,/Synthetic signed receipt 16/);
  assert.match(file,/Economics · USD 1450 per property\/month/);assert.match(file,/2027-08-01/);assert.match(file,/A use permit is required/);
  assert.match(file,/Partner review · Submitted/);assert.match(file,/Conditions outstanding/);assert.match(file,/Rule|Documented rule/);
  assert.match(file,/Prepared by: example-custodian/);assert.equal(packageText(record,2),null);
});
