import { createHash } from "node:crypto";
import { summarizeAngleCoverage, type AngleFinding } from "./angleCoverage";
import { browserAngleChecks, browserAngleFindings, latestBrowserFollowUp, parcelFindingsReviewed, type BrowserGroundReview } from "./browserGround";
import { credibleStreetPoint, groundLocationBlocker, photoReviewDeferred } from "./groundLocation";
import { frontageOrientation } from "./frontage";
import { priorityWash } from "./groundQueue";
import { spaceIdentity } from "./spaceIdentity";
import { isProtectedId } from "../protectedSite";
import type { SpaceSite } from "./spacePortfolio";
import { groundImages } from "./visualEvidence";

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const day=86_400_000;
type Attempt={review:BrowserGroundReview|null; locationChanged:boolean; staleBrowserAttemptAt?:string|null};
export type BrowserWorkState="ready"|"revisit"|"waiting"|"current"|"held";

function browseLocation(site:SpaceSite) {
  const reason=groundLocationBlocker(site);
  if(/\b(?:confidential|withheld|undisclosed)\b/i.test([site.streetAddress,site.coordStatus].join(" ")) ||
    /(?:confidential|undisclosed|withheld) (?:location|site)|(?:address|location) (?:after|subject to|pending) (?:an? )?NDA/i.test(site.name)) return {reason:"The street address is withheld."};
  if(photoReviewDeferred(site)) return {reason:"Site imagery review is deferred."};
  if(reason==="The street address is withheld." || reason==="The site location needs confirmation.") return {reason};
  const point=credibleStreetPoint(site);
  const street=site.streetAddress?.trim();
  // A public street-number address can be searched before the parcel pin arrives. Omit city-only and range placeholders.
  const address=street && /^\d+[A-Za-z]?(?:[ -]+\d+)?\s+[^,]+/.test(street) &&
    !/\b(?:undisclosed|withheld|unknown|approximate|confidential|unconfirmed|NDA|placeholder|PO Box)\b/i.test(street) ? street : null;
  if(!address && !point) return {reason:reason || "A verified street address or parcel point is needed."};
  const pano=point ? frontageOrientation(site.source,[point.lng,point.lat]).url : null;
  const viewerUrl=pano || (address ? "https://www.google.com/maps/search/?"+new URLSearchParams({api:"1",query:address}) : null);
  return {address,point,viewerUrl,reason:null};
}

