import test from "node:test";
import assert from "node:assert/strict";
import { assessedParcel } from "../../lib/spaces/assessedMix";
import { buildCombinationCatalog, combinationChoices, combinationIds, resolveCombination } from "../../lib/spaces/areaCombination";
import { type Assessment, type Point, type Zone } from "../../lib/spaces/options";
import { type ParcelCase } from "../../lib/spaces/parcelLayout";

const frame={width:200,height:200,metersPerPixel:0.3048};
const rect=(label:string,x:number,y:number,width=22,height=22):Zone=>({
  label,kind:"parking",points:[[x,y],[x+width,y],[x+width,y+height],[x,y+height]]
});
function data(zones:Zone[],filed:ParcelCase[]=[],scale=frame) {
  const assessment={status:"reviewed",revision:"synthetic",zones,parcelCases:filed} as Assessment;
  const {cases,groups}=assessedParcel(zones,scale,assessment);
  return {cases,catalog:buildCombinationCatalog(zones,scale,assessment,cases,groups)};
}
const row=(area:string,count=4)=>({area,edge:0,count,angle:90 as const});
const caseOf=(name:string,areas:string[]):ParcelCase=>({name,condition:"Release the listed areas.",rows:areas.map(a=>row(a))});

test("adds disjoint components one at a time, preserves selected rows, and resolves only exact pricing cases",()=>{
  const zones=[rect("First",5,20),rect("Second",37,20),rect("Third",69,20)];
  const {cases,catalog}=data(zones);
  const all=cases[0];
  const full=combinationIds(all);
  const one=[full[0]];
  const choose=(area:string,ids:string[])=>combinationChoices(catalog,ids,all).find(c=>c.area===area)!;
  const addSecond=choose("Second",one);
  assert.equal(addSecond.state,"add");
  assert.equal(addSecond.stalls,4);
  assert.ok(addSecond.nextIds?.includes(one[0]));
  const two=resolveCombination(catalog,addSecond.nextIds!,all);
  assert.deepEqual([two.valid,two.stalls,two.matchedCase],[true,8,undefined]);
  const addThird=choose("Third",addSecond.nextIds!);
  const three=resolveCombination(catalog,addThird.nextIds!,all);
  assert.equal(three.stalls,12);
  assert.equal(three.matchedCase,all);
  const remove=choose("First",addThird.nextIds!);
  assert.equal(remove.state,"included");
  assert.equal(resolveCombination(catalog,remove.nextIds!,all).stalls,8);
  assert.equal(resolveCombination(catalog,[],all).stalls,0);
  assert.equal(resolveCombination(catalog,[...one,"stale"],all).valid,false);
  assert.equal(resolveCombination(catalog,[...one,...one],all).valid,false);
});

test("overlapping alternative uses with identical geometry remain distinct and require explicit replacement",()=>{
  const zones=[rect("Initial",10,35,20,10),rect("Alternate",10,35,20,10),rect("Separate",60,35,20,10)];
  for(const zone of zones) zone.driveAisle=rect("Lane",zone.points[0][0],22,20,13).points;
  const {catalog}=data(zones);
  const active=combinationChoices(catalog,[]).find(c=>c.area==="Initial")!.nextIds!;
  const withSeparate=combinationChoices(catalog,active).find(c=>c.area==="Separate")!.nextIds!;
  const replace=combinationChoices(catalog,withSeparate).find(c=>c.area==="Alternate")!;
  assert.equal(replace.state,"replace");
  assert.deepEqual(replace.conflicts,["Initial"]);
  assert.deepEqual(resolveCombination(catalog,replace.nextIds!).components.map(p=>p.area).sort(),["Alternate","Separate"]);
  assert.equal(resolveCombination(catalog,[...active,replace.nextIds!.at(-1)!]).valid,false);
});

test("holds, rights, scale and retained operations give reasons without crediting stalls",()=>{
  const west=rect("West",10,30);
  const east=rect("East",50,30);
  const unusable=[{...west,label:"Approach hold",fitHold:"aisle" as const},{...west,label:"Ground hold",fitHold:"footprint" as const},
    {...west,label:"Keep clear",kind:"clear" as const,points:rect("Away",5,65).points},
    {...east,label:"Exclusive",useRight:{status:"unavailable" as const,detail:"Tenant has exclusive use."}}];
  const {catalog}=data([west,east,...unusable]);
  const choices=combinationChoices(catalog,[]);
  for(const [area,reason] of [["Approach hold","approach"],["Ground hold","footprint"],["Keep clear","open"],["Exclusive","exclusive"]]){
    const blocked=choices.find(c=>c.area===area)!;
    assert.equal(blocked.state,"blocked");
    assert.match(blocked.reason,new RegExp(reason,"i"));
  }
  assert.match(combinationChoices(data([west],[],{...frame,metersPerPixel:0}).catalog,[])[0].reason,/scaled/);
  const banks=[west,east].map(z=>({...z,driveAisle:z.points}));
  const independent=data(banks);
  const retained=independent.cases.find(c=>c.retainedAreas?.includes("East"))!;
  assert.ok(retained);
  const choice=combinationChoices(independent.catalog,combinationIds(retained),retained).find(c=>c.area==="East")!;
  assert.equal(choice.state,"blocked");
  assert.match(choice.reason,/keeps East operating/);
});

