import { test } from "node:test";
import assert from "node:assert/strict";
import { rowClearance } from "../../lib/spaces/parcelLayout";
import { visitAnalysis } from "../../lib/spaces/visitAnalysis";
import { browserViewKey, type BrowserGroundReview } from "../../lib/spaces/browserGround";
import type { VisitStudy } from "../../lib/spaces/assessmentLoad";
import type { Assessment, Point } from "../../lib/spaces/options";
import { screenLedger } from "../../lib/charging/screenLedger";
import { resolveWorkingLayout } from "../../lib/charging/workingLayout";
import { priceableLayouts } from "../../lib/charging/groundPrices";
import { preliminaryCost } from "../../lib/charging/preliminary";

const camera={area:"Forecourt",observation:"A curb separates the queue.",sourceUrl:"https://example.org/camera",
  captureDate:"2018-04",angle:"front"} as BrowserGroundReview["views"][number];
const key=browserViewKey(camera);
const browser={status:"inspected",views:[camera]} as BrowserGroundReview;
const row:Assessment={status:"hold",segment:"test",cohort:"active",revision:"aaaaaaaaaaaa",summary:"Review",
  baseline:"unconfirmed",recorded:null,zones:[]};
const outline:Point[]=[[0,0],[100,0],[100,100],[0,100]];
const trial={...row,status:"reviewed" as const,zones:[{id:"one",label:"Paving",kind:"parking" as const,
  points:[[5,5],[95,5],[95,95],[5,95]] as Point[]}],parcelCases:[{name:"Across",condition:"Check the queue",
    rows:[{area:"Paving",edge:0,angle:90 as const,count:2}]}]};
const alt={id:"one",title:"First",test:"Check curb",assessment:trial,links:{one:[key],route:[key]}};
const study:VisitStudy={version:1,asOf:"2026-01-01",baseRevision:row.revision,baseImageId:null,
  image:{width:100,height:100,metersPerPixel:.3048,id:"aaaaaaaaaaaaaaaa",src:"",source:"fixture",date:""},
  alternatives:[alt,{...alt,id:"two",title:"Second"}],outline,
  pricing:{purchaseUSD:100,annualCashUSD:20,conversionUSD:5,lowUtilityUSD:50,highUtilityUSD:75,
    sourceUrl:"https://example.org/plan",notes:"Illustrative"}};
const input={row,study,browser,current:true,checks:[]};
const finance={site:{kind:"pipeline",stage:"Active",deal_id:"fixture"},assumptions:{
  horizon:5,demand:2,capital:.06,closing:.01,hub:200,charging:{charges:100,ports:2,perPost:2,
    attendant:10,unitBuild:20,upgrade:10,fixed:4,insurance:1,perCharger:1,tax:.02}
}} as unknown as NonNullable<Parameters<typeof visitAnalysis>[0]["finance"]>;

test("a disputed numeric ask cannot be recycled into the default purchase comparison",()=>{
  const site={...finance.site,purchase:{inputs:{priceProblem:true,ask:100,ownership:"Yes"},
    assumptions:finance.assumptions}} as typeof finance.site;
  const pending=preliminaryCost(site,finance.assumptions);
  assert.ok("reason" in pending && pending.disputedPrice);
  const controlled=preliminaryCost(site,finance.assumptions,{terms:"lease",rights:"controlled",values:{rent:1}});
  assert.ok(!("reason" in controlled) || !controlled.disputedPrice);
  assert.equal(site.purchase?.inputs.ask,100);
});

test("a new record and an unassigned observation cannot create a priced layout",()=>{
  const empty=visitAnalysis({checks:[],browser,current:true});
  assert.deepEqual(empty.cases,[]);
  assert.deepEqual(empty.unlinked,[key]);
});
test("overlapping alternatives stay separate and an old camera confers no support",()=>{
  const result=visitAnalysis(input);
  assert.equal(result.views[0].historical,true);
  assert.equal(result.cases.length,2);
  assert.equal(result.unlinked.length,0);
  for (const c of result.cases) {
    assert.equal(c.supported,null);
    assert.equal(c.rights,0);
    assert.equal(c.ledger,undefined);
    assert.equal(c.drawing.rows[0].count,2);
  }
  assert.ok(!JSON.stringify(result).includes("example.org/plan"));
});
test("each purchase test recalculates from the ledger and ignores unrelated views",()=>{
  const result=visitAnalysis({...input,finance});
  assert.equal(result.cases.length,2);
  for (const c of result.cases) {
    assert.ok(c.ledger);
    assert.equal(c.ledger.terms,"purchase");
    assert.equal(c.ledger.inputs.stalls,2);
    const base=screenLedger(c.ledger);
    assert.ok(screenLedger(c.ledger,{upgrade:c.high}).annualCost>base.annualCost);
    assert.equal(screenLedger(c.ledger,{displaced:15}).annualCost,base.annualCost+15);
  }
  const noRoute={...study,alternatives:[{...alt,links:{one:[key]}}]};
  assert.equal(visitAnalysis({...input,finance,study:noRoute}).cases[0].ledger,undefined);
  assert.equal(visitAnalysis({...input,finance,browser:null}).cases[0].ledger,undefined);
});
test("stale revisions, unavailable edits and geometry outside the boundary are withheld",()=>{
  assert.equal(visitAnalysis({...input,row:{...row,revision:"bbbbbbbbbbbb"}}).cases.length,0);
  assert.equal(visitAnalysis({...input,current:false}).cases.length,0);
  assert.equal(visitAnalysis({...input,study:{...study,outline:[[0,0],[2,0],[2,2],[0,2]]}}).cases.length,0);
});

