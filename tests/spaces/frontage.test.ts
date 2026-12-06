import test from "node:test";
import assert from "node:assert/strict";
import { frontageOrientation, resolveFrontageMetadata, siteFrontageOrientation } from "../../lib/spaces/frontage";
import type {SpaceSite} from "../../lib/spaces/spacePortfolio";

import { streetViewEmbedSrc } from "../../lib/photos";

test("the embedded frontage preserves heading and URL-encoded coordinates", () => {
  const src = streetViewEmbedSrc("https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=33%2C-112&heading=280");
  assert.match(src,/cbll=33,-112&cbp=12,280,/);
});

test("coverage distinguishes filed, lookup, missing and unavailable frontage", async () => {
  const location = frontageOrientation({}, [-112,33]);
  assert.equal(location.status,"lookup");
  assert.equal(frontageOrientation({},[0,0]).url,null);
  assert.equal(frontageOrientation({street_view_url:"https://example.org/maps"}).url,null);
  const failed = await resolveFrontageMetadata(location,[-112,33],async () => ({status:"REQUEST_DENIED"}));
  assert.deepEqual(failed,location);
  const missing = await resolveFrontageMetadata(location,[-112,33],async () => ({status:"ZERO_RESULTS"}));
  assert.equal(missing.status,"unavailable");
  assert.ok(missing.url);
  assert.ok(!("stalls" in missing));
});

test("a direct or linked photo hold blocks the metadata lookup as well as the viewer",async () => {
  const site:SpaceSite={id:"PHX-U9123",kind:"universe",cohort:"active",name:"Fixture yard",city:"PHX",stage:"Active",mapped:true,
    linkedSiteIds:[],geometry:{type:"Point",coordinates:[-112,33]},source:{deal_id:"PHX-U9123",kind:"universe",
      street_view_url:"https://www.google.com/maps/@?api=1&map_action=pano&pano=filed"}};
  assert.equal(siteFrontageOrientation(site).status,"filed");
  for(const held of [{...site,imageryDeferred:true},{...site,source:{...site.source!,photo_status:" deferred "}}]) {
    const orientation=siteFrontageOrientation(held);
    assert.equal(orientation.url,null);
    assert.deepEqual(await resolveFrontageMetadata(orientation,[-112,33],async ()=>assert.fail("Deferred lookup")),orientation);
  }
});

test("refresh an expired panorama at the frontage; preserve capture date precision",async () => {
  const base = frontageOrientation({street_view_url:"https://www.google.com/maps/@?api=1&map_action=pano&pano=old&heading=280&viewpoint=33,-112"});
  const requested: URLSearchParams[] = [];
  const next = await resolveFrontageMetadata(base,[-113,35],async p => {
    requested.push(p);
    return p.has("pano") ? {status:"NOT_FOUND"} : {status:"OK",pano_id:"new",date:"2025",location:{lat:33.0002,lng:-112.0001}};
  });
  assert.deepEqual(requested.map(p=>p.get("pano") || p.get("location")),["old","33,-112"]);
  assert.equal(next.captured,"2025");
  assert.equal(new URL(next.url!).searchParams.get("viewpoint"),"33.0002,-112.0001");
  assert.equal(new URL(next.url!).searchParams.get("pano"),"new");
  assert.equal(new URL(next.url!).searchParams.get("heading"),null);
  const same = await resolveFrontageMetadata(base,null,async () => ({status:"OK",pano_id:"old"}));
  assert.equal(new URL(same.url!).searchParams.get("heading"),"280");
  assert.equal(same.captured,null);
});
