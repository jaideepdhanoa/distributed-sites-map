import assert from "node:assert/strict";
import test from "node:test";
import { savedVisitCase, visitAreaEvidence, visitExport, visitGate, visitLayoutSummary } from "../../lib/selection/visitShortlist";
import type { NativeVisit } from "../../lib/selection/nativeVisit";
import type { SelectionRow } from "../../lib/selection/screen";
import type { VisitAlternative, VisitRecommendation } from "../../lib/selection/visitRecommendations";

const recommendation:VisitRecommendation={siteId:"PIPE-TST-9800",city:"PHX",rank:1,status:"recommended",reasons:["Active offering"],nextCheck:"Measure ingress",alternatives:[],sourceRevision:null,layoutRevision:null};
const choice:NativeVisit={siteId:recommendation.siteId,version:1,choice:{decision:"Visit",preferredDate:"2026-12-18",note:null,actor:"Example visitor",updatedAt:"2026-12-05T08:00:00Z"},booking:null};
const booked:NativeVisit={...choice,booking:{status:"Ready to arrange",condition:"Confirmed by operator",confirmedDate:"2026-12-19",actor:"Example coordinator",updatedAt:"2026-12-06T08:00:00Z"}};

test("suggested visit and preference do not grant access; changed evidence overrides clearance",()=>{
  assert.equal(visitGate(recommendation,choice).status,"Evidence needed first");
  assert.equal(visitGate(recommendation,booked).status,"Evidence needed first");
  assert.deepEqual(visitGate({...recommendation,status:"hold"},booked),{status:"On hold",reason:"Measure ingress"});
  assert.equal(visitGate({...recommendation,status:"evidence-needed"},booked).status,"Evidence needed first");
  assert.equal(visitGate(recommendation,{...booked,choice:{...choice.choice!,decision:"Pass"}}).status,"On hold");
});

test("saved case uses its stored amount and freshness",()=>{
  const summary={name:"Operator plan",selected:"case-1:2",selectedStalls:6,selectedSiteCost:21.81,stale:true};
  assert.equal(savedVisitCase(undefined),"Selection unavailable");
  assert.equal(savedVisitCase({...summary,selected:null}),"None selected");
  assert.equal(savedVisitCase(summary),"Operator plan · 6 stalls · $21.81 / charge as saved · Needs recalculation against current inputs");
});

test("visit CSV escapes untrusted values and includes current record dates",()=>{
  const row={id:recommendation.siteId,name:"=example()",mapped:true,city:"PHX"} as SelectionRow;
  const csv=visitExport([{row,recommendation}],{[row.id]:booked},"https://example.test");
  assert.ok(csv.includes('"\'=example()"'));
  assert.match(csv,/[,"]https:\/\/distributedsites\.com\/\?site=PIPE-TST-9800[,"]/);
  assert.ok(!csv.includes("funnel=pipeline"));
  assert.ok(csv.includes('"Visit","2026-12-18","Evidence needed first","2026-12-19"'));
  assert.ok(visitExport([{row,recommendation}],undefined,"https://example.test").includes("Visit records unavailable"));
});

test("site cards and export keep a reviewed-frame interval separate from pin distance",()=>{
  const facts:NonNullable<SelectionRow["visitFacts"]>={serviceArea:"near_0_5",serviceAreaMethod:"reviewed-frame",serviceAreaPolygon:"Example polygon",
    serviceAreaDistanceRangeMi:[1.011,1.029],serviceAreaFrame:{frameId:"example-frame",layoutRevision:"example-revision",reviewedOn:"2026-12-01",countyCheckedOn:"2026-11-28",countySource:"https://example.test/county-proof",layoutSource:"https://example.test/layout",bounds:[0,0,1,1]}};
  assert.deepEqual(visitAreaEvidence(facts).range,[1.011,1.029]);
  assert.equal(visitAreaEvidence(facts).point,null);
  assert.equal(visitAreaEvidence(facts).description,"1.01–1.03 mi across the frame");
  assert.equal(visitAreaEvidence({...facts,serviceArea:"inside",serviceAreaDistanceRangeMi:[0,0]}).description,"Whole reviewed frame inside");
  assert.equal(visitAreaEvidence({serviceArea:"inside",serviceAreaMethod:"map-pin",serviceAreaPolygon:"Example polygon",serviceAreaDistanceMi:0}).description,"0 mi from pin");
  assert.equal(visitAreaEvidence({serviceAreaMethod:"reviewed-frame",serviceAreaPolygon:"Example polygon",serviceAreaDistanceMi:1}).method,"Unverified");
  assert.equal(visitAreaEvidence({...facts,serviceAreaDistanceMi:1}).method,"Unverified");
  assert.equal(visitAreaEvidence({...facts,serviceAreaDistanceRangeMi:[4.9,5.1]}).method,"Unverified");
  const row={id:recommendation.siteId,name:"Example site",mapped:true,city:"PHX",visitFacts:facts} as SelectionRow;
  const csv=visitExport([{row,recommendation}],{},"https://example.test");
  assert.ok(csv.includes('"Reviewed frame","Example polygon","","1.011","1.029","2026-12-01","2026-11-28"'));
});

