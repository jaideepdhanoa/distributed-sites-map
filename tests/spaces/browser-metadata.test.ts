import test from "node:test";
import assert from "node:assert/strict";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";
import { checkBrowserMetadata } from "../../lib/spaces/browserMetadata";
import { browserQueueState } from "../../lib/spaces/browserQueue";
import { reconcileReview, displayReviewTracking } from "../../lib/spaces/reviewTracking";
import type { BrowserGroundReview } from "../../lib/spaces/browserGround";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

const now=new Date("2026-12-06T18:00:00Z");
const site:SpaceSite={id:"PIPE-PHX-9900",kind:"pipeline",city:"PHX",name:"Synthetic",stage:"Desk",cohort:"active",
  pipelineTrack:"charging",streetAddress:"100 Example Drive",geometry:{type:"Point",coordinates:[-112,33]},mapped:true,linkedSiteIds:[]};
const review:BrowserGroundReview={status:"inspected",reviewedAt:"2026-12-04T00:00:00Z",note:"Looked at the sign.",
  views:[{angle:"frontage",area:"Entry",viewpoint:"South curb",heading:0,visibility:"clear",captureDate:"2026-01",
    sourceUrl:"https://www.google.com/maps/@?api=1&map_action=pano&pano=Original",observation:"Front sign.",nextCheck:"Inspect access."}]};

test("metadata probes require production, a key, a verified eligible point and a throttle lease",async t=>{
  const saved=[process.env.VERCEL_ENV,process.env.GOOGLE_STREET_VIEW_METADATA_KEY];
  t.after(()=>{["VERCEL_ENV","GOOGLE_STREET_VIEW_METADATA_KEY"].forEach((key,i)=>{
    if(saved[i]===undefined) delete process.env[key]; else process.env[key]=saved[i];
  });});
  const commands:(string|number)[][]=[];
  const requests:URL[]=[];
  let leased=true;
  let result:unknown={status:"OK",pano_id:"Fresh",date:"2026-05"};
  const run=(sites=[site],receipt=review)=>checkBrowserMetadata(sites,()=>receipt,new AbortController().signal,now,{
    command:async args=>{commands.push(args);return leased ? "OK" : null;},
    request:async input=>{requests.push(new URL(String(input)));return Response.json(result);},
  });
  process.env.VERCEL_ENV="production";
  delete process.env.GOOGLE_STREET_VIEW_METADATA_KEY;
  assert.equal(await run(),undefined);
  process.env.GOOGLE_STREET_VIEW_METADATA_KEY="synthetic-key";
  process.env.VERCEL_ENV="preview";
  assert.equal(await run(),undefined);
  process.env.VERCEL_ENV="production";
  assert.equal(await run([{...site,imageryDeferred:true},{...site,geometry:null},{...site,stage:"Off-market"},
    {...site,id:EXCLUDED_SITE_ID},{...site,linkedSiteIds:[EXCLUDED_SITE_ID]},{...site,pipelineTrack:"service"},
    {...site,streetAddress:"Confidential"},{...site,coordStatus:"approximate"}]),undefined);
  assert.equal(await run([site],{...review,locationChanged:true}),undefined);
  assert.equal(commands.length,0);
  leased=false;
  assert.equal(await run(),undefined);
  assert.equal(requests.length,0);
  leased=true;
  const positive=await run([site,{...site,id:"PIPE-PHX-9901"}]);
  assert.equal(positive?.newer,true);
  assert.equal(requests.length,1);
  const url=requests[0];
  assert.equal(url.origin+url.pathname,"https://maps.googleapis.com/maps/api/streetview/metadata");
  assert.equal(url.searchParams.get("location"),"33,-112");
  assert.deepEqual([...url.searchParams.keys()].sort(),["key","location","radius","source"]);
  assert.deepEqual(commands.at(-1)?.slice(-3),["NX","EX",604800]);
  assert.ok(!JSON.stringify(commands).includes("synthetic-key"));
  for(const date of ["2026","2026-01","2027-10","undated"]) {
    result={status:"OK",pano_id:"Rotating",date};
    assert.equal((await run())?.newer,false);
  }
  result={status:"ZERO_RESULTS"};
  assert.equal((await run())?.id,null);
  result={status:"REQUEST_DENIED"};
  assert.equal(await run(),undefined);
  assert.equal(commands.at(-1)?.[0],"EXPIRE");
  assert.equal(commands.at(-1)?.[2],21600);
});

test("new coverage queues one viewer link without turning metadata into an inspection or leaking its baseline",()=>{
  const observation={id:site.id,inputVersion:"1",browserParcelVersion:"synthetic",
    browser:{status:review.status,reviewedAt:review.reviewedAt,note:review.note,viewCount:1}};
  const earlier="2026-12-05T00:00:00Z";
  const first=reconcileReview(null,{...observation,panorama:{id:"Old",newer:true}},earlier)!;
  assert.equal(displayReviewTracking(first).browserEvidenceChangedAt,undefined);
  const rotated=reconcileReview(first,{...observation,panorama:{id:"Other",newer:false}},earlier)!;
  assert.equal(displayReviewTracking(rotated).browserEvidenceChangedAt,undefined);
  const repeated=reconcileReview(rotated,{...observation,panorama:{id:"Old",newer:true}},earlier)!;
  assert.equal(displayReviewTracking(repeated).browserEvidenceChangedAt,undefined);
  const fresh=reconcileReview(repeated,{...observation,panorama:{id:"New",newer:true}},now.toISOString())!;
  const privateQueue=displayReviewTracking(fresh,now.getTime(),true);
  assert.equal(privateQueue.browserPanoramaId,"New");
  assert.ok(!JSON.stringify(displayReviewTracking(fresh)).includes("New"));
  const attempt={...privateQueue,review,locationChanged:false};
  const open=browserQueueState(site,attempt,now);
  assert.equal(open.state,"ready");
  assert.equal(open.lastAttemptAt,review.reviewedAt);
  assert.ok(open.location.viewerUrl?.endsWith("pano=New"));
  assert.equal(browserQueueState({...site,imageryDeferred:true},attempt,now).state,"held");
  const cleared=reconcileReview(fresh,{...observation,browser:{...observation.browser,reviewedAt:"2026-12-07T00:00:00Z"}},
    "2026-12-07T00:01:00Z")!;
  assert.equal(displayReviewTracking(cleared,now.getTime(),true).browserPanoramaId,undefined);
  assert.equal(displayReviewTracking(cleared).browserEvidenceChangedAt,undefined);
  const none=reconcileReview(null,{...observation,panorama:{id:null,newer:false}},earlier)!;
  const found=reconcileReview(none,{...observation,panorama:{id:"Found",newer:false}},now.toISOString())!;
  assert.equal(displayReviewTracking(found).browserEvidenceChangedAt,now.toISOString());
});
