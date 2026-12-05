import assert from "node:assert/strict";
import test from "node:test";
import { savedVisitCase, visitExport, visitGate } from "../../lib/selection/visitShortlist";
import type { NativeVisit } from "../../lib/selection/nativeVisit";
import type { SelectionRow } from "../../lib/selection/screen";
import type { VisitRecommendation } from "../../lib/selection/visitRecommendations";

const recommendation:VisitRecommendation={siteId:"PIPE-TST-9800",city:"PHX",rank:1,status:"recommended",reasons:["Active offering"],nextCheck:"Measure ingress",alternatives:[],sourceRevision:null,layoutRevision:null};
const choice:NativeVisit={siteId:recommendation.siteId,version:1,choice:{decision:"Visit",preferredDate:"2026-12-18",note:null,actor:"Example visitor",updatedAt:"2026-12-05T08:00:00Z"},booking:null};
const booked:NativeVisit={...choice,booking:{status:"Ready to arrange",condition:"Confirmed by operator",confirmedDate:"2026-12-19",actor:"Example coordinator",updatedAt:"2026-12-06T08:00:00Z"}};

test("suggested visit and preference do not grant access; changed evidence overrides clearance",()=>{
  assert.equal(visitGate(recommendation,choice).status,"Evidence needed first");
  assert.equal(visitGate(recommendation,booked).status,"Ready to arrange");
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
  assert.ok(csv.includes("https://example.test/?funnel=pipeline&site=PIPE-TST-9800"));
  assert.ok(csv.includes('"Visit","2026-12-18","Ready to arrange","2026-12-19"'));
  assert.ok(visitExport([{row,recommendation}],undefined,"https://example.test").includes("Visit records unavailable"));
});
