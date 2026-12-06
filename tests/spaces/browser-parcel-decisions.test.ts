import assert from "node:assert/strict";
import test from "node:test";
import { browserDecisionChecks } from "../../lib/spaces/browserDecisionChecks";
import { browserViewKey, browserGroundForLocation, type BrowserGroundReview } from "../../lib/spaces/browserGround";
import { currentPhotoChecks, applyPhotoChecks } from "../../lib/spaces/photoChecks";
import { photoFields } from "../../lib/spaces/photoFields";
import { pipelineFit, type PipelineFit } from "../../lib/spaces/pipelineFit";
import { priceableLayouts } from "../../lib/charging/groundPrices";
import { pricingFitReview, caseWithSpaceEvidence } from "../../lib/charging/fitEvidence";
import { displayedFit } from "../../lib/charging/pipelineCost";
import type { ChargingSummary } from "../../lib/charging/summary";
import { sourceRevision } from "../../lib/charging/source";
import type { Inputs } from "../../lib/charging/model";
import type { DealProps } from "../../lib/types";
import type { Assessment,Zone } from "../../lib/spaces/options";

const area=(label:string,x:number):Zone=>({kind:"parking",id:label,label,points:[[x,5],[x+30,5],[x+30,42],[x,42]]});
const west=area("West",5),east=area("East",60);
const row:Assessment={status:"reviewed",baseline:"recorded",summary:"Example plan",cohort:"active",segment:"Wash",recorded:null,
  revision:"111111111111",zones:[west,east],image:{id:"1111111111111111",width:800,height:600,metersPerPixel:.3048,date:"2026-02-01",source:"Synthetic",src:""}};
const base:PipelineFit={count:4,value:"4 spaces",basis:"Measured",layouts:[
  {mixId:"west",stalls:4,condition:"West",parts:[{area:"West",stalls:4}]},
  {mixId:"east",stalls:3,condition:"East",parts:[{area:"East",stalls:3}]}]};
const view:BrowserGroundReview["views"][number]={angle:"entrance",area:"Gate corner",captureDate:"2026-08",
  sourceUrl:"https://www.google.com/maps/@33,-112,3a,75y,24h,90t",heading:24,viewpoint:"Public road",
  visibility:"clear",observation:"The lane crosses the gate apron.",nextCheck:"Measure the swept path."};
type Finding=NonNullable<BrowserGroundReview["decisionFindings"]>[number];
const parcel={siteAddress:"127 North Road",sitePoint:[-112,33] as [number,number]};
function reviewed(f:Partial<Finding>={}, image=view):BrowserGroundReview {
  return {...parcel,status:"inspected",note:"Synthetic inspection.",reviewedAt:"2026-12-05T00:00:00Z",views:[image],
    decisionFindings:[{viewKey:browserViewKey(image),effect:"constraint",area:"Roadside gate",observation:"Visible traffic conflict at gate.",
      nextCheck:"Measure turning clearance at the gate.",...f}]};
}
const date=new Date("2026-12-05T00:00:00Z");
function decision(record:BrowserGroundReview,assessment=row,zones=assessment.zones) {
  return currentPhotoChecks({...assessment,photoChecks:browserDecisionChecks(record,date)},zones);
}
const binding=(footprint:string)=>({footprint,layoutRevision:row.revision,landmark:"A masonry pillar and the rectangular gate recess."});
const verified=(stalls:number,mixId?:string)=>({allOptionsReviewed:true,mixId,siteMaximumStalls:stalls,values:{stalls},
  evidence:{stalls:{status:"verified",source:"Earlier measurements",date:"2026-01-01"}}}) as Inputs;

