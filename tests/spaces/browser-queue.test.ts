import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";
import { browserQueueOptions,browserQueuePage,browserQueueSites,browserWorkRow,browserQueueState } from "../../lib/spaces/browserQueue";
import { browserAngleChecks, type BrowserGroundReview } from "../../lib/spaces/browserGround";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

const now=new Date("2026-12-06T18:00:00Z");
const site=(id:string,more:Partial<SpaceSite>={}):SpaceSite=>({id,city:"PHX",name:"Synthetic shop",kind:"pipeline",pipelineTrack:"charging",stage:"Desk",cohort:"active",
  mapped:false,streetAddress:"123 Sample Drive, Phoenix, AZ",linkedSiteIds:[],...more});
const noAttempt=()=>({review:null,locationChanged:false});
const pageOpts=(values:Record<string,string>)=>browserQueueOptions(new URLSearchParams(values))!;
const partial:BrowserGroundReview={status:"inspected",siteAddress:"123 Sample Drive, Phoenix, AZ",reviewedAt:"2026-12-05T10:00:00Z",
  note:"Frontage photographed. More access evidence needed.",views:[{angle:"frontage",area:"Front",captureDate:"2025-12",visibility:"clear",
    sourceUrl:"https://www.google.com/maps/@?api=1&map_action=pano&pano=SyntheticExample",viewpoint:"Front",heading:20,
    observation:"Front sign confirmed.",nextCheck:"Inspect the gate."}]};

test("every canonical site has one result across bounded pages and a held target leaks no location",()=>{
  const samples=[site("WB-PHX-9900",{kind:"universe"}),site("PIPE-PHX-9900"),site("PIPE-PHX-9901",{streetAddress:"Confidential address",geometry:{type:"Point",coordinates:[1,2]}}),
    site(EXCLUDED_SITE_ID),site("PIPE-PHX-9902",{linkedSiteIds:[EXCLUDED_SITE_ID]}),
    site("WB-PHX-9902",{kind:"universe",source:{deal_id:"WB-PHX-9902",kind:"universe",land_only:true} as SpaceSite["source"]})];
  assert.deepEqual(browserQueueSites(samples,"due"),[samples[1]]);
  assert.deepEqual(browserQueueSites(samples,"all"),samples.slice(0,3));
  const first=browserQueuePage(samples,noAttempt,pageOpts({scope:"all",limit:"1"}),now);
  assert.equal(first.totalRecords,3); assert.equal(first.page[0].site.id,"PIPE-PHX-9900");
  assert.ok(first.nextCursor);
  assert.equal(browserQueueOptions(new URLSearchParams({scope:"due",cursor:first.nextCursor})),null);
  const rest=browserQueuePage(samples,noAttempt,pageOpts({scope:"all",cursor:first.nextCursor}),now);
  assert.equal(rest.inventoryFingerprint,first.inventoryFingerprint);assert.equal(rest.nextCursor,null);
  const held=browserWorkRow(rest.page[0],[],true,now);assert.equal(held.state,"held");
  for(const key of ["address","point","viewerUrl","requiredViews","nextBrowserView","combinedNextView","nextView"]) assert.ok(!(key in held));
  assert.equal(rest.page[1].site.kind,"universe");
  const different=browserQueuePage([...samples,site("WB-PHX-9907",{kind:"universe"})],noAttempt,pageOpts({scope:"all",cursor:first.nextCursor}),now);
  assert.equal(different.inventoryChanged,true);
  assert.equal(browserQueueOptions(new URLSearchParams({limit:"101"})),null);
});

