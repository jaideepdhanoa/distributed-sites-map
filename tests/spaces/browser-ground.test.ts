import assert from "node:assert/strict";
import test from "node:test";
import { browserGroundFile, browserAngleFindings, browserGroundForLocation, browserGroundSummary } from "../../lib/spaces/browserGround";
import { browserGroundReadback, readBrowserGroundReview, readBrowserGroundSummaries } from "../../lib/spaces/browserGroundLoad";
import { installSnapshotForTests, resetSnapshotForTests } from "../../lib/snapshot/read";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

const id="PIPE-PHX-9800";
const view={angle:"entrance",area:"Workshop gate",sourceUrl:"https://www.google.com/maps/@?api=1&map_action=pano&pano=fixture",
  captureDate:"2026-01",viewpoint:"Road beside the entrance",heading:60,visibility:"clear",observation:"Gate visible.",nextCheck:"Measure clearance."};
const record={status:"inspected",reviewedAt:"2026-05-01T10:00:00Z",siteAddress:"10 Example Lane",note:"The turn remains out of view.",views:[view]};
const parse=(row:unknown)=>browserGroundFile.parse({version:1,sites:{[id]:row}}).sites[id];

test("preserves capture precision, source, sightline and unobserved areas",()=>{
  const old=parse({...record,views:[view,{...view,captureDate:null,angle:"turning",visibility:"obscured"}]});
  const [entrance,turn]=browserAngleFindings(old);
  assert.equal(entrance.date,"2026-01");
  assert.equal(entrance.sourceUrl,view.sourceUrl);
  assert.equal(turn.date,"");
  assert.equal(turn.effect,"unseen");
  assert.equal(browserGroundSummary(old)?.viewCount,2);
  for (const date of ["2026","2024-02-29",null]) assert.equal(parse({...record,views:[{...view,captureDate:date}]}).views[0].captureDate,date);
  for (const date of ["2025-02-29","2026-23","2027-01"]) assert.throws(()=>parse({...record,views:[{...view,captureDate:date}]}));
});

test("requires genuine site-scoped inspections and accepts explicit attempts without an image",()=>{
  assert.throws(()=>parse({...record,siteAddress:undefined}));
  assert.throws(()=>parse({...record,status:"viewer-unavailable"}));
  assert.throws(()=>parse({...record,views:[]}));
  assert.throws(()=>parse({...record,views:[{...view,sourceUrl:"https://maps.googleapis.com/maps/api/streetview?viewpoint=0,0"}]}));
  assert.throws(()=>parse({...record,views:[{...view,sourceUrl:"https://www.google.com/maps/api/streetview?viewpoint=0,0"}]}));
  assert.throws(()=>parse({...record,views:[{...view,sourceUrl:"https://www.google.com/maps/search/example"}]}));
  assert.throws(()=>parse({...record,views:[{...view,image:"inline pixels"}]}));
  const blocked=parse({...record,status:"needs-location",views:[],siteAddress:undefined});
  assert.deepEqual(browserAngleFindings(blocked),[]);
  assert.equal(browserGroundSummary(blocked)?.status,"needs-location");
});

test("recognizes Google's place and mobile panorama links without admitting place searches, static images or keys",()=>{
  const place="https://www.google.com/maps/place/Example+Shop/@31.45,-100.5,381a,80y,150h,77t/data=!3m7!1e1!3m5!1sfixture!2e0";
  const mobile="https://maps.google.com/?layer=c&cbll=31.45,-100.5";
  const share="https://maps.app.goo.gl/fixture";
  for (const sourceUrl of [place,mobile,share]) assert.equal(parse({...record,views:[{...view,sourceUrl,cameraPoint:[-100.5,31.45]}]}).views[0].sourceUrl,sourceUrl);
  assert.throws(()=>parse({...record,views:[{...view,sourceUrl:share}]}));
  for (const sourceUrl of [place.replace("!1e1","!1e0"),place.replace("www.google.com","maps.example.org"),place+"?key=fixture",
    "https://www.google.com/maps/search/example?map_action=pano", "https://www.google.com/maps/api/streetview?layer=c&cbll=0,0"]) {
    assert.throws(()=>parse({...record,views:[{...view,sourceUrl}]}));
  }
});