test("checks the operating window and filed vehicle route when a new area is selected",()=>{
  const a=rect("First",8,30);
  const b=rect("Second",55,30);
  const route=[[47,32],[83,32]] as Point[];
  const restricted={...caseOf("Morning release",["First"]),period:"morning",approach:route};
  const gated={...caseOf("Evening release",["Second"]),period:"evening"};
  const {catalog,cases}=data([a,b],[restricted,gated]);
  const base=cases.find(c=>c.name===restricted.name)!;
  const next=combinationChoices(catalog,combinationIds(base),base).find(c=>c.area==="Second")!;
  assert.equal(next.state,"blocked");
  assert.match(next.reason,/approach|window/i);
  const differentPrice={...base,condition:"Conflicting release",conversionCost:1000};
  const ambiguous={...catalog,cases:[base,differentPrice]};
  assert.equal(resolveCombination(ambiguous,combinationIds(base)).matchedCase,undefined);
  assert.equal(resolveCombination(ambiguous,combinationIds(base),base).matchedCase,base);
});

test("permits a shorter disjoint trial while retaining all currently selected areas",()=>{
  const zones=[rect("Drawn bank",10,40,22,10),rect("Other bank",23,40,32,10)];
  for(const z of zones) z.driveAisle=rect("Lane",z.points[0][0],27,z.points[1][0]-z.points[0][0],13).points;
  const {catalog}=data(zones);
  const initial=combinationChoices(catalog,[]).find(c=>c.area==="Drawn bank")!.nextIds!;
  const other=combinationChoices(catalog,initial).find(c=>c.area==="Other bank")!;
  assert.equal(other.state,"add");
  assert.ok(other.stalls>0 && other.stalls<7);
  const replay=resolveCombination(catalog,other.nextIds!);
  assert.equal(replay.valid,true);
  assert.ok(replay.components.some(c=>c.id===initial[0]));
  assert.equal(replay.stalls,replay.components.reduce((n,c)=>n+c.stalls,0));
});

test("rejects forged slice offsets and restores a changed area only after a fresh selection",()=>{
  const zones=[rect("First",8,35)];
  const {catalog}=data(zones);
  const id=combinationChoices(catalog,[])[0].nextIds![0];
  assert.equal(resolveCombination(catalog,[id+"~95~95"]).valid,false);
  assert.equal(resolveCombination(data([rect("First",9,35)]).catalog,[id]).valid,false);
});

test("offers fresh trials on a filed area without changing the assessed list or pricing the extra stalls",()=>{
  const zone=rect("Measured parking",10,28,32,22);
  const filed={name:"Two marked spaces",condition:"Release only the drawn pair.",rows:[row(zone.label,2)]};
  const {cases,catalog}=data([zone],[filed]);
  const original=cases.find(c=>c.name===filed.name)!;
  assert.ok(cases.every(c=>c.rows.reduce((n,r)=>n+r.count,0)===2));
  const option=combinationChoices(catalog,combinationIds(original),original)[0];
  assert.ok(option.upgrade && option.upgrade.stalls>2);
  assert.match(option.upgrade.reason,/trial/);
  assert.equal(resolveCombination(catalog,option.upgrade.nextIds,original).matchedCase,undefined);
});

test("new external-aisle trials remain inside a mapped or previously drawn access envelope",()=>{
  const band=rect("Narrow band",20,40,30,10);
  const original={name:"Two positions",condition:"Retain the north access.",approach:[[15,34],[26,34]] as Point[],rows:[{...row(band.label,2),sharedAisle:true}]};
  const {catalog}=data([band],[original]);
  const options=catalog.areas[0].options;
  assert.ok(options.length);
  // An untraced lane on the opposite side cannot justify a personal enlargement.
  assert.ok(options.every(o=>o.rows.every(r=>!r.sharedAisle || r.edge===0)));
  const selection=combinationChoices(catalog,combinationIds(catalog.cases[0]),catalog.cases[0])[0];
  assert.ok(selection.upgrade);
  const replay=resolveCombination(catalog,selection.upgrade.nextIds,catalog.cases[0]);
  assert.ok(replay.components[0].rows.every(r=>!r.sharedAisle));
  assert.equal(replay.matchedCase,undefined);
});

test("a new row also protects another chosen area's independently filed approach",()=>{
  const a=rect("Approach owner",8,30);
  const b=rect("Bordering court",55,30);
  const lanes=[[53,32],[83,32],[83,42],[53,42],[53,47],[83,47]] as Point[];
  const filed={...caseOf("Entry to first court",[a.label]),approach:lanes};
  const {catalog,cases}=data([a,b],[filed]);
  const exact=catalog.cases.find(c=>c.name===filed.name)!;
  const fromA=combinationIds(exact);
  const fromB=combinationChoices(catalog,[]).find(c=>c.area===b.label)!.nextIds!;
  const both=resolveCombination(catalog,[...fromA,...fromB]);
  assert.equal(both.valid,false);
  assert.match(both.reason!,/approach/);
  assert.ok(cases.length);
});