test("the browser's view alone is contextual; a reviewed, clear new area can reopen a site-wide zero without generating a footprint or price",()=>{
  const raw=reviewed({effect:"candidate"});
  assert.deepEqual(browserDecisionChecks({...raw,decisionFindings:undefined}),[]);
  assert.deepEqual(browserDecisionChecks({...raw,decisionFindings:[]}),[]);
  assert.deepEqual(browserDecisionChecks(browserGroundForLocation(raw,{streetAddress:"128 North Road",geometry:null})),[]);
  const checks=decision(raw);
  assert.equal(checks[0].area,"Roadside gate");assert.equal(checks[0].anchored,false);assert.equal(checks[0].attribution,"Google Street View");
  const initial:PipelineFit={count:0,value:"0",basis:"Earlier assessment"};
  const fit=applyPhotoChecks(initial,checks), deal={chargingSpace:fit} as DealProps;
  assert.deepEqual(priceableLayouts(deal),[]);assert.equal(fit.count,0);
  assert.equal(pricingFitReview(deal,verified(0))?.status,"unmeasured");
  assert.equal(caseWithSpaceEvidence(deal,verified(0)).values.stalls,null);
  assert.equal(fit.layouts,undefined);
});

test("a unique, measured parcel field changes only its dependent layout; the current selected alternative remains usable",()=>{
  const field=photoFields(row).find(f=>f.zone.id==="West")!;
  const raw=reviewed({binding:binding(field.id)}),checks=decision(raw);
  assert.equal(checks[0].area,"West");assert.equal(checks[0].anchored,true);
  assert.equal(checks[0].browserViewKey,browserViewKey(view));
  const fit=applyPhotoChecks(base,checks), deal={chargingSpace:fit} as DealProps;
  assert.equal(fit.count,3);assert.equal(fit.layouts![0].groundFit?.status,"conditional");assert.equal(fit.layouts![1].groundFit,undefined);
  assert.equal(caseWithSpaceEvidence(deal,verified(4,"west")).values.stalls,null);
  assert.equal(caseWithSpaceEvidence(deal,verified(3,"east")).values.stalls,3);
  const site={id:"PIPE-PHX-0001",name:"Synthetic",market:"PHX",cohort:row.cohort,revision:row.revision,frame:row.image!,center:null,zones:row.zones.map(z=>({...z,edited:false}))};
  let baseline:PipelineFit|undefined;
  const current=pipelineFit(site,{...row,photoChecks:browserDecisionChecks(raw,date)},true,null,undefined,fit=>{baseline=fit});
  assert.ok(baseline?.layouts?.length);assert.ok(current.layouts?.some(l=>l.groundFit?.status==="conditional"));
  const independent=current.layouts?.filter(l=>!l.parts?.some(p=>p.area==="West")) ?? [];
  for (const layout of independent)
    assert.deepEqual(layout.groundFit,baseline?.layouts?.find(l=>l.mixId===layout.mixId)?.groundFit);
  assert.deepEqual(baseline?.layouts?.map(x=>x.groundFit),pipelineFit(site,row,true,null).layouts?.map(x=>x.groundFit));
});

test("moved, ambiguous, unregistered, obscured or historical evidence remains readable and cannot alter a financial decision",()=>{
  const field=photoFields(row).find(f=>f.zone.id==="West")!, raw=reviewed({effect:"candidate",binding:binding(field.id)});
  const held=[
    decision(raw,{...row,revision:"222222222222"}),decision(raw,row,[{...west,points:area("West",18).points},east]),
    decision(raw,row,[west,{...east,label:"West"}]),decision(raw,{...row,image:undefined}),
    decision(raw,{...row,image:{...row.image!,kind:"site-photo"}}),
    decision(reviewed({effect:"candidate"},{...view,captureDate:"2017-06"})),
    decision(reviewed({effect:"candidate"},{...view,visibility:"obscured"})),
    decision(reviewed({effect:"candidate"},{...view,captureDate:null})),
    decision({...raw,views:[view,{...view,heading:25}]}),
    currentPhotoChecks({...row,photoChecks:browserDecisionChecks(raw,date)},row.zones,false),
  ];
  const deal={kind:"pipeline",deal_id:"PIPE-PHX-0001",chargingSpace:base} as DealProps;
  for (const checks of held) {
    assert.equal(checks[0]?.browserViewKey?.length,64);assert.equal(checks[0]?.anchored,false);assert.equal(checks[0]?.referenceOnly,true);
    const projected={...deal,chargingSpace:applyPhotoChecks(base,checks)};
    assert.deepEqual(projected.chargingSpace?.layouts,base.layouts);
    assert.deepEqual(pricingFitReview(projected,verified(0)),pricingFitReview(deal,verified(0)));
    assert.equal(sourceRevision(projected),sourceRevision(deal));
  }
});