test("a camera in another city cannot attach to the source or live parcel even with the correct site ID",()=>{
  const sourceUrl="https://www.google.com/maps/@33.4,-112.1,3a,75y,110h,90t/data=!3m5!1e1!1sfixture";
  const outside={...record,views:[{...view,sourceUrl}]};
  assert.throws(()=>parse({...outside,sitePoint:[-80.3,25.8]}));
  const filed=parse(outside);
  assert.equal(browserGroundForLocation(filed,{streetAddress:record.siteAddress,geometry:{type:"Point",coordinates:[-80.3,25.8]}}).status,"identity-uncertain");
  assert.equal(browserGroundForLocation(filed,{streetAddress:record.siteAddress,geometry:{type:"Point",coordinates:[-112.1001,33.4]}}).status,"inspected");
});

test("a changed address or parcel point invalidates the earlier views",()=>{
  const observed=parse({...record,sitePoint:[-100,30]});
  const site={streetAddress:record.siteAddress,geometry:{type:"Point",coordinates:[-100,30.00001]}};
  assert.equal(browserGroundForLocation(observed,site),observed);
  const repeatedState=parse({...record,siteAddress:"10 Example Lane, Example, AZ 85000, AZ"});
  assert.equal(browserGroundForLocation(repeatedState,{streetAddress:"10 Example Lane, Example, AZ 85000"}),repeatedState);
  for (const update of [{...site,streetAddress:"99 Example Lane"}, {...site,geometry:{type:"Point",coordinates:[-100.01,30]}}, {}]) {
    const held=browserGroundForLocation(observed,update);
    assert.equal(held.status,"identity-uncertain");
    assert.deepEqual(held.views,[]);
  }
});

test("private snapshot reads preserve inventory scoping and refresh when the published file changes",async()=>{
  const site:SpaceSite={id,kind:"pipeline",city:"PHX",cohort:"active",stage:"Test",name:"Example",
    streetAddress:record.siteAddress,mapped:false,linkedSiteIds:[]};
  const install=(row:unknown)=>installSnapshotForTests({id:"fixture",createdAt:record.reviewedAt,
    files:{"browser-ground-reviews.json":JSON.stringify({version:1,sites:{[id]:row}})}});
  try {
    install(record);
    assert.equal(readBrowserGroundReview(id,{...site,id:"PIPE-PHX-9801"}),null);
    assert.equal(readBrowserGroundReview(id,undefined),null);
    assert.equal(readBrowserGroundReview(id,site)?.views[0].heading,60);
    const summary=await readBrowserGroundSummaries([site]);
    assert.equal(summary.get(id)?.viewCount,1);
    const moved={...site,streetAddress:"99 Example Lane"};
    const [active]=browserGroundReadback([site]), [changed]=browserGroundReadback([moved]);
    assert.notEqual(active.sha256,changed.sha256);
    assert.equal(changed.streetAddress,moved.streetAddress);
    const {compareBrowserGround}=await import("../../scripts/verify-browser-ground.mjs");
    let requests=0;
    const mismatch=async (url:string) => {
      requests++;
      const row=readBrowserGroundReview(id,moved);
      const data=url.endsWith("browser-ground-coverage") ? {rows:[changed]} :
        url.endsWith("portfolio") ? {rows:[{id,browserGroundReview:browserGroundSummary(row)}]} : {browserGroundReview:row};
      return Response.json(data);
    };
    assert.equal(await compareBrowserGround(mismatch,[[id,parse(record)]]),true);
    assert.equal(requests,3);
    assert.equal(await compareBrowserGround(mismatch,[[id,parse({...record,reviewedAt:"2026-05-03T10:00:00Z"})]]),false);
    assert.equal(await compareBrowserGround(mismatch,[[id,parse({...record,note:"Different filed conclusion."})]]),false);
    install({...record,status:"viewer-unavailable",views:[]});
    assert.equal(readBrowserGroundReview(id,site)?.status,"viewer-unavailable");
  } finally { resetSnapshotForTests(); }
});
