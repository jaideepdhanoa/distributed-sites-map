import assert from "node:assert/strict";
import test from "node:test";
import {screenLedger,type LedgerBasis} from "../../lib/charging/screenLedger";
import {areaCounts,assessedParcel} from "../../lib/spaces/assessedMix";
import {groundFootprintId} from "../../lib/spaces/groundEvidence";
import {layoutStudy} from "../../lib/spaces/layoutStudy";
import type {Aerial,Assessment,Point,Zone} from "../../lib/spaces/options";
import {sketchCase,type ParcelCase} from "../../lib/spaces/parcelLayout";

const frame:Aerial={width:200,height:200,metersPerPixel:.3048,id:"grid",src:"",source:"Synthetic grid",date:""};
const box=(x:number,y:number,right:number,bottom:number):Point[]=>[[x,y],[right,y],[right,bottom],[x,bottom]];
const court:Zone={label:"Court",kind:"parking",points:box(4,8,44,30)};
const machines:Zone={label:"Equipment",kind:"vacuum",points:box(54,56,94,65),driveAisle:box(54,44,94,56)};
const initial:ParcelCase={name:"Primary",condition:"Keep the through route open.",
  rows:[{area:court.label,edge:0,angle:90,count:7}]};

function setup(zones:Zone[]=[court,machines],proposal:ParcelCase=initial,extra:Partial<Assessment>={}) {
  const assessment:Assessment={image:frame,zones,status:"reviewed",revision:"aaaaaaaaaaaa",baseline:"unconfirmed",
    cohort:"active",summary:"",recorded:null,segment:"",parcelCases:[proposal],...extra};
  const site={zones,frame,revision:assessment.revision};
  const {cases,groups}=assessedParcel(zones,frame,assessment);
  const selected=cases.find(c=>!c.system)!;
  assert.ok(selected);
  const ledger:LedgerBasis={terms:"purchase",mixId:selected.mixId,componentIds:selected.componentIds,
    parts:areaCounts(selected.rows),priceBasis:"",cashBasis:"",space:"",condition:"",
    inputs:{stalls:selected.rows.reduce((n,r)=>n+r.count,0),volume:100,benchmark:1000,referenceYears:1,referenceStalls:10,
      price:100,years:5,rate:2,closing:1,unitBuild:10,upgrade:20,tax:1,postCost:200,perPost:5,fixed:10,
      insurance:2,ports:2,perCharger:4,cash:3,conversion:5,displaced:2}};
  return {site,assessment,cases,groups,selected,ledger};
}

test("Angles, mapped vacuum access and end clearances redraw independently without changing the selection",()=>{
  const input=setup();
  const before=JSON.stringify(input);
  const trials=layoutStudy(input);
  assert.deepEqual(trials.filter(t=>t.kind==="orientation").map(t=>t.angle),[90,60,45]);
  const conversion=trials.find(t=>t.kind==="conversion")!;
  assert.ok(conversion.delta>0);
  assert.ok(conversion.layout.rows.some(r=>r.area===machines.label && r.sharedAisle));
  assert.match(conversion.check,/release.*lost income/i);
  assert.equal(conversion.base,null);
  assert.equal(conversion.high,null);
  const result=screenLedger(input.ledger,{stalls:conversion.stalls});
  assert.equal(conversion.annualRoom,result.sessions*trials[0].base!-result.annualCost);
  assert.equal(new Set(trials.map(t=>t.id)).size,trials.length);
  for (const trial of trials) {
    assert.equal(sketchCase(trial.layout,input.site.zones,frame)?.stalls.length,trial.stalls);
    assert.equal(trial.delta,trial.stalls-7);
    if (trial.kind!=="reference") assert.equal(trial.layout.mixId,undefined);
  }
  assert.equal(JSON.stringify(input),before);
  assert.deepEqual(layoutStudy(input),trials);
});

test("Common utility budgets isolate staffing and charger steps, including both ends of a row",()=>{
  const input=setup([court]);
  const trials=layoutStudy({...input,baseUtility:3,higherUtility:37});
  const clipped=trials.filter(t=>t.kind==="fallback" && t.stalls===5);
  assert.deepEqual(clipped.map(t=>t.layout.rows[0].offset).sort(),[0,1,2]);
  assert.equal(screenLedger(input.ledger).posts,2);
  const result=screenLedger(input.ledger,{stalls:5,upgrade:3});
  assert.equal(result.posts,1);
  assert.equal(result.chargers,3);
  assert.equal(clipped[0].base,result.perCharge);
  assert.ok(clipped[0].change!<0);
  for (const t of trials) {
    assert.equal(t.base,screenLedger(input.ledger,{stalls:t.stalls,upgrade:3}).perCharge);
    assert.equal(t.high,screenLedger(input.ledger,{stalls:t.stalls,upgrade:37}).perCharge);
    assert.equal(t.change,t.base!-trials[0].base!);
    assert.equal(t.highChange,t.high!-trials[0].high!);
  }
  assert.equal(layoutStudy(input)[0].high,screenLedger(input.ledger,{upgrade:30}).perCharge);
});