test("a completed partial attempt waits; material input change, a newly known location, and a timed revisit are distinct",()=>{
  const s=site("PIPE-PHX-9900");
  const first=browserQueueState(s,noAttempt(),now);
  assert.equal(first.state,"ready");assert.ok(first.location.viewerUrl?.includes("maps/search"));
  const attempted={review:{...partial,queueFingerprint:first.inputFingerprint},locationChanged:false};
  const incomplete=browserQueueState(s,attempted,now);
  assert.equal(incomplete.state,"revisit");assert.ok(incomplete.untriedAngles.includes("side-rear"));
  const checks=browserAngleChecks(s,partial,now).filter(c=>c.state==="untried").map(c=>({angle:c.angle,checkedAt:partial.reviewedAt,
    outcome:"no-line-of-sight" as const,searchedFrom:"Public approach beside the site",nextCheck:"Request a site visit."}));
  const completed={...attempted,review:{...attempted.review,angleAttempts:checks}};
  const after=browserQueueState(s,completed,now);
  assert.equal(after.state,"waiting");assert.ok(after.nextAttemptAt);
  assert.notEqual(after.attemptKey,first.attemptKey);
  assert.equal(browserQueueState(s,completed,new Date(after.nextAttemptAt!)).state,"revisit");
  assert.equal(browserQueueState({...s,streetAddress:"425 Other Drive"},attempted,now).state,"ready");
  assert.equal(browserQueueState(s,{review:partial,locationChanged:true},now).state,"ready");
  assert.equal(browserQueueState(s,{review:{...partial,status:"needs-location",views:[]},locationChanged:false},now).state,"ready");
  assert.equal(browserQueueState(s,{review:{...attempted.review,status:"needs-location",views:[]},locationChanged:false},now).state,"waiting");
  assert.equal(browserQueuePage([s],()=>completed,pageOpts({scope:"due"}),now).page.length,0);
});

test("due pages alternate active acquisition intake and follow-up and never spend a turn on historical or held sites",()=>{
  const first=site("PIPE-PHX-9900"), second=site("PIPE-PHX-9901"), univ=site("WB-PHX-9900",{kind:"universe"});
  const catalog=[first,second,site("PIPE-PHX-9902"),univ,
    site("PIPE-PHX-9903",{pipelineTrack:"service"}),site("PIPE-PHX-9904",{pipelineTrack:"filed"}),
    site("PIPE-PHX-9905",{cohort:"off-market"}),site("PIPE-PHX-9906",{cohort:"dropped"}),
    site("PIPE-PHX-9907",{imageryDeferred:true}),site("PIPE-PHX-9908",{streetAddress:"Withheld address"}),
    site("PIPE-PHX-9909",{pipelineTrack:undefined}),site("PIPE-PHX-9910",{linkedSiteIds:[EXCLUDED_SITE_ID]}),
    site("PIPE-SNA-9911",{city:"SNA"}),site("PIPE-PHX-9912",{stage:"  "}),site("PIPE-PHX-9913",{stage:"Withdrawn"})];
  const attempt=(s:SpaceSite)=>s.id===second.id ? {review:partial,locationChanged:false} : noAttempt();
  const ids:string[]=[];let cursor:string|null=null;
  do{
    const page=browserQueuePage(catalog,attempt,pageOpts({scope:"due",limit:"1",...(cursor?{cursor}:{})}),now);
    assert.equal(page.totalRecords,3);
    assert.equal(page.countsByKind.universe.first,0);
    ids.push(...page.page.map(r=>r.site.id));cursor=page.nextCursor;
  }while(cursor);
  assert.deepEqual(ids,[first.id,second.id,"PIPE-PHX-9902"]);
  assert.equal(browserQueueState(first,{review:partial,locationChanged:false,staleBrowserAttemptAt:partial.reviewedAt},now).state,"ready");
});

