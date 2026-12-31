import { test } from "node:test";
import assert from "node:assert/strict";
import { rowClearance } from "../../lib/spaces/parcelLayout";
import { visitAnalysis } from "../../lib/spaces/visitAnalysis";
import { browserViewKey, type BrowserGroundReview } from "../../lib/spaces/browserGround";
import type { VisitStudy } from "../../lib/spaces/assessmentLoad";
import type { Assessment, Point } from "../../lib/spaces/options";
import { screenLedger } from "../../lib/charging/screenLedger";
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
