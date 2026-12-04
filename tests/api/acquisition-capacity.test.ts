import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { memorySql } from "../helpers/sql";
import { calculateCapacity,type AllocationInput,type PursuitRow,type RequirementInput } from "../../lib/acquisition/capacity";
import { marketCapacity,updateCapacity } from "../../lib/acquisition/capacityStore";
import { capacityCsvLines,capacityCsvStream } from "../../lib/acquisition/capacityCsv";
import { importAcquisitionRecords,decideAcquisition } from "../../lib/acquisition/serverStore";
import { canReviewAcquisition } from "../../lib/acquisition/serverMembership";

const q={asOf:"2025-02-10",start:"",end:""};
const evidence={observedOn:"2025-01-01",owner:"Capacity reviewer",source:"https://example.org/plan",evidence:"Synthetic signed schedule."};
const req:RequirementInput={...evidence,id:"d1",version:1,market:"North",use:"Charging pit stop",unit:"charging ports",needBy:"2026-02-01",quantity:9,status:"active"};
const makeCase=(id:string,site=id):PursuitRow=>({caseId:id,siteId:site,caseName:id,siteName:site,use:req.use,market:"North",route:"Lease",eligible:true,ineligibleReason:null,lastEvent:null});
const claim=(id:string,over:Partial<AllocationInput>={}):AllocationInput=>({...evidence,caseId:id,siteId:id,requirementId:"d1",version:1,market:"North",use:req.use,unit:req.unit,
  role:"lead",status:"confirmed",quantity:3,readyOn:"2026-02-01",alternativeGroup:null,...over});

test("capacity is evidenced per unit, market and need date; competing choices and unknowns never inflate a horizon",()=>{
  const cases=["a","future","backup","proposed","no-date","closed","south","area1","area2","physical2","alt1","alt2","bays"].map(id=>makeCase(id));
  cases.find(c=>c.caseId==="closed")!.eligible=false;
  cases.find(c=>c.caseId==="south")!.market="South";
  const claims=[claim("a"),claim("future",{readyOn:"2026-03-01",quantity:2}),claim("backup",{role:"backup"}),
    claim("proposed",{status:"proposed"}),claim("no-date",{readyOn:null}),claim("closed"),claim("south",{market:"South"}),
    claim("area1"),claim("area2"),claim("physical2",{siteId:"area1",use:"Other"}),
    claim("alt1",{alternativeGroup:"Lease options"}),claim("alt2",{alternativeGroup:"LEASE  OPTIONS"}),claim("bays",{unit:"service bays",quantity:99})];
  const targets=[req,{...req,id:"d2",needBy:"2026-03-01"},{...req,id:"unknown",quantity:null},{...req,id:"south",market:"South"},
    {...req,id:"parking",use:"Off-hail parking",unit:"parking spaces"},{...req,id:"ended",status:"withdrawn" as const}];
  const result=calculateCapacity(q,targets,cases,claims,[{left:"area1",right:"area2"}]);
  assert.deepEqual(result.requirements.map(r=>[r.id,r.confirmed,r.gap]),[
    ["d1",3,6],["d2",5,4],["unknown",3,null],["south",3,6],["parking",0,9],["ended",0,null]]);
  assert.deepEqual(result.allocations.filter(a=>a.credit==="Competing lead alternatives").map(a=>a.caseId),["alt1","alt2"]);
  assert.equal(result.allocations.filter(a=>a.credit==="Overlapping site capacity").length,3);
  assert.equal(result.allocations.find(a=>a.caseId==="no-date")?.credit,"Unknown ready date");
});