export function browserQueueState(site:SpaceSite,attempt:Attempt,now=new Date()) {
  const location=browseLocation(site);
  const photoInputs=groundImages(site.source?.photos,"all").map(({name,photo})=>
    [name,photo.as_of,photo.role,photo.analysis_permission,photo.analysis_permission_ref].join("|")).sort();
  // A saved attempt on this exact input version closes that attempt, even when an important angle is obscured.
  const inputFingerprint=digest(["browser-v1",site.id,site.kind,site.businessType,site.physicalSiteId,site.linkedSiteIds,
    location.reason,location.address,location.point,photoInputs]);
  const review=attempt.review;
  const followUp=latestBrowserFollowUp(review);
  const lastAttemptAt=followUp?.checkedAt ?? review?.reviewedAt ?? null;
  const checks=review?.status==="inspected" ? browserAngleChecks(site,review,now) : [];
  const untried=checks.filter(c=>c.state==="untried").map(c=>c.angle);
  const attemptKey=digest([inputFingerprint,lastAttemptAt,checks.map(c=>[c.angle,c.state,c.attempt?.checkedAt])]);
  function result(state:BrowserWorkState,reason:string,nextAttemptAt:string|null=null) {
    // A failed repeat visit can postpone a due retry, but never shorten the normal
    // evidence interval or delay an inspection with different inputs.
    const sameInputs=followUp?.queueFingerprint ? followUp.queueFingerprint===inputFingerprint : state!=="ready";
    if (followUp && sameInputs && ["ready","waiting","revisit"].includes(state)) {
      const retry=Date.parse(followUp.checkedAt)+(followUp.status==="viewer-unavailable" ? 1 : 14)*day;
      if (retry>now.getTime() && (!nextAttemptAt || retry>Date.parse(nextAttemptAt))) {
        state="waiting";
        nextAttemptAt=new Date(retry).toISOString();
        reason=followUp.status==="viewer-unavailable" ? "The viewer was unavailable on the follow-up visit." :
          "The follow-up visit found no panorama.";
      }
    }
    return {state,reason,inputFingerprint,attemptKey,lastAttemptAt,nextAttemptAt,untriedAngles:untried,location};
  }
  if(location.reason) return result("held",location.reason);
  if(!review) return result("ready","First browser inspection.");
  if((attempt.locationChanged || review.status==="needs-location") && review.queueFingerprint!==inputFingerprint) return result("ready","The site now has a location to check.");
  const changedLegacyInputs=!review.queueFingerprint && !!attempt.staleBrowserAttemptAt &&
    Date.parse(attempt.staleBrowserAttemptAt)===Date.parse(lastAttemptAt!);
  if(changedLegacyInputs || review.queueFingerprint && review.queueFingerprint!==inputFingerprint) return result("ready","Location or filed review inputs changed.");
  const elapsed=now.getTime()-Date.parse(lastAttemptAt!);
  if(elapsed<0) return result("held","The recorded attempt is future-dated. Verify its date.");
  if(review.status==="inspected" && checks.every(c=>c.state==="current")) return result("current","All required browser views have recent, clear imagery.");
  if(untried.length) return result("revisit","Complete the browser search for the remaining angles.");
  const interval=review.status==="viewer-unavailable" ? 1 : review.status==="inspected" ? 90 : 14;
  const searches=checks.flatMap(c=>c.state==="searched" && c.attempt ? [Date.parse(c.attempt.checkedAt)] : []);
  const lastSearch=searches.length ? Math.min(...searches) : Date.parse(review.reviewedAt);
  const nextAttemptAt=new Date(lastSearch+interval*day).toISOString();
  const reason=review.status==="inspected" ? "A prior inspection left a missing, obscured or dated view." :
    review.status==="no-panorama" ? "The prior lookup found no panorama." :
    review.status==="identity-uncertain" ? "The prior view could not be matched to the site." :
    review.status==="needs-location" ? "The prior attempt could not confirm this location." : "The viewer was unavailable on the prior attempt.";
  return result(now.getTime()>=Date.parse(nextAttemptAt) ? "revisit" : "waiting",reason,nextAttemptAt);
}

function priority(site:SpaceSite) {
  if(site.kind==="pipeline" && site.cohort==="active") return priorityWash(site) ? 0 : 1;
  return site.kind==="universe" && site.cohort!=="dropped" ? 2 : 3;
}

