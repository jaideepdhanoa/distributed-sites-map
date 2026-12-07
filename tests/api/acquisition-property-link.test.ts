import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { reviewIdentity, identityCommand } from "../../lib/acquisition/identityReview";
import { resolveResearchProperty } from "../../lib/acquisition/researchIdentity";
import test from "node:test";
import { canAccessPropertyLinks } from "../../lib/acquisition/propertyLinkAccess";
import { currentPlaceForDistributed, currentPlaceForReferral, currentSharedPlace, nativeProperty } from "../../lib/acquisition/propertyWorkspace";
import { buildPropertyLinkCatalog, isDistributedTargetId } from "../../lib/acquisition/propertyLinkCatalog";
import { propertyLinkCommand,readLinkedProperty,readPropertyLinks,reversePropertyLinks,savePropertyLink,verifiedLinkedPins } from "../../lib/acquisition/propertyLink";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";
import type { DealFeature, SiteFeature } from "../../lib/types";
import { memorySql } from "../helpers/sql";

const dealId = "PIPE-PHX-9001";
const universeId = "WB-PHX-9001";
const address = "9001 Example Lane";
const deal = {type:"Feature",geometry:{type:"Point",coordinates:[-111.8,33.3]},
  properties:{kind:"pipeline",deal_id:dealId,universe_id:universeId,name:"Example industrial unit",city:"PHX",address,
    coord_status:"known",apn:"12-345",parcel_match:"parcel number"}} as DealFeature;
const universe = {type:"Feature",geometry:deal.geometry,properties:{site_id:universeId,linked_deal_id:dealId,
  name:"Example parcel",city:"PHX",address,coord_status:"known",apn:"12-345",parcel_match:"parcel number"}} as SiteFeature;
const catalog = buildPropertyLinkCatalog([deal],[universe]);
const base = {sourceSystem:"asana",sourceKey:"referral-a",revision:"a",sourceUrl:"https://example.test/intake",
  observedAt:"2026-01-02T12:00:00Z",market:"Phoenix",siteName:"Referral A",address,recordKind:"lead",facts:{},uses:[]};

