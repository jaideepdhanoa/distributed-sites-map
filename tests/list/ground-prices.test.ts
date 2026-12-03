import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionOffer } from "../../lib/charging/acquisitionOffer";
import { groundPrices } from "../../lib/charging/groundPrices";
import { summarize } from "../../lib/charging/summary";
import { pipelineCost, screenBasis } from "../../lib/charging/pipelineCost";
import { listScreen, listSpace } from "../../lib/charging/listScreen";
import { displayedFit } from "../../lib/charging/pipelineCost";
import type { PreliminaryCost } from "../../lib/charging/preliminary";
import { compareUtility, utilityEvidence, type UtilityLayout } from "../../lib/charging/utility";
import { siteReadings } from "../../lib/siteMeasures";
import type { PipelineFit } from "../../lib/spaces/pipelineFit";
import type { DealProps } from "../../lib/types";

const fit:PipelineFit = {value:"Earlier estimate", count:12, basis:"Earlier layout",
  groundFit:{status:"conditional",low:4,high:7,checks:["Check the shared aisle during the wash queue."]}};
const checked = {status:"verified" as const,low:4,high:4,checks:[]};

test("pipeline, comparison and map keep the supported count beside its conditional ceiling",()=>{
  const display = displayedFit(fit)!;
  assert.equal(display.value,"4 supported · up to 7 conditional");
  assert.equal(display.count,4);
  assert.match(display.basis,/shared aisle/);
  const pins = siteReadings({chargingSpace:fit} as DealProps);
  assert.equal(pins.spaces.pin,"4–7 spaces");
  assert.equal(pins.spaces.mark,"ring");
  const unresolved = {...fit, groundFit:{...fit.groundFit!, low:0}};
  assert.equal(listSpace(unresolved).group,"positive");
  assert.equal(listSpace({...fit,groundFit:{status:"hold",low:0,high:0,checks:[]}}).count,null);
  assert.equal(listSpace({...fit,groundFit:{...checked,low:0,high:0}}).group,"zero");
});

test("only a costed compatible footprint supplies a supported price",()=>{
  const estimate = {layouts:[
    {condition:"Shared edge",stalls:7,groundFit:fit.groundFit,base:{perCharge:12},downside:{perCharge:14}},
    {condition:"Side court",stalls:4,groundFit:checked,base:{perCharge:18},downside:{perCharge:20}},
  ]} as PreliminaryCost;
  const prices = groundPrices(fit,estimate)!;
  assert.equal(prices.conditional?.central,12);
  assert.equal(prices.supported?.central,18);
  assert.equal(prices.supported?.condition,"Side court");
  assert.ok("layouts" in estimate);
  const partial = groundPrices(fit,{...estimate,layouts:estimate.layouts.slice(0,1)})!;
  assert.equal(partial.supported,undefined);
  assert.equal(partial.conditional?.higher,14);
});

test("a traced conditional-only site reaches the public pricing projection without a supported offer",()=>{
  const conditional = {status:"conditional" as const,low:0,high:7,checks:["Document the shared aisle."]};
  const site = {kind:"pipeline",stage:"Desk screen",business_type:"Car wash",asking_price:100,
    purchase:{inputs:{cash:5000,ownership:"Yes"},assumptions:{horizon:10,demand:10,hub:1000000,capital:0,closing:0.1,
      charging:{charges:100000,perPost:3,ports:2,unitBuild:10000,upgrade:20000,attendant:12000,
        fixed:2000,insurance:1000,perCharger:500,tax:0.01}}},
    chargingSpace:{value:"Earlier outline",basis:"Example",count:0,groundFit:conditional,layouts:[
      {mixId:"shared-court",stalls:7,parcel:true,condition:"Shared court",groundFit:conditional}]}} as DealProps;
  site.charging = summarize(site,"example");
  assert.equal(site.charging.fitReview?.status,"unmeasured");
  assert.equal(site.charging.groundPrices?.conditional?.stalls,7);
  assert.equal(site.charging.groundPrices?.supported,undefined);
  assert.equal(site.charging.offerCase,undefined);
  assert.equal(site.charging.result.siteCost,null);
  assert.equal(listScreen(site).group,"conditional");
  assert.match(pipelineCost(site.charging).basis,/Conditional fit/);
  assert.equal(screenBasis(site.charging),"screen");
});

test("a conditional aisle cannot win a supported utility screen or an acquisition offer",()=>{
  const layout = (key:string,stalls:number,basis:"supported"|"conditional"):UtilityLayout=>({key,name:key,condition:key,
    drawn:true,assumed:false,stalls,sessions:stalls*1000,annualFactor:0.1,purchaseFactor:0.1,annualWithoutUtility:50000,
    target:500,terms:"purchase",price:100,priceBasis:"Example",cashBasis:"Example",mix:key,areas:undefined,
    priceSource:null,priceDate:null,validation:undefined,groundBasis:basis});
  const smaller = layout("0",4,"supported"), larger = layout("1",7,"conditional");
  const grid = utilityEvidence({} as DealProps);
  const pair = compareUtility([larger,smaller],grid);
  assert.equal(pair.central?.layout.key,smaller.key);
  assert.equal(acquisitionOffer(pair.rows,100)?.stalls,4);
  const only = compareUtility([larger],grid);
  assert.equal(only.central,undefined);
  assert.equal(only.reference?.layout.key,larger.key);
  assert.equal(acquisitionOffer(only.rows,100),undefined);
});
