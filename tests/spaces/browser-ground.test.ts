import assert from "node:assert/strict";
import test from "node:test";
import { browserAngleChecks, browserGroundFile, browserAngleFindings, browserGroundForLocation, browserGroundSummary } from "../../lib/spaces/browserGround";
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

test("a shortened postal label needs the same numbered street, unit and independent location",()=>{
  const sourceUrl="https://www.google.com/maps/@33.40005,-112.10003,3a,75y,90h,90t/data=!3m5!1e1!1sfixture";
  const receipt=(address:string)=>parse({...record,siteAddress:address,views:[{...view,sourceUrl}]});
  const full=receipt("725 West 8th Street, Suite 4, Example City, AZ 85000-1234, AZ");
  const geometry={type:"Point",coordinates:[-112.1,33.4]};
  const short={streetAddress:"Example Repair, 725 W 8 St Ste 4",geometry};
  assert.equal(browserGroundForLocation(full,short),full);
  const closeAddress={streetAddress:"725 W 8 Street #4, Example City, AZ 85000"};
  assert.equal(browserGroundForLocation(full,closeAddress),full);
  for (const streetAddress of ["726 W 8 St Ste 4","725 E 8 St Ste 4","725 W 8 Ave Ste 4",
    "725 W 8 St Ste 5","725 W 8 St","725 W 8 St Ste 4, Different City, AZ",
    "725 W 8 St Ste 4, Example City, NV","725 W 8 St Ste 4, Example City, AZ 85001",
    "725 W 8 St Ste 4, Example City, AZ 85000-5678"]) {
    assert.equal(browserGroundForLocation(full,{streetAddress,geometry}).status,"identity-uncertain",streetAddress);
  }
  assert.equal(browserGroundForLocation(full,{streetAddress:short.streetAddress}).status,"identity-uncertain");
  assert.equal(browserGroundForLocation(full,{...short,coordStatus:"approximate"}).status,"identity-uncertain");
  assert.equal(browserGroundForLocation(full,{...short,geometry:{type:"Point",coordinates:[-112.106,33.4]}}).status,"identity-uncertain");
  const repeated=receipt("725 W 8 St, Example City, AZ, AZ");
  assert.equal(browserGroundForLocation(repeated,{streetAddress:"725 W 8 St, Example City, AZ"}),repeated);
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
        url.endsWith("view=portfolio&verifyReviewCoverage=1") ? {rows:[{id,browserGroundReview:browserGroundSummary(row)}]} : {browserGroundReview:row};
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

test("private projection withholds protected and unregistered rows and preserves changed-site requeue",async()=>{
  const {projectBrowserGround,withheldBrowserSites}=await import("../../scripts/project-browser-ground.mjs");
  const {readBrowserQueueAttempt}=await import("../../lib/spaces/browserGroundLoad");
  const protectedId="PIPE-PHX-0006", reverse="PHX-U960",linked="PHX-U961",land="PHX-U962",unknown="PHX-U963";
  const closed="PIPE-PHX-9805", moved="PHX-U964";
  const held=withheldBrowserSites([{properties:{deal_id:protectedId,universe_id:reverse}}],
    [{properties:{site_id:linked,linked_deal_ids:[protectedId]}},{properties:{site_id:land,land_only:true}}],{[closed]:{land:true}});
  const incoming={version:1,sites:Object.fromEntries([id,protectedId,reverse,linked,land,closed,unknown,moved].map(key=>[key,record]))};
  const normal={id,kind:"pipeline",city:"PHX",cohort:"active",stage:"Example",name:"Example",streetAddress:record.siteAddress,mapped:false,linkedSiteIds:[]} as SpaceSite;
  const changed={...normal,id:moved,streetAddress:"99 Example Lane"};
  const {file,counts}=projectBrowserGround(incoming,[normal,changed,{...normal,id:reverse}],held);
  assert.deepEqual(counts,{input:8,published:2,withheld:5,unknown:1,locationChanged:1});
  assert.deepEqual(Object.keys(file.sites),[id,moved]);
  assert.deepEqual(file.sites[moved].views,[]);
  assert.equal(incoming.sites[moved].views.length,1);
  assert.throws(()=>projectBrowserGround({...incoming,sites:{[id]:{...record,views:[{...view,sourceUrl:"wrong"}]}}},[normal],held));
  assert.throws(()=>projectBrowserGround({...incoming,version:2},[normal],held));
  try {
    installSnapshotForTests({id:"scoped",createdAt:record.reviewedAt,files:{"browser-ground-reviews.json":JSON.stringify(file)}});
    assert.equal(readBrowserQueueAttempt(changed).locationChanged,true);
  } finally {resetSnapshotForTests();}
});

test("per-angle search receipts preserve missing evidence, alternate viewpoints and dates",()=>{
  const now=new Date("2026-05-02T10:00:00Z");
  const old={...view,captureDate:"2018-07"};
  const attempt={angle:"entrance",checkedAt:"2026-05-01T09:00:00Z",outcome:"no-newer-imagery",
    searchedFrom:"The west entrance and the public intersection to the south.",nextCheck:"Request a dated photo from inside the gate."};
  const source=parse({...record,views:[old],angleAttempts:[attempt]});
  const checks=browserAngleChecks({},source,now);
  assert.deepEqual(checks.find(c=>c.angle==="entrance")?.attempt,attempt);
  assert.equal(checks.find(c=>c.angle==="entrance")?.state,"searched");
  assert.equal(checks.find(c=>c.angle==="side-rear")?.state,"untried");
  assert.equal(browserAngleFindings(source).length,1);
  assert.equal(browserAngleChecks({},parse({...record,views:[old]}),now).find(c=>c.angle==="entrance")?.state,"untried");
  assert.equal(browserAngleChecks({},parse(record),now).find(c=>c.angle==="entrance")?.state,"current");
  for(const bad of [{...attempt,checkedAt:"2027-05-01T00:00:00Z"},{...attempt,searchedFrom:""},{...attempt,outcome:"approved"}])
    assert.throws(()=>parse({...record,angleAttempts:[bad]}));
  assert.throws(()=>parse({...record,status:"needs-location",views:[],angleAttempts:[attempt]}));
  assert.equal(browserGroundForLocation(source,{streetAddress:"99 New Lane"}).angleAttempts,undefined);
});

test("a later failed visit retains earlier inspection provenance, freshness and untried angles",()=>{
  const failed={checkedAt:"2026-05-12T10:00:00Z",status:"viewer-unavailable",note:"Opening the rear camera failed."};
  const earlier={...failed,checkedAt:"2026-05-11T10:00:00Z",status:"no-panorama"};
  const source=parse({...record,followUpAttempts:[failed,earlier]});
  assert.equal(source.reviewedAt,record.reviewedAt);
  assert.deepEqual(source.views,parse(record).views);
  assert.deepEqual(browserAngleChecks({},source),browserAngleChecks({},parse(record)));
  assert.deepEqual(browserGroundSummary(source)?.latestFollowUp,{checkedAt:failed.checkedAt,status:failed.status});
  assert.equal(browserGroundSummary(parse({...record,reviewedAt:"2026-05-13T00:00:00Z",followUpAttempts:[failed]}))?.latestFollowUp,undefined);
  assert.equal(browserGroundForLocation(source,{streetAddress:"90 Other Drive"}).followUpAttempts,undefined);
  for (const invalid of [{...failed,status:"inspected"},{...failed,checkedAt:"yesterday"},{...failed,note:""}])
    assert.throws(()=>parse({...record,followUpAttempts:[invalid]}));
});
