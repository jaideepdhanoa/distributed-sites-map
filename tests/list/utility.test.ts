import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { compareUtility,currentUtilityRates,defaultUtilityTrial,parcelGap,priceLayout,utilityEvidence,type UtilityLayout,type LayoutTrial } from "../../lib/charging/utility";
import { utilityRevision,utilitySaveSchema,saveUtility,utilityHistory } from "../../lib/charging/utilityStore";
import { memorySql } from "../helpers/sql";
import { migrate } from "../../lib/actions/migrate";
import { caseHistory,activeCases } from "../../lib/charging/store";
import type { DealProps } from "../../lib/types";

const site={} as DealProps, grid=utilityEvidence(site);
const layout=(key:string,stalls:number,annual:number):UtilityLayout=>({key,name:key,condition:key,drawn:true,assumed:false,stalls,
  sessions:stalls*1000,annualFactor:.1,annualWithoutUtility:annual,target:40,terms:"purchase",price:100,priceBasis:"Test",cashBasis:"Test",
  mix:key,areas:undefined,priceSource:null,priceDate:null,validation:undefined});
const layouts=[layout("0",10,100000),layout("1",14,370000)];
test("independent winners at equal utilization and full precision",()=>{
  const managed=compareUtility(layouts,grid);
  assert.equal(managed.central?.layout.stalls,14);
  assert.equal(managed.higher?.layout.stalls,14);
  assert.equal(compareUtility(layouts,grid,{...defaultUtilityTrial,profile:"Unmanaged"}).central?.layout.stalls,10);
  assert.equal(compareUtility([{...layouts[0],target:19.99999}],grid).central,undefined);
  assert.equal(compareUtility([{...layouts[0],drawn:false}],grid).central,undefined);
  assert.equal(compareUtility([],grid).reference,undefined);
  assert.equal(compareUtility([layouts[0],{...layouts[0],key:"2",annualWithoutUtility:90000}],grid).central?.layout.key,"2");
});
test("power evidence applies to the named layout and charging load only",()=>{
  const at=(override:LayoutTrial)=>priceLayout(layouts[0],grid,{...defaultUtilityTrial,overrides:{"0":override}});
  const scope={source:"Example specification",date:"2026-10-01",scope:"Service point A",minKW:1000,maxKW:2000};
  const quote={...scope,method:"quote" as const,quoteLow:100,quoteHigh:200,credit:25};
  assert.equal(at(quote).central,150);
  assert.equal(at({...quote,cap:2501}).central,2250000);
  assert.equal(at({...quote,cap:2500}).central,1000000);
  assert.equal(at({...quote,source:""}).evidenceSkipped,true);
  const route={...scope,method:"route" as const,overhead:10,underground:20,equipmentLow:100,equipmentHigh:300,share:50,credit:500,otherLow:100,otherHigh:300};
  assert.equal(at(route).low,5400);
  assert.equal(at({...route,share:0}).high,300);
  assert.equal(at({...route,otherHigh:undefined}).evidenceSkipped,true);
  const expensive=at({controls:1000,conversion:2000,fees:400,lost:500});
  assert.equal(expensive.remaining,at({}).remaining!-1200);
  const unmanaged=at({profile:"Unmanaged",controls:1000,fees:400});
  assert.equal(unmanaged.controls+unmanaged.fees,0);
  assert.equal(priceLayout(layouts[0],{...grid,nearby:0,frontage:0},defaultUtilityTrial).low,1500000);
  assert.equal(priceLayout(layouts[0],{...grid,nearby:0,frontage:0,conflict:true},defaultUtilityTrial).low,500000);
  assert.equal(priceLayout(layouts[0],grid,{...defaultUtilityTrial,spare:2000}).low,500000);
  assert.equal(priceLayout(layouts[0],grid,{...defaultUtilityTrial,spare:2000,spareSource:"Service letter",spareDate:"2026-10-01"}).high,0);
});
test("a withheld parcel leaves physical fit unknown",()=>{
  const blind={address:"address to come",opportunityReview:{primary:{next:"Request survey."}}} as DealProps;
  assert.equal(parcelGap(blind,{reason:"Site plan needed"})?.reason,"Address or parcel needed");
  assert.equal(parcelGap({...blind,chargingSpace:{count:0,basis:"Measured",value:"Zero"}},{reason:"Zero"}),undefined);
});
test("utility alternatives reopen their own immutable inputs and retry without a second revision",async()=>{
  const sql=await memorySql();await migrate(sql);
  const id=randomUUID(),siteID="PIPE-PHX-9991",snapshot={layouts,evidence:grid};
  const d=utilitySaveSchema.parse({kind:"utility",id,name:"Evening arrivals",trial:defaultUtilityTrial,sourceRevision:utilityRevision(snapshot)});
  await saveUtility(sql,siteID,"reviewer",d,snapshot);await saveUtility(sql,siteID,"reviewer",d,snapshot);
  const history=await utilityHistory(sql,siteID,id);
  assert.equal(history.history.length,1);assert.equal(history.saved?.inputs.layouts[0].key,"0");
  assert.deepEqual(history.saved?.inputs.rates,currentUtilityRates);
  assert.equal((await caseHistory(sql,siteID)).length,0);assert.equal((await activeCases(sql)).length,0);
  await assert.rejects(saveUtility(sql,siteID,"reviewer",{...d,name:"Different"},snapshot),/another trial/);
  await assert.rejects(saveUtility(sql,siteID,"reviewer",d,{...snapshot,layouts:[]}),/changed/);
});

test("utility assumptions are versioned in saved inputs and affect the evidence revision",()=>{
  const customerRates={...currentUtilityRates,version:"synthetic-rate-test",smallServiceUSD:{low:100,high:200}};
  const snapshot={layouts,evidence:grid};
  assert.notEqual(utilityRevision(snapshot),utilityRevision({...snapshot,rates:customerRates}));
  assert.equal(compareUtility(layouts,grid,defaultUtilityTrial,customerRates).rows[0].central,150);
});