test("new and existing referrals have persistent native places; linking or undoing preserves independent commercial histories", async t => {
  const sql = await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  const [a] = (await importAcquisitionRecords(sql,"reader","initial",{records:[base]})).sites;
  await sql.exec(await readFile("db/migrations/047_acquisition_property_links.sql","utf8"));
  const [b] = (await importAcquisitionRecords(sql,"reader","new",{records:[{...base,sourceKey:"referral-b"}]})).sites;
  assert.deepEqual(new Set((await sql.query("SELECT id FROM acq_property_places")).rows.map(r=>r.id)),new Set([a,b]));
  const first = await readPropertyLinks(sql,a,catalog,"");
  assert.equal(first.placeId,a);
  assert.equal(first.linked,null);
  assert.deepEqual(new Set(first.candidates.map(c=>c.siteId)),new Set([dealId,universeId]));
  const target = catalog.targets.get(dealId)!.target;
  const cmd = propertyLinkCommand.parse({siteId:a,siteVersion:1,expectedRevision:0,distributedSiteId:dealId,
    distributedVersion:target.version,action:"link",reason:"Reviewer compared the offered parcel."});
  const saved = await savePropertyLink(sql,"reviewer","review-a",cmd,catalog);
  assert.notEqual(saved.placeId,a);
  assert.equal((await savePropertyLink(sql,"reviewer","review-a",cmd,catalog)).replayed,true);
  await assert.rejects(savePropertyLink(sql,"reviewer","different-key",cmd,catalog),/Refresh/);
  await assert.rejects(savePropertyLink(sql,"reviewer","different-key",{...cmd,distributedSiteId:"PIPE-PHX-9998"},catalog),/not found/);
  await assert.rejects(savePropertyLink(sql,"reviewer","different-key",{...cmd,reason:"Another reason",expectedRevision:1},catalog),/existing confirmed/);
  const other = catalog.targets.get(universeId)!.target;
  const peer = await savePropertyLink(sql,"reviewer","review-b",{...cmd,siteId:b,distributedSiteId:universeId,distributedVersion:other.version},catalog);
  assert.equal(peer.placeId,saved.placeId);
  assert.equal(await nativeProperty(sql,a,true),true);
  assert.equal(await nativeProperty(sql,a,false),false);
  assert.equal(await nativeProperty(sql,peer.placeId,false),false);
  assert.equal((await currentPlaceForReferral(sql,a,catalog))?.id,peer.placeId);
  assert.equal((await currentPlaceForDistributed(sql,dealId,catalog))?.id,peer.placeId);
  assert.deepEqual(new Set((await currentSharedPlace(sql,peer.placeId,catalog))?.referrals.map(r=>r.siteId)),new Set([a,b]));
  assert.equal((await readLinkedProperty(sql,a,catalog))?.universeId,universeId);
  assert.deepEqual([...await verifiedLinkedPins(sql,[a,b],catalog)].map(([key])=>key).sort(),[a,b].sort());
  const reverse = await reversePropertyLinks(sql,universeId,catalog);
  assert.deepEqual(new Set(reverse.acquisitions.map(r=>r.siteId)),new Set([a,b]));
  const undo = {...cmd,expectedRevision:1,action:"unlink" as const,reason:"The offered suite differs."};
  await assert.rejects(savePropertyLink(sql,"reviewer","same-key", {...undo,distributedSiteId:universeId,distributedVersion:other.version},catalog),/not the current link/);
  const restored = await savePropertyLink(sql,"reviewer","undo",undo,catalog);
  assert.equal(restored.placeId,a);
  const after = await readPropertyLinks(sql,a,catalog,"");
  assert.equal(after.linked,null);
  assert.equal(after.placeId,a);
  assert.deepEqual(after.history.map(e=>[e.action,e.actor,e.reason]),[["unlink","reviewer",undo.reason],["link","reviewer",cmd.reason]]);
  assert.equal((await reversePropertyLinks(sql,dealId,catalog)).acquisitions[0].siteId,b);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM acq_decisions")).rows[0].n,0);

  const changedSite = buildPropertyLinkCatalog([deal],[{...universe,properties:{...universe.properties,address:"9007 Different Road"}}]);
  assert.equal(await readLinkedProperty(sql,b,changedSite),null);
  assert.equal((await verifiedLinkedPins(sql,[a,b],changedSite)).size,0);
  assert.equal((await readPropertyLinks(sql,b,changedSite,"")).needsReview,true);
  await importAcquisitionRecords(sql,"reader","updated",{records:[{...base,sourceKey:"referral-b",revision:"b",
    observedAt:"2026-01-03T12:00:00Z",address:"9007 Different Road"}]});
  assert.equal(await readLinkedProperty(sql,b,catalog),null);
  assert.deepEqual((await reversePropertyLinks(sql,universeId,catalog)).acquisitions,[]);
  await assert.rejects(savePropertyLink(sql,"reviewer","stale",{...cmd,siteId:b,expectedRevision:1},catalog),/Refresh/);
  const removed = await savePropertyLink(sql,"reviewer","withdraw-unavailable",{
    action:"unlink",siteId:b,siteVersion:2,expectedRevision:1,reason:"Historical parcel confirmation superseded."},buildPropertyLinkCatalog([],[]));
  assert.equal(removed.placeId,b);
  assert.equal(await currentSharedPlace(sql,peer.placeId,catalog),null);
  await assert.rejects(readPropertyLinks(sql,"00000000-0000-4000-8000-000000000000",catalog,""),/not found/);
});

