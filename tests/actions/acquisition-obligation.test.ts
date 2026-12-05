import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {memorySql} from "../helpers/sql";
import {caseCommand,caseEvent,type CaseEvent} from "../../lib/acquisition/caseReview";
import {acquisitionCases,applyCaseCommand} from "../../lib/acquisition/caseStore";
import {withAcquisitionReceipt} from "../../lib/acquisition/serverStore";
import {deliveryPackage,packageText} from "../../lib/acquisition/approvalHandoff";
import {obligationsAt} from "../../lib/acquisition/contractObligations";

const stamp={date:"2025-02-01",owner:"Fixture lease desk",source:"https://example.org/record",evidence:"Fixture clause in signed lease.",nextCheck:"Check notice receipt."};
const terms={originRevision:null,previousRevision:null,title:"Provide option notice",category:"Renewal notice",state:"Open",contractVersion:"Example executed lease v1",
  clause:"Schedule 2, section 4",contractSource:"https://example.org/agreement",trigger:null,dueOn:"2026-02-01"};
const raw={...stamp,kind:"obligation",terms};
const start=caseEvent.parse(raw);
test("an obligation needs an original agreement, linked evidence, accountable owner and a deadline or trigger",()=>{
  for(const input of [{...raw,terms:{...terms,dueOn:null}},{...raw,terms:{...terms,contractSource:"https://user:pass@example.org"}},
    {...raw,owner:""},{...raw,terms:{...terms,originRevision:3}},{...raw,source:"about:blank"}])
    assert.equal(caseEvent.safeParse(input).success,false);
  assert.equal(caseEvent.safeParse({...raw,terms:{...terms,dueOn:null,trigger:"Upon tenant written notice"}}).success,true);
});
test("obligations are versioned per pursuit, and an exported handoff never picks up subsequent fulfilment",async t=>{
  const sql=await memorySql(t);
  for(const name of ["040_acquisition_workspace","041_acquisition_cases"]) await sql.exec(await readFile("db/migrations/"+name+".sql","utf8"));
  const siteId=randomUUID(); await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES($1,$2)",[siteId,siteId]);
  const write=(input:unknown,id:string=randomUUID())=>{
    const cmd=caseCommand.parse(input);
    return withAcquisitionReceipt(sql,"fixture-custodian","case",id,cmd,tx=>applyCaseCommand(tx,"fixture-custodian",cmd));
  };
  const first=await write({action:"create",siteId,name:"Example lease",use:"Service center",route:"Lease"});
  const other=await write({action:"create",siteId,name:"Example purchase",use:"Service center",route:"Purchase"});
  const record=(caseId:string,version:number,event:CaseEvent,key?:string)=>write({action:"record",siteId,caseId,version,event},key);
  const key=randomUUID();
  assert.equal((await record(first.id,0,start,key)).version,1);
  assert.equal((await record(first.id,0,start,key)).replayed,true);
  const amend=(previous:number,state:string,date:string)=>caseEvent.parse({...raw,date,
    evidence:"Fixture notice receipt reviewed",terms:{...terms,originRevision:1,previousRevision:previous,state}});
  await assert.rejects(record(other.id,0,amend(1,"Open","2025-02-03")),/latest version/);
  const review=caseEvent.parse({...stamp,kind:"delivery",status:"Package reviewed for handoff",receiver:"Example delivery reviewer",reviewedPackage:{throughRevision:1,conditions:"Track notice."}});
  await record(first.id,1,review);
  const fetched=async()=> (await acquisitionCases(sql,siteId)).find(p=>p.id===first.id)!;
  const before=deliveryPackage(siteId,await fetched(),2)!;
  assert.equal(before.obligations[0].status,"Open");
  assert.equal(before.obligations[0].clause,terms.clause);
  assert.equal(before.evidence.length,1);
  await record(first.id,2,amend(1,"Fulfilled in source","2025-02-03"));
  await assert.rejects(record(first.id,3,amend(1,"Open","2025-02-04")),/latest version/);
  await assert.rejects(record(first.id,3,amend(3,"Open","2025-02-01")),/predates/);
  const after=await fetched();assert.equal(obligationsAt(after.events,3)[0].event.terms.state,"Fulfilled in source");
  assert.deepEqual(deliveryPackage(siteId,after,2),before);assert.match(packageText(after,2)!,/Schedule 2, section 4/);
  assert.equal(after.events.at(-1)?.actor,"fixture-custodian");
  assert.equal(deliveryPackage(siteId,after,3),null);
});
