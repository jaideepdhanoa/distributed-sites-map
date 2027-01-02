import assert from "node:assert/strict";
import test from "node:test";
import type {Sql} from "../../lib/actions/db";
import type {DealProps} from "../../lib/types";
import {calibratedCase, workingLayoutFootprint} from "../../lib/charging/calibration";
import {screenLedger, type LedgerBasis} from "../../lib/charging/screenLedger";
import {saveScreen, scenarioLedger, screenSaveSchema} from "../../lib/charging/screenStore";
import type {WorkingLayout} from "../../lib/charging/workingLayout";

const ledger:LedgerBasis = {
  mixId:"court", terms:"purchase", condition:"Check the aisle.", space:"3 drawn stalls",
  source:"https://example.org/terms",date:"2026-11-01",conversionRecorded:true,displacedRecorded:true,
  priceBasis:"Example", cashBasis:"No operating cash", proxy:15,
  inputs:{stalls:3, volume:100, benchmark:2_000_000, referenceYears:10, referenceStalls:40, price:600000, years:20, rate:8, closing:2,
    unitBuild:40000, upgrade:90000, tax:1, postCost:30000, perPost:12, fixed:5000, insurance:2000, ports:2, perCharger:500,
    cash:0, conversion:0, displaced:0},
};
const working:WorkingLayout = {
  order:1,mixId:"court",stalls:3,price:600000,baseUtility:90000,higherUtility:null,
  retainedCash:0,conversionCost:0,annualDisplaced:0,condition:ledger.condition,
  source:ledger.source!,asOf:ledger.date!,status:"priced",drawingAvailable:true,support:"conditional",supportedStalls:0,
  baseCost:screenLedger(ledger).perCharge,higherCost:screenLedger(ledger,{upgrade:135000}).perCharge,
  higherEstimated:true,benchmark:15,ledger,reason:ledger.condition,parts:[{area:"Court",stalls:3}],layoutRevision:"drawing-2",
};
const trial={...ledger,mixId:"study:test",hypothetical:true,inputs:{...ledger.inputs,stalls:6}};
const site={
  deal_id:"example",chargingSpace:{basis:"Example drawing",revision:"drawing-2",count:3},
  charging:{workingLayout:working,decisionLayouts:{preferred:{role:"preferred",id:trial.mixId,title:"Six stall trial",stalls:6,ledger:trial,
    condition:trial.condition,base:screenLedger(trial).perCharge,high:screenLedger(trial,{upgrade:135000}).perCharge,higherEstimated:true}}},
} as unknown as DealProps;

test("the saved ledger supplies its own operating case and can save a volume scenario alongside a preferred test",async()=>{
  assert.equal(calibratedCase(site)?.values.stalls,6);
  assert.equal(calibratedCase(site,workingLayoutFootprint(working))?.values.stalls,3);
  assert.equal(scenarioLedger(site,trial),trial);
  const request=screenSaveSchema.parse({kind:"screen",id:"00000000-0000-4000-8000-000000000001",name:"Slower turnover",
    sourceRevision:"a".repeat(24),basis:structuredClone(ledger),changes:{volume:75},scenario:0});
  const approved=scenarioLedger(site,request.basis);
  assert.equal(approved,ledger);
  const sql:Sql={
    async exec(){throw Error("Unexpected SQL");},
    async query<T>(statement:string,values?:unknown[]) {
      return {rows:statement.startsWith("SELECT") ? [{inputs:JSON.parse(String(values?.[6]))} as T] : []};
    },
  };
  const saved=await saveScreen(sql,site.deal_id,"reviewer",request,undefined,approved);
  assert.equal(saved.inputs.basis.mixId,working.mixId);
  assert.equal(saved.inputs.changes.volume,75);
  await assert.rejects(saveScreen(sql,site.deal_id,"reviewer",request,undefined,trial),/screening inputs changed/);
});

test("a matching name or number of stalls cannot authorize a stale or altered ledger",()=>{
  assert.equal(scenarioLedger(site,{...ledger,inputs:{...ledger.inputs,price:1}}),undefined);
  assert.equal(scenarioLedger(site,{...ledger,mixId:"unrelated"}),undefined);
  const stale=structuredClone(site);
  stale.chargingSpace!.revision="drawing-3";
  assert.equal(scenarioLedger(stale,ledger),undefined);
  const changed=structuredClone(site);
  changed.charging!.workingLayout!.higherCost=1;
  assert.equal(scenarioLedger(changed,ledger),undefined);
});