test("current case evidence is revisioned, idempotent and historically bounded; full export retains unallocated leads",async t=>{
  const sql=await memorySql(t);
  for(const name of ["040_acquisition_workspace","041_acquisition_cases","042_acquisition_identity_reviews","045_acquisition_market_capacity"])
    await sql.exec(await readFile("db/migrations/"+name+".sql","utf8"));
  const today=new Date().toISOString().slice(0,10),query={asOf:today,start:"",end:""};
  const row={sourceSystem:"sheets",sourceKey:"synthetic",sourceUrl:"https://example.org/source",revision:"A",market:"North",siteName:"=Formula road",
    recordKind:"lead",facts:{Status:"Sourced"},observedAt:"2025-01-01T01:00:00Z",sourceUpdatedAt:"2025-01-01T01:00:00Z"};
  const saved=await importAcquisitionRecords(sql,"fixture","seed",{records:[row,{...row,sourceKey:"no-case",siteName:"Separate opportunity"},{...row,sourceKey:"example",recordKind:"example"}]});
  const create={action:"requirement",expectedVersion:0,market:"North",use:req.use,unit:req.unit,needBy:"2030-01-01",quantity:10,status:"active",...evidence};
  const target=await updateCapacity(sql,"custodian","create",create);
  assert.equal((await updateCapacity(sql,"custodian","create",create)).replayed,true);
  await assert.rejects(updateCapacity(sql,"other","same-target",{...create,market:"NORTH"}),/changed/);
  await updateCapacity(sql,"custodian","second-period",{...create,needBy:"2031-01-01",quantity:null});
  const caseId="10000000-0000-4000-8000-000000000001";
  await sql.query("INSERT INTO acq_cases(id,site_id,name,proposed_use,transaction_route,created_by) VALUES($1,$2,'Pursuit',$3,'Lease','custodian')",[caseId,saved.sites[0],req.use]);
  const assign={action:"allocation",caseId,requirementId:target.id,expectedVersion:0,status:"confirmed",role:"lead",quantity:4,readyOn:"2030-01-01",alternativeGroup:null,...evidence};
  assert.equal((await updateCapacity(sql,"custodian","assign",assign)).version,1);
  const first=await marketCapacity(sql,query);
  assert.deepEqual(first.requirements.map(r=>[r.confirmed,r.gap]),[[4,6],[4,null]]);
  assert.equal(first.unassigned.length,1);
  assert.equal(first.unassigned[0].siteName,"Separate opportunity");
  await updateCapacity(sql,"custodian","update",{...assign,expectedVersion:1,quantity:6});
  await assert.rejects(updateCapacity(sql,"other","stale",{...assign,quantity:20}),/changed/);
  const wrong=await updateCapacity(sql,"custodian","foreign",{...create,market:"South"});
  await assert.rejects(updateCapacity(sql,"custodian","mismatch",{...assign,requirementId:wrong.id,expectedVersion:1}),/market/);
  const period=await marketCapacity(sql,{...query,start:"2030-01-01",end:"2030-01-01"});
  assert.deepEqual(period.requirements.map(r=>r.gap),[4,10]);
  const csv=[...capacityCsvLines(period)].join("");
  assert.ok(csv.includes("Opportunity without pursuit"));assert.ok(csv.includes("'=Formula road"));assert.ok(csv.includes("Synthetic signed schedule."));
  // A source revision can become active again without another observation.
  await importAcquisitionRecords(sql,"fixture","drop",{records:[{...row,revision:"B",facts:{Status:"Dropped"},observedAt:"2025-02-01T01:00:00Z",sourceUpdatedAt:"2025-02-01T01:00:00Z"}]});
  assert.equal((await marketCapacity(sql,query)).requirements[0].confirmed,0);
  await sql.query("UPDATE acq_sources SET current_revision='A',current_source_at=now() WHERE source_system='sheets' AND source_key='synthetic'");
  assert.equal((await marketCapacity(sql,query)).requirements[0].confirmed,6);
  const historic=await marketCapacity(sql,{...query,asOf:"2025-01-01"});
  assert.deepEqual(historic.requirements,[]);assert.deepEqual(historic.allocations,[]);
  await sql.query("UPDATE acq_observations SET received_at=$1 WHERE source_key='synthetic'",["2025-01-01T10:00:00Z"]);
  await sql.query("UPDATE acq_cases SET created_at=$1 WHERE id=$2",["2025-01-01T12:00:00Z",caseId]);
  await sql.query("UPDATE acq_market_requirement_events SET recorded_at=$1",["2025-01-02T10:00:00Z"]);
  await sql.query("UPDATE acq_pursuit_capacity_events SET recorded_at=CASE WHEN version=1 THEN '2025-01-03T10:00:00Z'::timestamptz ELSE '2025-03-03T10:00:00Z'::timestamptz END");
  const binds=await sql.query<{sequence:string}>("SELECT sequence FROM acq_capacity_source_bindings WHERE source_key='synthetic' ORDER BY sequence");
  for (const [index,date] of ["2025-01-02","2025-02-01","2025-03-01"].entries())
    await sql.query("UPDATE acq_capacity_source_bindings SET recorded_at=$1 WHERE sequence=$2",[date+"T06:00:00Z",binds.rows[index].sequence]);
  for(const [date,amount] of [["2025-01-10",4],["2025-02-10",0],["2025-03-10",6]] as const) {
    const old=await marketCapacity(sql,{...query,asOf:date});
    assert.equal(old.requirements.find(r=>r.id===target.id)?.confirmed,amount);
  }
  const snapshot={market:"North",metric:"Composite",needBy:"2030-01-01",periodBasis:"End of year",sourceUnit:"Bays and lifts",sourceUse:"Composite service",
    reportedGrossDemand:9988,reportedSupply:null,reportedGapSupplyMinusDemand:-7,reportedSupplyLabel:"Reported secured",coverage:"Partial",limitations:["Synthetic. No date."],
    source:{title:"Fixture planning source",slide:4,url:"https://example.org/slide",readOn:today,lastModified:today,reportDataAsOf:null}};
  await sql.query("INSERT INTO acq_market_planning_references(id,market,need_by,payload) VALUES('synthetic',$1,$2,$3::jsonb)",[snapshot.market,snapshot.needBy,JSON.stringify(snapshot)]);
  const withReference=await marketCapacity(sql,query);
  assert.deepEqual(withReference.references,[snapshot]);
  assert.equal(withReference.requirements.find(r=>r.id===target.id)?.gap,4);
  assert.equal([...capacityCsvLines(withReference)].join("").includes("9988"),false);
  const refCsv=await new Response(capacityCsvStream(withReference,true)).text();
  assert.ok(refCsv.includes("9988"));assert.ok(refCsv.includes('"-7"'));assert.equal(refCsv.includes("Synthetic lease"),false);
  await decideAcquisition(sql,"custodian","pass",{siteId:saved.sites[0],expectedVersion:2,decision:"pass",reason:"No longer pursuing"});
  assert.equal((await marketCapacity(sql,query)).requirements[0].confirmed,0);
});

test("public portfolio and project-only reviewers have no full case/report authority",t=>{
  const keys=["ACQUISITION_VIEWERS","ACQUISITION_REVIEWERS","ACQUISITION_PRIVATE_VIEWERS"];
  const old=keys.map(k=>process.env[k]);
  t.after(()=>keys.forEach((k,i)=>{if(old[i]===undefined)delete process.env[k];else process.env[k]=old[i];}));
  process.env.ACQUISITION_VIEWERS="summary,project,private";
  process.env.ACQUISITION_REVIEWERS="custodian";process.env.ACQUISITION_PRIVATE_VIEWERS="private,custodian";
  for(const u of ["summary","project","private","unlisted"]) assert.equal(canReviewAcquisition({u,role:"user",actionRole:"reviewer"}),false);
  assert.equal(canReviewAcquisition({u:"custodian",role:"user",actionRole:"reviewer"}),true);
});