test("a traced shared aisle affects only mixes using its route; a later field measurement retires the browser concern",()=>{
  const lane:Zone["points"]=[[10,50],[80,50],[80,60],[10,60]],route="North entry";
  const zones=[{...west,driveAisle:lane,approaches:[{edge:0,id:route}]},{...east,driveAisle:lane,approaches:[{edge:1,id:route}]}];
  const assessment={...row,zones};
  const field=photoFields(assessment).find(f=>f.route===route)!;
  const raw=reviewed({binding:binding(field.id)}),checks=decision(raw,assessment);
  assert.equal(checks[0].route,route);
  const fit=applyPhotoChecks({...base,layouts:base.layouts!.map(l=>({...l,approachesByArea:{[l.parts![0].area]:[l.mixId==="west"?route:"Separate"]}}))},checks);
  assert.deepEqual(fit.layouts!.map(l=>l.groundFit?.status),["conditional",undefined]);
  const measured=(when:string):Assessment=>({...assessment,groundEvidence:{observations:[{id:"visit",area:"West",areaId:"West",revision:row.revision,
    finding:"supports",detail:"Measured access.",approach:route,access:"confirmed",source:{kind:"field-measurement",reference:"Site visit",permission:"permitted",date:when}}]}});
  assert.equal(decision(raw,measured("2026-08-15")).length,1);
  assert.deepEqual(decision(raw,measured("2026-09-01")),[]);
});

test("a constraint on a one-stall recommendation cannot promote an unrelated four- or five-stall alternative",()=>{
  const field=photoFields(row).find(f=>f.zone.id==="West")!;
  const checks=decision(reviewed({binding:binding(field.id)}));
  const layouts=[{stalls:1,condition:"Selected single",parts:[{area:"West",stalls:1}]},
    ...[4,5].map(stalls=>({stalls,mixId:"independent-"+stalls,condition:"Independent alternative",parts:[{area:"East",stalls}]}))];
  const original={count:1,value:"1 space",basis:"Single selected layout",layouts};
  const result=applyPhotoChecks(original,checks);
  assert.equal(result.count,null);assert.deepEqual(result.layouts?.slice(1),layouts.slice(1));
  assert.equal(result.layouts?.[0].groundFit?.status,"conditional");
  assert.equal(result.photoRecommendationLimited,true);
  const site={chargingSpace:result} as DealProps;
  assert.equal(pricingFitReview(site)?.status,"unmeasured");
  assert.equal(pricingFitReview(site,verified(4,"independent-4")),undefined);
  const pricedAlternative={utility:{stalls:5,condition:"Other independently measured layout"}} as ChargingSummary;
  assert.equal(displayedFit(result,pricedAlternative)?.count,null);
  assert.equal(displayedFit(result,{...pricedAlternative,selected:"case:2",stale:false,selectedMix:"independent-4",selectedStalls:4})?.count,4);
  const ground={status:"conditional" as const,low:1,high:4,checks:[]};
  const independentlyMeasured={status:"verified" as const,low:5,high:5,checks:[]};
  const prior={...original,groundFit:ground,layouts:[layouts[0],{...layouts[2],groundFit:independentlyMeasured}]};
  const current=applyPhotoChecks(prior,checks);
  assert.equal(current.groundFit?.low,1);assert.equal(current.groundFit?.high,4);
  assert.equal(current.groundFit?.status,"conditional");
});
