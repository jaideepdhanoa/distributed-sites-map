import assert from "node:assert/strict";
import test from "node:test";
import { resolveSiteAsk, siteAskHref } from "../../lib/ask/siteIntent";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";

const deal={deal_id:"PIPE-PHX-9001",kind:"pipeline",name:"Synthetic deal"};
const site={site_id:"WB-PHX-9001",name:"Synthetic parcel"};
test("the research handoff contains only a native site ID, its market and the explicit Ask target",()=>{
  assert.equal(siteAskHref(deal.deal_id),"/?site=PIPE-PHX-9001&city=PHX&askSite=PIPE-PHX-9001");
  assert.equal(siteAskHref(site.site_id),"/?site=WB-PHX-9001&city=PHX&askSite=WB-PHX-9001");
  assert.equal(siteAskHref("00000000-0000-4000-8000-000000000000"),null);
  assert.equal(siteAskHref(EXCLUDED_SITE_ID),null);
});
test("the composer waits for the exact authorized deal or site and rejects unrelated or withheld records",()=>{
  assert.deepEqual(resolveSiteAsk(deal.deal_id,deal.deal_id,deal,null),{id:deal.deal_id,name:deal.name});
  assert.deepEqual(resolveSiteAsk(site.site_id,site.site_id,null,site),{id:site.site_id,name:site.name});
  assert.equal(resolveSiteAsk(deal.deal_id,deal.deal_id,null,null),null);
  assert.equal(resolveSiteAsk(deal.deal_id,site.site_id,deal,site),null);
  assert.equal(resolveSiteAsk(deal.deal_id,deal.deal_id,{...deal,kind:"land"},null),null);
  assert.equal(resolveSiteAsk(site.site_id,site.site_id,null,{...site,quarantine:true}),null);
  assert.equal(resolveSiteAsk(site.site_id,site.site_id,null,{...site,duplicate_of:"WB-PHX-9002"}),null);
  assert.equal(resolveSiteAsk(site.site_id,site.site_id,null,{...site,land_only:true}),null);
  assert.equal(resolveSiteAsk(site.site_id,site.site_id,null,{...site,linked_deal_ids:[EXCLUDED_SITE_ID]}),null);
});
