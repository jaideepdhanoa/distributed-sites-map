import assert from "node:assert/strict";
import test from "node:test";
import type { SiteProps } from "../../lib/types";
import { inventorySpaceSites } from "../../lib/spaces/spacePortfolio";
import { groundScreenSource } from "../../lib/spaces/automatedGround";
import { browserQueueState } from "../../lib/spaces/browserQueue";
import { browserGroundReadback, readBrowserGroundReview, readBrowserGroundSummaries, readBrowserQueueAttempt } from "../../lib/spaces/browserGroundLoad";
import { installSnapshotForTests, resetSnapshotForTests } from "../../lib/snapshot/read";

const direct="PIPE-PHX-9891", reverse="PIPE-PHX-9892", other="PIPE-PHX-9893";
const alias="PHX-U9891", reverseAlias="PHX-U9892", clean="PHX-U9893";
const address="10 Example Lane";
const geometry={type:"Point",coordinates:[-110,33]};
const deal=(id:string,status:string,universe:string)=>({geometry,properties:{deal_id:id,kind:"pipeline",city:"PHX",name:"Example",
  stage:"Prospect",address,photo_status:status,universe_id:universe}});
const universe=(id:string,status:string,links:string[])=>({geometry,properties:{site_id:id,city:"PHX",name:"Example",address,
  photo_status:status,linked_deal_ids:links} as SiteProps});
const review={status:"inspected",reviewedAt:"2026-05-01T12:00:00Z",siteAddress:address,note:"Example inspection.",
  views:[{angle:"entrance",area:"Gate",sourceUrl:"https://www.google.com/maps/@?api=1&map_action=pano&pano=example",
    captureDate:"2026-03",viewpoint:"Example Street",heading:40,visibility:"clear",observation:"Gate visible.",nextCheck:"Measure clearance."}]};

test("a current photography hold covers linked cards, historical snapshots and the private queue",async()=>{
  const deals=[deal(direct," deferred ",alias),deal(reverse,"",""),deal(other,"Checked",alias)];
  const sites=[universe(alias,"Photos",[other]),universe(reverseAlias,"Deferred",[reverse]),universe(clean,"",[])];
  const inventory=inventorySpaceSites(deals,sites,[]);
  const expected=[direct,reverse,alias,reverseAlias].sort();
  assert.deepEqual(inventory.filter(row=>row.imageryDeferred).map(row=>row.id).sort(),expected);
  const all={version:1,sites:Object.fromEntries(inventory.map(s=>[s.id,review]))};
  const {projectBrowserGround,withheldBrowserSites}=await import("../../scripts/project-browser-ground.mjs");
  const blocked=withheldBrowserSites(deals,sites,{});
  assert.deepEqual([...blocked].sort(),expected);
  for (const guards of [blocked,new Set<string>()]) {
    const result=projectBrowserGround(all,inventory,guards);
    assert.deepEqual(result.counts,{input:6,published:2,withheld:4,unknown:0,locationChanged:0});
    assert.deepEqual(Object.keys(result.file.sites).sort(),[other,clean].sort());
  }
  try {
    installSnapshotForTests({id:"prior",createdAt:review.reviewedAt,files:{"browser-ground-reviews.json":JSON.stringify(all)}});
    assert.deepEqual([...await readBrowserGroundSummaries(inventory)].map(([id])=>id).sort(),[other,clean].sort());
    assert.deepEqual(browserGroundReadback(inventory).map(row=>row.id).sort(),[other,clean].sort());
    for (const held of inventory.filter(s=>s.imageryDeferred)) {
      assert.equal(readBrowserGroundReview(held.id,held),null);
      const attempt=readBrowserQueueAttempt(held);
      assert.deepEqual(attempt,{review:null,locationChanged:false});
      const work=browserQueueState(held,attempt);
      assert.equal(work.state,"held");
      assert.deepEqual(Object.keys(work.location),["reason"]);
      assert.equal(groundScreenSource(held),null);
    }
    const released=inventorySpaceSites([deal(direct,"Photos",alias)],sites,[]).find(s=>s.id===direct)!;
    assert.equal(readBrowserGroundReview(direct,released)?.status,"inspected");
  } finally { resetSnapshotForTests(); }
});

test("a partial database overlay cannot erase a workbook photography hold",async()=>{
  const {applySiteRows}=await import("../../lib/changes/read");
  const {emptySiteFields}=await import("../../lib/changes/site");
  const {paintUniverseMedia}=await import("../../lib/universeMedia");
  const photo=[{role:"street_frontage",view_url:review.views[0].sourceUrl}];
  for (const [snapshotStatus,databaseStatus] of [["Deferred",""],["Photos"," deferred "],["Deferred","Photos"]]) {
    const props={photo_status:snapshotStatus,photos:photo,street_view_url:review.views[0].sourceUrl};
    const row={...emptySiteFields(),photo_status:databaseStatus,photo_refs:JSON.stringify(photo),facts:{},sheet:"{}"};
    const pipe=applySiteRows({features:[{properties:{...props,deal_id:direct}}]},[{...row,site_id:direct}]);
    const site=paintUniverseMedia({features:[{properties:{...props,site_id:alias}}]},[{...row,site_id:alias}]);
    for (const feature of [pipe.features[0],site.features[0]]) {
      assert.equal(feature.properties.photo_status,"Deferred");
      assert.equal(Boolean(feature.properties.street_view_url),false);
      assert.deepEqual(feature.properties.photos,[]);
    }
  }
});