test("a reviewer links parcel-identified off-market and land records outside the charging inventory", async t => {
  const sql = await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  await sql.exec(await readFile("db/migrations/047_acquisition_property_links.sql","utf8"));
  const [referral] = (await importAcquisitionRecords(sql,"reader","standalone",{records:[base]})).sites;
  const offId = "OFF-PHX-9501", landId = "LAND-PHX-9502";
  const off = {...universe,properties:{...universe.properties,site_id:offId,apn:"90-021",linked_deal_id:""}};
  const land = {...deal,properties:{...deal.properties,kind:"land" as const,deal_id:landId,universe_id:"",apn:"90-022"}};
  const standalones = buildPropertyLinkCatalog([land],[off]);
  const reason = "Source survey and offered parcel agree.";
  for (const [revision,id,parcel] of [[0,offId,"90021"],[2,landId,"90022"]] as const) {
    assert.equal(isDistributedTargetId(id),true);
    const target = (await readPropertyLinks(sql,referral,standalones,parcel)).candidates[0];
    assert.equal(target?.siteId,id);
    assert.equal((await readPropertyLinks(sql,referral,standalones,id)).candidates[0]?.parcelNumber,target.parcelNumber);
    const cmd = propertyLinkCommand.parse({action:"link",siteId:referral,siteVersion:1,expectedRevision:revision,
      distributedSiteId:id,distributedVersion:target.version,reason});
    await savePropertyLink(sql,"reviewer","link-"+id,cmd,standalones);
    assert.equal((await readPropertyLinks(sql,referral,standalones,"")).linked?.siteId,id);
    assert.deepEqual((await reversePropertyLinks(sql,id,standalones)).acquisitions.map(x=>x.siteId),[referral]);
    const changed=buildPropertyLinkCatalog([{...land,properties:{...land.properties,apn:"90-122"}}],
      [{...off,properties:{...off.properties,apn:"90-121"}}]);
    assert.equal((await readPropertyLinks(sql,referral,changed,"")).needsReview,true);
    await savePropertyLink(sql,"reviewer","undo-"+id,propertyLinkCommand.parse({...cmd,action:"unlink",
      expectedRevision:revision+1}),standalones);
  }
  const quarantined = {...off,properties:{...off.properties,quarantine:true,linked_deal_id:landId}};
  assert.equal(buildPropertyLinkCatalog([land],[quarantined]).targets.size,0);
  const mismatched = {...off,properties:{...off.properties,site_id:landId}};
  assert.equal(buildPropertyLinkCatalog([land],[mismatched]).targets.size,0);
  assert.equal(buildPropertyLinkCatalog([],[{...off,properties:{...off.properties,apn:""}}]).targets.size,0);
  assert.equal(isDistributedTargetId("OFF-PHX-INVALID"),false);
});

test("protects linked aliases, excludes uncertain parcel inheritance and omits unverified coordinates", () => {
  const unsourced = {...deal,properties:{...deal.properties,apn:"",coord_status:"approximate"}};
  assert.equal(buildPropertyLinkCatalog([unsourced],[universe]).targets.get(dealId)?.target.universeId,null);
  assert.equal(buildPropertyLinkCatalog([unsourced],[universe]).targets.get(dealId)?.target.latitude,null);
  const quarantined = {...deal,properties:{...deal.properties,deal_id:EXCLUDED_SITE_ID}};
  assert.equal(buildPropertyLinkCatalog([quarantined,deal],[universe]).targets.size,0);
  assert.equal(buildPropertyLinkCatalog([deal],[{...universe,properties:{...universe.properties,quarantine:true}}]).targets.size,0);
});

test("legacy listing and linked-site statuses require an explicit property marker or corroborated current parcel geometry",()=>{
  const fromListing=(listing_url:string)=>buildPropertyLinkCatalog([{...deal,properties:{...deal.properties,listing_url,coord_status:"listing"}}],[universe]).targets.get(dealId)!.target;
  assert.equal(fromListing("https://www.google.com/maps/@33.3,-111.8,18z").latitude,null);
  assert.equal(fromListing("https://www.google.com/maps/dir/?q=33.3,-111.8").latitude,null);
  assert.equal(fromListing("https://www.google.com/maps/place/Test/@34.0,-112.0,17z/data=!3d33.4!4d-111.9").latitude,33.4);
  assert.equal(fromListing("https://www.google.com/maps/place/Test/@34.0,-112.0,17z/data=!3d33.4!4d-111.9?q=33.3,-111.8").latitude,null);
  const copied={...deal,properties:{...deal.properties,coord_status:"linked site"}};
  const target=(d:DealFeature= copied,s:SiteFeature=universe)=>buildPropertyLinkCatalog([d],[s]).targets.get(dealId)!.target;
  assert.equal(target().latitude,33.3);
  assert.equal(target({...copied,properties:{...copied.properties,apn:""}}).latitude,null);
  assert.equal(target(copied,{...universe,properties:{...universe.properties,coord_status:"approximate"}}).latitude,null);
  assert.equal(target(copied,{...universe,geometry:{type:"Point",coordinates:[-111.9,33.4]}}).latitude,null);
});