type Options={scope:"due"|"all";limit:number;after:string;fingerprint:string|null;asOf?:string;lanes?:string[];turn?:number};
const turns=[0,1,0,2,1,3];
export function browserQueueOptions(params:URLSearchParams):Options|null {
  const limit=Number(params.get("limit") ?? "40");
  const scope=params.get("scope") ?? "due";
  if(!Number.isSafeInteger(limit) || limit<1 || limit>100 || (scope!=="due" && scope!=="all")) return null;
  const cursor=params.get("cursor");
  if(!cursor) return {limit,scope,after:"",fingerprint:null};
  if(cursor.length>768 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) return null;
  try{
    const [version, priorScope, fingerprint, after, asOf, lanes, turn]=JSON.parse(Buffer.from(cursor,"base64url").toString("utf8"));
    if(version!==3 || typeof asOf!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(asOf) || !Number.isFinite(Date.parse(asOf)) || scope!==priorScope || typeof fingerprint!=="string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      typeof after!=="string") return null;
    const valid=(key:string)=>key==="" || /^[0-3]:(?:[01]:[0-9]{14}:)?[A-Z0-9-]+$/.test(key);
    if(!valid(after) || !Array.isArray(lanes) || lanes.length!==4 || !lanes.every(k=>typeof k==="string" && valid(k)) ||
        !Number.isSafeInteger(turn) || turn<0 || turn>=turns.length) return null;
    return {limit,scope,after,fingerprint,asOf,lanes,turn};
  }catch{return null;}
}

export function browserQueuePage(sites:SpaceSite[],attemptFor:(s:SpaceSite)=>Attempt,options:Options,now=new Date()) {
  const counts={ready:0,revisit:0,waiting:0,current:0,held:0};
  const group=()=>({...counts,first:0});
  const countsByKind={pipeline:group(),universe:group()};
  const countsByMarket={PHX:group(),LAS:group(),MIA:group(),SNA:group()};
  const asOf=options.asOf || now.toISOString();
  const candidates=sites.filter(site=>spaceIdentity(site.id) && !site.linkedSiteIds.some(isProtectedId) &&
    !(site.source && (("land_only" in site.source && site.source.land_only===true) || ("quarantine" in site.source && site.source.quarantine===true)))).map(site=>{
    const attempt=attemptFor(site);
    const work=browserQueueState(site,attempt,now);
    counts[work.state]++;
    const market=spaceIdentity(site.id)!.market as keyof typeof countsByMarket;
    for(const bucket of [countsByKind[site.kind],countsByMarket[market]]) {
      bucket[work.state]++;
      if(work.state==="ready" && !work.lastAttemptAt) bucket.first++;
    }
    const rank=priority(site);
    const time=work.lastAttemptAt ? new Date(work.lastAttemptAt).toISOString().replace(/\D/g,"").slice(0,14) : "00000000000000";
    const progression=options.scope==="due" ? (work.lastAttemptAt ? "1:" : "0:")+time+":" : "";
    return {site,attempt,work,order:rank+":"+progression+site.id};
  }).sort((a,b)=>a.order<b.order ? -1 : a.order>b.order ? 1 : 0);
  const inventoryFingerprint=digest(candidates.map(c=>[c.site.id,c.work.inputFingerprint]).sort((a,b)=>a[0].localeCompare(b[0])));
  const positions=options.lanes?.slice() ?? ["","","",""];
  let turn=options.turn ?? 0, after=options.after, more=false;
  let page:typeof candidates;
  if(options.scope==="all") {
    const rest=candidates.filter(c=>c.order>after);
    page=rest.slice(0,options.limit);
    more=rest.length>page.length;
    if(page.length) after=page[page.length-1].order;
  }else{
    // An untried acquisition, an incomplete inspection, a prospect, and an older record each get turns.
    // Seek independently in each lane so completing an earlier item never shifts or duplicates the next page.
    const groups: Array<typeof candidates>=[[],[],[],[]];
    for(const c of candidates) {
      if(!["ready","revisit"].includes(c.work.state) || c.work.lastAttemptAt && Date.parse(c.work.lastAttemptAt)>Date.parse(asOf)) continue;
      const active=c.site.kind==="pipeline" && c.site.cohort==="active";
      const lane=active ? (c.work.state==="ready" ? 0 : 1) : c.site.kind==="universe" && c.site.cohort!=="dropped" ? 2 : 3;
      if(c.order>positions[lane]) groups[lane].push(c);
    }
    const seen=[0,0,0,0];
    page=[];
    let emptyTurns=0;
    while(page.length<options.limit && emptyTurns<turns.length) {
      const lane=turns[turn];
      turn=(turn+1)%turns.length;
      const row=groups[lane][seen[lane]];
      if(!row){emptyTurns++;continue;}
      emptyTurns=0;seen[lane]++;positions[lane]=row.order;page.push(row);
    }
    more=groups.some((g,i)=>seen[i]<g.length);
  }
  const nextCursor=more ? Buffer.from(JSON.stringify([3,options.scope,inventoryFingerprint,after,asOf,positions,turn])).toString("base64url") : null;
  return {page,counts,countsByKind,countsByMarket,totalRecords:candidates.length,inventoryFingerprint,
    inventoryChanged:!!options.fingerprint && inventoryFingerprint!==options.fingerprint,nextCursor};
}

export function browserWorkRow(candidate:ReturnType<typeof browserQueuePage>["page"][number],
  automatic:readonly AngleFinding[],available:boolean,now=new Date()) {
  const {site,work,attempt}=candidate;
  const {location,...status}=work;
  const base={id:site.id,kind:site.kind,market:site.city,cohort:site.cohort,priority:priority(site),...status};
  if(work.state==="held") return {...base};
  const coverage=summarizeAngleCoverage(site,[...automatic,...browserAngleFindings(attempt.review)],now);
  return {...base,address:location.address,point:location.point,viewerUrl:location.viewerUrl,
    previousOutcome:latestBrowserFollowUp(attempt.review)?.status ?? attempt.review?.status ?? null,automaticCoverageAvailable:available,
    ...(attempt.review?.status==="inspected" ? {parcelFindingsReviewed:parcelFindingsReviewed(attempt.review)} : {}),
    requiredViews:coverage.views.map(({angle,status,newestCapture,newestClearCapture})=>({angle,status,newestCapture,newestClearCapture})),
    nextView:coverage.nextView?.angle ?? null};
}