test("a failed repeat visit leaves evidence open, gives new sites a turn and resumes at the due date",()=>{
  const s=site("PIPE-PHX-9900"), next=site("PIPE-PHX-9901");
  const checkedAt="2026-12-06T12:00:00Z", due="2026-12-07T12:00:00.000Z";
  const fingerprint=browserQueueState(s,noAttempt(),now).inputFingerprint;
  const failed={checkedAt,status:"viewer-unavailable" as const,note:"The public viewpoint failed to render.",queueFingerprint:fingerprint};
  const attempt={review:{...partial,queueFingerprint:fingerprint,followUpAttempts:[failed]},locationChanged:false};
  const state=browserQueueState(s,attempt,now);
  assert.deepEqual([state.state,state.lastAttemptAt,state.nextAttemptAt],["waiting",checkedAt,due]);
  assert.ok(state.untriedAngles.includes("side-rear"));
  const catalog=[s,next], read=(row:SpaceSite)=>row.id===s.id ? attempt : noAttempt();
  assert.deepEqual(browserQueuePage(catalog,read,pageOpts({scope:"due"}),now).page.map(c=>c.site.id),[next.id]);
  const retry=browserQueuePage(catalog,read,pageOpts({scope:"due"}),new Date(due));
  assert.deepEqual(retry.page.map(c=>c.site.id),[next.id,s.id]);
  const work=browserWorkRow(retry.page[1],[],true,new Date(due));
  assert.equal("previousOutcome" in work && work.previousOutcome,failed.status);
  assert.equal(browserQueueState({...s,streetAddress:"100 Different Street"},attempt,now).state,"ready");
  const changed=browserQueueState(s,{review:{...attempt.review,queueFingerprint:"1".repeat(64)},locationChanged:false},now);
  assert.equal(changed.state,"waiting");
  const complete=browserAngleChecks(s,partial,now).filter(c=>c.state==="untried").map(c=>({angle:c.angle,checkedAt:partial.reviewedAt,
    outcome:"no-line-of-sight" as const,searchedFrom:"West curb and second intersection",nextCheck:"Inspect from inside."}));
  const completed=browserQueueState(s,{...attempt,review:{...attempt.review,angleAttempts:complete}},now);
  assert.equal(completed.nextAttemptAt,"2027-03-05T10:00:00.000Z");
});

test("browser work distinguishes an untried exit from complete combined photo coverage",()=>{
  const sample=site("PIPE-PHX-9900");
  const angles=browserAngleChecks(sample,partial,now);
  const complete=angles.map(({angle})=>({...partial.views[0],angle}));
  const review={...partial,views:complete.filter(v=>v.angle!=="exit")};
  const row=(input:BrowserGroundReview,automatic=true)=>{
    const page=browserQueuePage([sample],()=>({review:input,locationChanged:false}),pageOpts({scope:"all"}),now);
    const result=browserWorkRow(page.page[0],automatic ? [{view:"exit",sourceUrl:"https://example.test/exit",
      date:"2026-01",visibility:"clear",alignment:"matched"}] : [],automatic,now);
    assert.ok("nextBrowserView" in result);
    return result;
  };
  const exit=row(review);
  assert.deepEqual([exit.state,exit.nextBrowserView,exit.combinedNextView,exit.nextView],["revisit","exit",null,null]);
  assert.ok(exit.requiredViews.every(v=>v.status==="recent"));
  const browserOnly=row(review,false);
  assert.deepEqual([browserOnly.nextBrowserView,browserOnly.combinedNextView,browserOnly.nextView],["exit","exit","exit"]);
  const current=row({...partial,views:complete});
  assert.deepEqual([current.state,current.nextBrowserView],["current",null]);
});

test("browser view prioritizes untried angles, then the first retry due",()=>{
  const sample=site("PIPE-PHX-9900");
  const angleAttempts=browserAngleChecks(sample,partial,now).filter(c=>c.state==="untried").map(({angle})=>({
    angle, checkedAt:angle==="exit" ? "2026-12-01T00:00:00Z" : partial.reviewedAt, outcome:"obscured" as const,
    searchedFrom:"Public road", nextCheck:"Check from the opposite curb."}));
  function work(attempts:typeof angleAttempts) {
    const attempt={review:{...partial,angleAttempts:attempts},locationChanged:false};
    const page=browserQueuePage([sample],()=>attempt,pageOpts({scope:"all"}),now);
    const row=browserWorkRow(page.page[0],[],true,now);
    assert.ok("nextBrowserView" in row);
    return row;
  }
  const incomplete=work(angleAttempts.filter(a=>a.angle!=="parking"));
  assert.deepEqual([incomplete.state,incomplete.nextBrowserView],["revisit","parking"]);
  const waiting=work(angleAttempts);
  assert.deepEqual([waiting.state,waiting.nextBrowserView,waiting.nextAttemptAt],["waiting","exit","2027-03-01T00:00:00.000Z"]);
});

