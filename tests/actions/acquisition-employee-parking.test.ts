import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { caseEvent } from "../../lib/acquisition/caseReview";
import { acquisitionCases, applyCaseCommand } from "../../lib/acquisition/caseStore";
import { currentParking, parkingCoverage, parkingCriteria, parkingPolicyForMarket, parkingRecord, type ParkingEvidence, type ParkingRecord } from "../../lib/acquisition/employeeParking";
import { memorySql } from "../helpers/sql";

const date="2026-03-02"; // Monday
const schedule={start:date,end:null,days:[1],from:"08:00",until:"16:00"};
const d=(ref:string,min:number,max:number,allocated:number|null,changes:Partial<typeof schedule>={}):ParkingRecord=>
  ({type:"demand",reference:ref,depot:"Depot A",term:"Ongoing",minimum:min,maximum:max,allocated,schedule:{...schedule,...changes}});
const offer=(available:number|null):ParkingRecord=>({type:"offer",depot:"Depot A",observed:150,available,access:{...schedule,from:"06:00",until:"18:00"},walkingMetres:812,routeEvidence:"Measured walking route",currency:"USD",basis:"Per stall per month",price:80,terms:"Signed offer with restricted hours"});
const evidence=(entry:ParkingRecord,revision=1,caseId="a"):ParkingEvidence=>({entry,revision,caseId,at:date+"T12:00:00Z",date,owner:"Reviewer",source:"https://example.test/evidence"});

test("ongoing and seasonal overlapping shifts share the one physical lot across pursuits",()=>{
  const summer={...d("Seasonal",25,30,25,{from:"13:00",until:"20:00"}),term:"Seasonal",schedule:{...schedule,from:"13:00",until:"20:00",end:date}} as ParkingRecord;
  const all=[evidence(offer(45)),evidence(d("Regular",20,25,25),2),evidence(summer,1,"b")];
  const result=parkingCoverage(all,date,date)!;
  assert.equal(result.high,55);assert.equal(result.low,45);assert.equal(result.assigned,50);
  assert.equal(result.over,25); // After 18:00, verified access has ended.
  assert.equal(result.short,30);assert.equal(result.open,30);
  assert.equal(result.tightest?.from,18*60);
  assert.equal(parkingCoverage(all,"2026-03-09","2026-03-09")!.high,25);
  const staggered=[evidence(offer(45)),evidence(d("Morning",20,20,20,{until:"12:00"})),evidence(d("Afternoon",30,30,30,{from:"12:00"}),2,"b")];
  assert.equal(parkingCoverage(staggered,date,date)!.high,30);
});

test("earlier evidence and repeated named requests cannot add the same capacity twice",()=>{
  const a=evidence(d(" STAFF ",20,20,20),2);
  const later=evidence(d("staff",17,17,12),3,"b");
  const older={...evidence(d("Staff",100,100,100),9),date:"2026-02-28",at:"2026-04-20T01:00:00Z"};
  const priceOnly={...offer(null),observed:null,access:null,depot:"Depot B"} as ParkingRecord;
  const state=currentParking([later,a,older,evidence(offer(18)),evidence(priceOnly,4)]);
  assert.equal(state.demands.length,1);assert.equal(state.demands[0].entry.maximum,17);
  assert.equal(state.supply?.entry.available,18);
  const result=parkingCoverage([a,later,older,evidence(offer(null))],date,date)!;
  assert.equal(result.high,17);assert.equal(result.partialAccess,true);
});
test("overnight local shifts carry into the next day; unknown schedules and observed stalls stay separate",()=>{
  const overnight=d("Night",6,8,null,{from:"23:00",until:"02:00"});
  const ahead=parkingCoverage([evidence(overnight),evidence(offer(null)),evidence(d("Unverified",50,50,null,{days:[]}),2)],"2026-03-03","2026-03-03")!;
  assert.equal(ahead.high,8);assert.equal(ahead.partialAllocation,true);assert.equal(ahead.partialAccess,true);assert.deepEqual(ahead.unplaced,["Unverified"]);
  assert.equal(parkingCoverage([],"2026-01-01","2028-01-01"),null);
  assert.equal(parkingRecord.safeParse({...overnight,term:"Seasonal"}).success,false);
});
test("only matching privately named market criteria and comparable terms yield a result",()=>{
  const policy={name:"Local example",effective:date,owner:"Review lead",source:"https://example.test/rule",
    walkingMetres:{preferred:700,maximum:1000},price:{currency:"USD",basis:"Per stall per month",preferred:null,maximum:100}};
  assert.equal(parkingPolicyForMarket(JSON.stringify({Town:policy}),["town","Town"])?.name,policy.name);
  assert.equal(parkingPolicyForMarket(JSON.stringify({Town:policy}),["Town","Elsewhere"]),null);
  assert.equal(parkingCriteria(600,policy.walkingMetres),"Within preferred range");
  assert.equal(parkingCriteria(900,policy.walkingMetres),"Within maximum");
  assert.equal(parkingCriteria(1200,policy.walkingMetres),"Over maximum");assert.equal(parkingCriteria(null,policy.price),"Unknown");
});
test("parking assessments use the private case trail and require employee-parking scope",async t=>{
  const sql=await memorySql(t);
  for(const file of ["040_acquisition_workspace.sql","041_acquisition_cases.sql"])await sql.exec(await readFile("db/migrations/"+file,"utf8"));
  const siteId=randomUUID();await sql.query("INSERT INTO acq_sites(id,identity_key) VALUES($1,'example')",[siteId]);
  const parking=await applyCaseCommand(sql,"reviewer",{action:"create",siteId,name:"Parking",use:"Employee parking",route:"Lease"});
  const other=await applyCaseCommand(sql,"reviewer",{action:"create",siteId,name:"Charging",use:"Charging pit stop",route:"Lease"});
  const event=caseEvent.parse({kind:"parking",record:offer(12),date,owner:"Test lead",evidence:"Provider statement",source:"https://example.test/receipt",nextCheck:"Confirm terms"});
  await applyCaseCommand(sql,"reviewer",{action:"record",siteId,caseId:parking.id,version:0,event});
  await assert.rejects(applyCaseCommand(sql,"reviewer",{action:"record",siteId,caseId:other.id,version:0,event}),/employee-parking/);
  await assert.rejects(applyCaseCommand(sql,"reviewer",{action:"record",siteId,caseId:parking.id,version:0,event}),/changed/);
  assert.equal((await acquisitionCases(sql,siteId)).find(c=>c.id===parking.id)?.events[0].event.source,event.source);
});
test("near and wider price comparisons retain their own scope and never create a cost ceiling",()=>{
  const row=parkingRecord.parse({type:"comparison",depot:"Depot A",catchment:"Immediate area",radiusMiles:1,
    price:100,currency:"USD",basis:"Per stall per month",sampleSize:4});
  const broad=parkingRecord.parse({...row,catchment:"Wider area",radiusMiles:5,price:80,sampleSize:null});
  const current=currentParking([evidence(row),evidence(broad,2)]);
  assert.equal(current.comparables.length,2);assert.equal(current.supply,null);
  assert.equal(parkingCriteria(100,null),"Unknown");
});

test("excess allocations to one demand do not cover another demand",()=>{
  const plan=[evidence(offer(20)),evidence(d("First",10,10,20)),evidence(d("Second",10,10,0),2,"b")];
  const result=parkingCoverage(plan,date,date)!;
  assert.equal(result.assigned,20);assert.equal(result.short,0);assert.equal(result.open,10);
});