test("A parked or operating area needs a usable approach, permitted hours and no contradictory release",()=>{
  const conflicts:Point[]=[[50,60],[98,60]];
  const keep:Zone={kind:"clear",label:"Bypass",points:box(54,45,94,50)};
  const blocked=[
    setup([court,machines],{...initial,approach:conflicts}),
    setup([court,machines],{...initial,retainedAreas:[machines.label]}),
    setup([court,machines,keep]),
    setup([court,{...machines,fitHold:"aisle"}]),
    setup([court,{...machines,useRight:{status:"unavailable",detail:"No release."}}]),
    setup([court,{...machines,points:box(54,56,70,65),driveAisle:undefined}]),
    setup([court,{...machines,kind:"apron"}]),
    {...setup(),workingCondition:"Keep operations."},
    setup([court,machines],initial,{parcelCases:[initial,{name:"Late",period:"evening",condition:"",
      rows:[{area:machines.label,edge:0,angle:90,count:3,sharedAisle:true}]}]}),
  ];
  for (const [i,input] of blocked.entries()) {
    const trials=layoutStudy(input);
    assert.ok(trials.length);
    assert.ok(trials.every(t=>t.layout.rows.every(r=>r.area!==machines.label)),String(i));
    assert.ok(trials.every(t=>t.layout.approach===input.selected.approach));
  }
});

test("A current observed cap applies to angled shared aisles and the aggregate count",()=>{
  const row={...machines,points:box(54,56,94,67)};
  const proposal:ParcelCase={...initial,rows:[{area:row.label,edge:0,angle:90,count:4,sharedAisle:true}]};
  const input=setup([row],proposal,{groundEvidence:{observations:[{area:row.label,id:"field",revision:"aaaaaaaaaaaa",
    detail:"Surveyed row",source:{kind:"field-measurement",reference:"Field",permission:"permitted",date:"2020-01-01"},
    finding:"supports",stalls:[1,5]}]}});
  const trials=layoutStudy(input);
  assert.ok(trials.some(t=>t.angle===60),trials.map(t=>t.label+" "+t.layout.rows[0].angle).join(","));
  assert.ok(trials.some(t=>t.angle===45));
  assert.ok(trials.every(t=>t.stalls<=5));
});

test("A matched photo caution follows the affected trial. A new outline or held record invalidates stale rows",()=>{
  const input=setup();
  const {site,assessment}=input;
  const note="Check the post at the equipment row.";
  assessment.photoChecks=[{area:machines.label,observedArea:machines.label,anchored:true,observation:"Post",nextCheck:note,
    sourceUrl:"",attribution:"",effect:"constraint",date:new Date().toISOString().slice(0,10),footprint:groundFootprintId(assessment,machines)}];
  const trials=layoutStudy(input);
  assert.ok(trials.find(t=>t.kind==="conversion")?.check.includes(note));
  assert.ok(!trials[0].check.includes(note));
  assert.deepEqual(layoutStudy({...input,site:{...site,zones:[{...court,points:box(5,8,45,30)},machines]}}),[]);
  assert.deepEqual(layoutStudy({...input,site:{...site,revision:"bbbbbbbbbbbb"}}),[]);
  assert.deepEqual(layoutStudy({...input,site:{...site,frame:{...frame,width:220}}}),[]);
  assert.deepEqual(layoutStudy({...input,assessment:{...assessment,status:"hold"}}),[]);
  assert.deepEqual(layoutStudy({...input,cases:[],selected:undefined}),[]);
});

test("Missing selection, location uncertainty, stale pricing or unallocated costs never inherit prices",()=>{
  const input=setup([court]);
  const {ledger}=input;
  for (const trial of [
    {...input,selected:undefined},
    {...input,site:{...input.site,browserReview:{status:"identity-uncertain"}}},
    {...input,ledger:{...ledger,mixId:"different"}},
    {...input,ledger:{...ledger,componentIds:{Court:"different"}}},
    {...input,ledger:{...ledger,inputs:{...ledger.inputs,stalls:4}}},
    {...input,ledger:{...ledger,inputs:{...ledger.inputs,benchmark:NaN}}},
    {...input,ledger:{...ledger,allocationNeeded:["conversion" as const]}},
  ]) {
    const rows=layoutStudy(trial);
    assert.ok(rows.length);
    assert.ok(rows.every(r=>[r.base,r.high,r.change,r.highChange,r.annualRoom].every(value=>value===null)));
  }
});