test("new parcel, approved aerial and filed panorama identities reopen an otherwise current browser review",()=>{
  const id="PIPE-PHX-9900";
  const photo={role:"lot_aerial",visibility:"map",source:"site_visit",analysis_permission:"team_owned" as const,
    analysis_permission_ref:"Site visit",as_of:"2026-01-01",view_url:"/api/data/photos/"+"a".repeat(20)+".jpg"};
  const url=partial.views[0].sourceUrl;
  const source={deal_id:id,kind:"pipeline",parcel_match:"parcel number",street_view_url:url,photos:[photo]};
  const sample=site(id,{source,apn:"123-45-678"});
  const {inputFingerprint}=browserQueueState(sample,noAttempt(),now);
  const views=browserAngleChecks(sample,partial,now).map(({angle})=>({...partial.views[0],angle}));
  const review={...partial,views,queueFingerprint:inputFingerprint};
  const state=(row:Partial<SpaceSite>)=>browserQueueState({...sample,...row},{review,locationChanged:false},now);
  assert.equal(state({}).state,"current");
  const due=browserQueuePage([{...sample,apn:"12345679"}],()=>({review,locationChanged:false}),pageOpts({scope:"due"}),now);
  const work=browserWorkRow(due.page[0],[],true,now);
  assert.ok("nextBrowserView" in work && work.nextBrowserView==="frontage");
  assert.equal(state({apn:"12345678",source:{...source,street_view_url:url+"&heading=200",photos:[
    {...photo,caption:"Edited description"},{...photo,visibility:"drive_only",as_of:"2026-10-02"}],bays_that_fit:11}}).state,"current");
  for(const update of [{apn:"12345679"},{source:{...source,parcel_match:"address"}},
      {source:{...source,street_view_url:url+"Next"}},{source:{...source,photos:[{...photo,as_of:"2026-02-01"}]}},
      {source:{...source,photos:[{...photo,view_url:"/api/data/photos/"+"b".repeat(20)+".jpg"}]}}]) {
    const fresh=state(update);
    assert.equal(fresh.state,"ready");
    const rechecked={...review,queueFingerprint:fresh.inputFingerprint};
    assert.equal(browserQueueState({...sample,...update},{review:rechecked,locationChanged:false},now).state,"current");
  }
});

test("a schema update alone preserves v1 retries, new evidence wakes a waiting site once, and holds remain out",()=>{
  const sample=site("PIPE-PHX-9900",{apn:"12-3456"});
  const legacy=createHash("sha256").update(JSON.stringify(["browser-v1",sample.id,"pipeline",null,null,[],null,sample.streetAddress,null,[]])).digest("hex");
  const review={...partial,queueFingerprint:legacy,status:"no-panorama" as const,views:[]};
  const prior={review,locationChanged:false};
  const waiting=browserQueueState(sample,prior,now);
  assert.equal(waiting.state,"waiting");
  assert.equal(waiting.nextAttemptAt,"2026-12-19T10:00:00.000Z");
  assert.equal(browserQueueState({...sample,streetAddress:"500 Changed Ave"},prior,now).state,"ready");
  const changed={...prior,browserEvidenceChangedAt:"2026-12-06T10:00:00Z"};
  assert.equal(browserQueueState(sample,changed,now).state,"ready");
  const failed={...changed,review:{...partial,queueFingerprint:legacy,followUpAttempts:[
    {status:"viewer-unavailable" as const,checkedAt:"2026-12-06T11:00:00Z",note:"Viewer failed.",queueFingerprint:waiting.inputFingerprint}]}};
  const cooldown=browserQueueState(sample,failed,now);
  assert.equal(cooldown.nextAttemptAt,"2026-12-07T11:00:00.000Z");
  assert.equal(browserQueueState(sample,failed,new Date(cooldown.nextAttemptAt!)).state,"ready");
  assert.equal(browserQueueState(sample,{...failed,browserEvidenceChangedAt:"2026-12-06T12:00:00Z"},now).state,"ready");
  assert.equal(browserQueueState(sample,{...changed,review:{...review,reviewedAt:"2026-12-06T17:00:00Z"}},now).state,"waiting");
  const removed={deal_id:"PIPE-PHX-9903",kind:"pipeline",listing_removed:true};
  const inventory=[sample,site("PIPE-PHX-9901",{stage:"On hold"}),site("PIPE-PHX-9902",{stage:"Paused"}),
    site(removed.deal_id,{source:removed}),site("PIPE-PHX-9904",{imageryDeferred:true}),site("PIPE-PHX-9905",{coordStatus:"unverified"})];
  assert.deepEqual(browserQueuePage(inventory,()=>changed,pageOpts({scope:"due"}),now).page.map(c=>c.site.id),[sample.id]);
});
