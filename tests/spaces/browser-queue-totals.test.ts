import assert from "node:assert/strict";
import test from "node:test";
import { browserQueuePage } from "../../lib/spaces/browserQueue";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

test("the signed-in aggregate accounts for the entire queue across cohorts without disclosing site fields",async()=>{
  const common={city:"PHX",stage:"test",cohort:"active" as const,name:"Synthetic property",mapped:false,linkedSiteIds:[]};
  const sites:SpaceSite[]=[
    {...common,id:"PIPE-PHX-9901",kind:"pipeline",streetAddress:"22 Example Street"},
    {...common,id:"PIPE-PHX-9902",kind:"pipeline",streetAddress:"Address withheld"},
    {...common,id:"MIA-U9903",city:"MIA",kind:"universe",streetAddress:"23 Example Street"},
  ];
  const {browserQueueTotals}=await import("../../scripts/verify-browser-ground.mjs");
  const queue=browserQueuePage(sites,()=>({review:null,locationChanged:false}),{scope:"all",limit:1,after:"",fingerprint:null});
  assert.equal(queue.page.length,1);
  assert.equal(browserQueueTotals({...queue,rows:[]},"due"),null);
  const due=browserQueuePage(sites.map(site=>({...site,pipelineTrack:"charging" as const})),
    ()=>({review:null,locationChanged:false}),{scope:"due",limit:1,after:"",fingerprint:null});
  const checked={...due,rows:due.page.map(c=>({kind:c.site.kind,cohort:c.site.cohort,state:c.work.state}))};
  assert.match(browserQueueTotals(checked,"due")!,/Active acquisition Pipeline \| 1 \| 1/);
  assert.equal(browserQueueTotals({...checked,rows:[]},"due"),null);
  assert.equal(browserQueueTotals({...checked,rows:[{kind:"universe",cohort:"active",state:"ready"}]},"due"),null);
  assert.equal(queue.countsByKind.pipeline.held,1);
  assert.equal(queue.countsByKind.universe.ready,1);
  const summary=browserQueueTotals(queue)!;
  assert.match(summary,/\| All \| 3 \| 2 \| 2 \| 0 \| 0 \| 0 \| 0 \| 0 \| 1 \|/);
  assert.match(summary,/\| Pipeline \| 2 \| 1 \| 1 \| 0 \| 0 \| 0 \| 0 \| 0 \| 1 \|/);
  assert.ok(summary.includes("| MIA | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |"));
  assert.equal(browserQueueTotals({...queue,countsByMarket:{...queue.countsByMarket,PHX:{...queue.countsByMarket.PHX,first:0}}}),null);
  assert.doesNotMatch(summary,/Example|withheld|990|Synthetic/);
  assert.equal(browserQueueTotals({...queue,totalRecords:4}),null);
  assert.equal(browserQueueTotals({...queue,countsByKind:{pipeline:{...queue.countsByKind.pipeline,ready:"1"},universe:queue.countsByKind.universe}}),null);
});