test("property links require source access to read and a reviewer grant to change", t => {
  const user = {u:"reviewer-fixture",actionRole:"reviewer" as const,role:"user" as const};
  const keys = ["ACQUISITION_REVIEWERS","ACQUISITION_PRIVATE_VIEWERS"];
  const old = keys.map(k=>process.env[k]);
  t.after(()=>{keys.forEach((key,i)=>{if(old[i]===undefined)delete process.env[key];else process.env[key]=old[i]});});
  for (const k of keys) process.env[k]=user.u;
  assert.equal(canAccessPropertyLinks(user,true),true);
  assert.equal(canAccessPropertyLinks({...user,actionRole:"viewer"},true),false);
  delete process.env.ACQUISITION_PRIVATE_VIEWERS;
  assert.equal(canAccessPropertyLinks(user),false);
  assert.equal(canAccessPropertyLinks(user,true),false);
  process.env.ACQUISITION_PRIVATE_VIEWERS=user.u;
  delete process.env.ACQUISITION_REVIEWERS;
  assert.equal(canAccessPropertyLinks(user),true);
  assert.equal(canAccessPropertyLinks(user,true),false);
});

test("a reviewed referral joins a current distributed place, and a conflicting anchor suspends shared research",async t=>{
  const sql=await memorySql(t);
  const migrations=(await readdir("db/migrations")).filter(file=>/^(04\d|05[0-4])_/.test(file)).sort();
  for(const file of migrations) await sql.exec(await readFile("db/migrations/"+file,"utf8"));
  const [a,b]=(await importAcquisitionRecords(sql,"fixture-intake","start",{records:[base,{...base,sourceKey:"fixture-second"}]})).sites;
  await reviewIdentity(sql,"reviewer",identityCommand.parse({siteId:a,otherId:b,siteVersion:1,otherVersion:1,
    expectedRevision:0,action:"set",relation:"same_place",reason:"Compared premises on both offered plans."}));
  const secondId="PIPE-PHX-9002";
  const distinctDeal={...deal,properties:{...deal.properties,deal_id:secondId,universe_id:"",apn:"",address:"2 Separate Example Street"}};
  const candidates=buildPropertyLinkCatalog([deal,distinctDeal],[universe]);
  const link=(id:string,targetId:string,key:string)=>savePropertyLink(sql,"reviewer",key,propertyLinkCommand.parse({
    action:"link",siteId:id,siteVersion:1,expectedRevision:0,distributedSiteId:targetId,
    distributedVersion:candidates.targets.get(targetId)!.target.version,reason:"Compared current parcel documentation.",
  }),candidates);
  const first=await link(a,dealId,"first");
  const research=await resolveResearchProperty(sql,b,candidates);
  assert.equal(research.placeId,first.placeId);
  assert.equal(research.distributedSiteId,dealId);
  assert.deepEqual(research.memberIds.sort(),[a,b].sort());
  const unavailable=await resolveResearchProperty(sql,b,null);
  assert.deepEqual(unavailable.memberIds,[b]);
  assert.equal(unavailable.needsReview,true);
  await link(b,secondId,"separate");
  for (const id of [a,b]) assert.deepEqual(await resolveResearchProperty(sql,id,candidates),{
    placeId:id,memberIds:[id],distributedSiteId:null,needsReview:true,
  });
  await savePropertyLink(sql,"reviewer","undo-second",{action:"unlink",siteId:b,siteVersion:1,expectedRevision:1,
    reason:"Resolved conflicting anchor by withdrawing its association."},candidates);
  assert.equal((await resolveResearchProperty(sql,b,candidates)).placeId,first.placeId);
});