test("the larger envelope uses actual curb frontage and angled end space",()=>{
  const edge={area:"Paving",angle:90 as const,count:10,edge:0};
  const zone=trial.zones[0], base=rowClearance(zone,study.image,edge)!;
  assert.equal(base.frontage,90);
  assert.equal(base.shortfall,0);
  const larger=rowClearance(zone,study.image,edge,10,20)!;
  assert.equal(larger.shortfall,10);
  assert.equal(larger.parkingDepth+larger.aisle,44);
  const angled=rowClearance(zone,study.image,{...edge,angle:60,count:8})!;
  assert.ok(angled.required>89 && angled.required<90);
  assert.equal(angled.aisle,18);
});

test("access probes bind to a single drawing and never upgrade support or change its mix",()=>{
  const site={...trial,image:study.image};
  const query={row:site,current:true,browser:null,checks:[]};
  const first=visitAnalysis(query).cases[0];
  assert.ok(first);
  const path:Point[]=[[15,2],[15,34]];
  const route={mixId:first.id,revision:site.revision,frameId:site.image.id,status:"conflict" as const,
    note:"Keep lane free",source:"Field notes",approach:path,branches:[path],checks:[{p:path[0],title:"Gate",text:"Check width"}]};
  const result=visitAnalysis({...query,routes:[route]});
  assert.equal(result.cases.filter(c=>c.route).length,1);
  assert.deepEqual(result.cases[0].drawing,first.drawing);
  assert.equal(result.cases[0].supported,null);
  assert.equal(result.cases[0].ledger,undefined);
  assert.match(result.cases[0].reason!,/conflict/i);
  for(const change of [{frameId:"different"},{revision:"different"},{mixId:"different"}]){
    const stale=visitAnalysis({...query,routes:[{...route,...change}]});
    assert.ok(stale.cases.every(c=>!c.route));
    assert.ok(stale.warnings.length);
  }
  const moved=visitAnalysis({...query,routes:[route],edited:site.zones.map(z=>({...z,points:outline}))});
  assert.ok(moved.cases.every(c=>!c.route));
  assert.equal(visitAnalysis({...query,routes:[route],current:false}).cases.length,0);
});

test("a separate study frame cannot borrow routes from the active parcel or price blocked rows",()=>{
  const route={mixId:"study:one",revision:trial.revision,frameId:study.image.id,status:"conflict" as const,
    note:"Obstructed",source:"Test",approach:outline,checks:[{p:outline[0],title:"Entry",text:"Check gate"}]};
  const data=visitAnalysis({...input,finance,routes:[route]});
  assert.equal(data.cases[0].route,route);
  assert.equal(data.cases[0].ledger,undefined);
  assert.equal(data.initial,"study:two");
  assert.ok(data.cases[1].ledger);
  assert.equal(data.cases[1].route,undefined);
  assert.ok(visitAnalysis({...input,routes:[{...route,frameId:"other"}]}).warnings.length);
});

test("field tests require exact routes and price each smaller option independently",()=>{
  const reduced={...trial,parcelCases:[{...trial.parcelCases[0],rows:[{...trial.parcelCases[0].rows[0],count:1}]}]};
  const smaller={...alt,id:"smaller",assessment:reduced};
  const routes=[alt,smaller].map(a=>({mixId:"study:"+a.id,revision:a.assessment.revision,frameId:study.image.id,status:"partial" as const,
    note:"Verify turns",source:"Test",approach:outline,checks:[{p:outline[0],title:"Access",text:"Check width"}]}));
  const query={...input,study:{...study,alternatives:[alt,smaller]},finance,routes};
  const result=visitAnalysis(query);
  assert.equal(result.fieldTest?.first.stalls,2);
  assert.equal(result.fieldTest?.smaller?.stalls,1);
  assert.notEqual(result.fieldTest?.first.high,result.fieldTest?.smaller?.high);
  assert.equal(result.fieldTest?.first.base,screenLedger(result.cases[0].ledger!).perCharge);
  assert.equal(visitAnalysis({...query,browser:null}).fieldTest,undefined);
  assert.equal(visitAnalysis({...query,routes:[{...routes[0],frameId:"stale"}]}).cases[0].ledger,undefined);
  const blocked=visitAnalysis({...query,routes:[{...routes[0],status:"conflict"},routes[1]]});
  assert.equal(blocked.fieldTest?.first.id,"study:smaller");
  assert.equal(blocked.fieldTest?.smaller,undefined);
});
test("a blocked mix stays drawable but cannot price or hide a different equal-sized layout",()=>{
  const first={mixId:"trial-a",condition:"Entry",parcel:true,stalls:2,parts:[{area:"west",stalls:2}],accessConflict:true};
  const second={...first,mixId:"trial-b",accessConflict:undefined};
  const site={...finance.site,chargingSpace:{layouts:[first,second]},opportunityReview:{
    primary:{route:"Operating acquisition",disposition:"Investigate"},workingLayout:{mixId:first.mixId,stalls:first.stalls,condition:"Test"}}
  } as unknown as typeof finance.site;
  const check=resolveWorkingLayout(site,finance.assumptions);
  assert.equal(check?.status,"needs-review");
  assert.equal(check?.drawingAvailable,true);
  assert.equal(check?.baseCost,null);
  assert.equal(check?.higherCost,null);
  assert.deepEqual(priceableLayouts(site),[second]);
});