test("visit cards and CSV distinguish an actual recommended layout from the largest compatible drawing",()=>{
  const smaller:VisitAlternative={key:"a",footprintId:"row-a",stalls:3,support:"conditional",areas:["Yard"],checks:[],
    condition:"Keep the business open",baseCost:28,highCost:31,price:50,terms:"purchase",supportedStalls:0,conditionalStalls:3,
    benchmark:null,baseUtility:null,highUtility:null,utilityBasis:null,priceBasis:null,cashBasis:null,validation:null,
    retainedCash:null,conversionCost:null,displacedIncome:null,sourceUrl:null,priceDate:null};
  const maximum={...smaller,key:"b",footprintId:"row-b",stalls:7,conditionalStalls:7,condition:"Release the yard",price:100,baseCost:17,highCost:22};
  const differentPrice={...maximum,key:"z",price:220,baseCost:29,highCost:39};
  const excluded={...smaller,key:"c",stalls:10};
  const row={id:"example-site",name:"Example",city:"PHX",mapped:true,visitFacts:{comparableAsk:100},
    chargingSpace:{groundFit:{status:"conditional",low:0,high:7,checks:[]},layouts:[{mixId:"row-b",stalls:7,rights:{checks:["Verify access."]}}]}} as SelectionRow;
  const alternatives=[smaller,differentPrice,maximum,excluded];
  const csvRow=(rec:VisitRecommendation)=>{
    const [header,values]=visitExport([{row,recommendation:rec}],{},"https://example.test").trim().split("\r\n")
      .map(line=>line.slice(1,-1).split('","'));
    assert.equal(new Set(header).size,header.length);
    assert.equal(values.length,header.length);
    return Object.fromEntries(header.map((key,i)=>[key,values[i]]));
  };
  for (const status of ["hold","evidence-needed","recommended"] as const) {
    const rec={...recommendation,status,alternatives};
    const actual=visitLayoutSummary({row,recommendation:rec});
    assert.equal(actual.maximum,maximum);
    assert.deepEqual(actual.checks,["Verify access."]);
    assert.equal(actual.lead,status==="recommended"?smaller:undefined);
    const values=csvRow(rec);
    assert.equal(values["Lead layout"],status==="recommended" ? smaller.condition : "");
    assert.equal(values["Base cost per charge"],status==="recommended" ? "28" : "");
    assert.equal(values["Largest measured stalls"],"7");
    assert.equal(values["Largest layout modeled price"],"100");
    assert.equal(values["Largest layout base cost per charge"],"17");
    assert.equal(values["Largest layout higher-utility cost per charge"],"22");
    assert.equal(values["Largest layout checks"],"Verify access.");
    assert.equal(values["Largest layout scenario key"],"b");
  }
  const rec={...recommendation,alternatives:[maximum,differentPrice]};
  assert.equal(visitLayoutSummary({row,recommendation:rec}).maximum,maximum);
  assert.equal(visitLayoutSummary({row:{...row,chargingSpace:{...row.chargingSpace!,groundFit:{status:"hold",low:0,high:0,checks:[]}}},recommendation:rec}).maximum,undefined);
});

test("visit CSV labels the shared higher cost as filed or the +50% estimate",()=>{
  const shared = {order:1, mixId:"m", status:"priced", drawingAvailable:true, layoutRevision:"v4", stalls:9, price:2300000, baseCost:19.25, higherCost:20.5912, higherEstimated:false};
  const filed = {id:"PIPE-PHX-9200", name:"Filed higher", mapped:true, city:"PHX", financeVisible:true, charging:{workingLayout:shared}} as unknown as SelectionRow;
  const estimated = {id:"PIPE-MIA-9201", name:"Estimated higher", mapped:true, city:"MIA", financeVisible:true,
    charging:{workingLayout:{...shared, higherCost:17.2123, higherEstimated:true}}} as unknown as SelectionRow;
  const none = {id:"PIPE-PHX-9202", name:"No shared layout", mapped:true, city:"PHX", financeVisible:true} as unknown as SelectionRow;
  const lines = visitExport([{row:filed,recommendation},{row:estimated,recommendation},{row:none,recommendation}],undefined,"https://example.test")
    .replace(/^\uFEFF/,"").trim().split("\r\n");
  const cells = (line: string) => { const out: string[] = []; let c = ""; let q = false;
    for (let i = 0; i < line.length; i++) { const ch = line[i];
      if (q) { if (ch === '"' && line[i+1] === '"') { c += '"'; i++; } else if (ch === '"') q = false; else c += ch; }
      else if (ch === '"') q = true; else if (ch === ",") { out.push(c); c = ""; } else c += ch; }
    out.push(c); return out; };
  const header = cells(lines[0]);
  const at = (name: string) => header.indexOf(name);
  assert.equal(at("Shared higher cost basis"), at("Shared higher cost per charge") + 1);
  assert.equal(header[at("Shared higher cost basis") + 1], "Shared case status");
  const rows = lines.slice(1).map(cells);
  const byId = Object.fromEntries(rows.map(r => [r[at("Site ID")], r]));
  const link = new URL(byId[filed.id][at("Shared drawing URL")]);
  assert.equal(link.searchParams.get("spaceRevision"), "v4");
  assert.equal(link.searchParams.get("mix"), shared.mixId);
  assert.equal(byId[filed.id][at("Shared higher cost per charge")], "20.59");
  assert.equal(byId[filed.id][at("Shared higher cost basis")], "Filed");
  assert.equal(byId[estimated.id][at("Shared higher cost per charge")], "17.21");
  assert.equal(byId[estimated.id][at("Shared higher cost basis")], "+50% estimate");
  assert.equal(byId[none.id][at("Shared higher cost per charge")], "");
  assert.equal(byId[none.id][at("Shared higher cost basis")], "");
  assert.equal(byId[estimated.id][at("Shared base cost per charge")], "19.25");
});
