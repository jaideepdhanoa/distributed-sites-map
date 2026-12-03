import test from "node:test";
import assert from "node:assert/strict";
import { groundFindings,groundScreenSource,filedAttribution } from "../../lib/spaces/automatedGround";
import { groundModelConfig } from "../../lib/spaces/groundScreenModel";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

const date="2020-06-10", url="/api/data/photos/0123456789abcdef0123.jpg";
const photo={source:"site_visit",role:"access_spare",view_url:url,as_of:date,visibility:"map",
  analysis_permission:"team_owned" as const,analysis_permission_ref:"sample team capture"};
const site:SpaceSite={id:"PIPE-LAS-9999",city:"LAS",name:"Example",kind:"pipeline",stage:"desk",cohort:"active",
  mapped:false,linkedSiteIds:[],source:{deal_id:"PIPE-LAS-9999",kind:"pipeline",photos:[photo]}};

test("an authorized dated ground photo needs neither an aerial nor parcel number to become a lead",()=>{
  assert.equal(groundScreenSource(site)?.files.length,1);
  const sample=(props:object)=>groundScreenSource({...site,source:{...site.source!,photos:[{...photo,...props}]}});
  assert.equal(sample({as_of:""}),null);
  assert.equal(sample({as_of:"2020-02-30"}),null);
  assert.equal(sample({source:"google_street_view"}),null);
  assert.equal(sample({analysis_permission_ref:""}),null);
  assert.equal(groundScreenSource({...site,source:{...site.source!,photo_status:"Deferred"}}),null);
});
test("public imagery requires a located market point while filed photos qualify without one",()=>{
  const unfiled={...site,source:undefined};
  assert.equal(groundScreenSource({...unfiled,geometry:{type:"Point",coordinates:[0,0]}}),null);
  assert.deepEqual(groundScreenSource({...unfiled,geometry:{type:"Point",coordinates:[-112,33]}})?.point,{lat:33,lng:-112});
});
test("source and capture attribution come from the selected photo; unseen remains a valid result",()=>{
  const meta={sourceUrl:url,date,attribution:"Example field team"};
  const entry={image:1,area:"Front driveway",effect:"unseen",alignment:"uncertain",visibility:"occluded",observation:"A wall screens the rear.",nextCheck:"Check the rear access drawing."};
  const f=groundFindings({findings:[entry]},[meta]);
  assert.equal(f[0].effect,"unseen");
  assert.equal(f[0].sourceUrl,url);
  assert.equal(groundFindings({findings:[{...entry,effect:"candidate"}]},[meta])[0].effect,"unseen");
  assert.equal(groundFindings({findings:[{...entry,effect:"candidate",alignment:"matched",visibility:"clear"}]},[meta],"2022")[0].effect,"unseen");
  assert.throws(()=>groundFindings({findings:[{...entry,image:2}]},[meta]));
  assert.throws(()=>groundFindings({findings:[entry]},[meta,meta]));
  assert.throws(()=>groundFindings({findings:[{...entry,stalls:5}]},[meta]));
  assert.equal(filedAttribution({name:"test",photo:{...photo,attribution:"Mapillary"}}),null);
});
test("a preview never switches on paid image review, even with an OpenAI credential",()=>{
  const saved=process.env.VERCEL_ENV;
  try {process.env.VERCEL_ENV="preview";assert.equal(groundModelConfig(),null);}
  finally{if(saved===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=saved;}
});

test("attributed Mapillary assets tolerate the historical other label and require agreeing ID, date and credited contributor",()=>{
  const open={...photo, role:"street_level",source:"other",analysis_permission:undefined,analysis_permission_ref:undefined,
    caption:"Mapillary 123456; captured "+date+" by sample-user. https://www.mapillary.com/app/?pKey=123456",
    attribution:"© sample-user / Mapillary (CC BY-SA)"};
  const source=(changes:object={})=>groundScreenSource({...site,source:{...site.source!,photos:[{...open,...changes}]}});
  assert.equal(source()?.files[0].meta.sourceUrl,"https://www.mapillary.com/app/?pKey=123456");
  assert.equal(source({as_of:"2020-01-01"}),null);
  assert.equal(source({attribution:"© another / Mapillary (CC BY-SA)"}),null);
  assert.equal(source({caption:open.caption.replace("pKey=123456","pKey=123457")}),null);
});
