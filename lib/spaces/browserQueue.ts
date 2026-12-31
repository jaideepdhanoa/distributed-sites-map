import { createHash } from "node:crypto";
import { summarizeAngleCoverage, type AngleFinding } from "./angleCoverage";
import { browserAngleChecks, browserAngleFindings, latestBrowserFollowUp, parcelFindingsReviewed, type BrowserGroundReview } from "./browserGround";
import { browseLocation, eligibleInspectionSite } from "./inspectionScope";
import { priorityWash } from "./groundQueue";
import { spaceIdentity } from "./spaceIdentity";
import { isProtectedId } from "../protectedSite";
import { isGooglePanoramaSource } from "../photos/googlePanoramaSource";
import { normalizeApn } from "../universeMatch";
import type { SpaceSite } from "./spacePortfolio";
import { authorizedPhoto, groundImages } from "./visualEvidence";

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const day=86_400_000;
type Attempt={review:BrowserGroundReview|null; locationChanged:boolean; staleBrowserAttemptAt?:string|null;
  browserEvidenceChangedAt?:string|null; browserPanoramaId?:string};
export type BrowserWorkState="ready"|"revisit"|"waiting"|"current"|"held";

/** Source identities only. A new heading, generated layout or review note is not new imagery. */
export function browserParcelVersion(site:SpaceSite) {
  const evidence=new Set<string>();
  function panorama(link?:string, date?:string) {
    if(!link || !isGooglePanoramaSource(link)) return;
    const url=new URL(link);
    const id=url.searchParams.get("pano") || url.pathname.match(/!1s([\w-]+)(?:!|$)/)?.[1];
    if(id) evidence.add(JSON.stringify(["panorama",id,date || ""]));
  }
  panorama(site.source?.street_view_url);
  for(const photo of site.source?.photos ?? []) {
    if(photo.role==="street_frontage" && photo.visibility!=="drive_only") panorama(photo.view_url,photo.as_of);
    if(photo.role!=="lot_aerial") continue;
    const file=authorizedPhoto(photo);
    if(file) evidence.add(JSON.stringify(["aerial",file.name,photo.as_of || ""]));
  }
  return digest([normalizeApn(site.apn),site.source?.parcel_match?.trim().toLowerCase() || "",[...evidence].sort()]);
}

export function browserQueueState(site:SpaceSite,attempt:Attempt,now=new Date()) {
  let location=browseLocation(site);
  const photoInputs=groundImages(site.source?.photos,"all").map(({name,photo})=>
    [name,photo.as_of,photo.role,photo.analysis_permission,photo.analysis_permission_ref].join("|")).sort();
  // A saved attempt on this exact input version closes that attempt, even when an important angle is obscured.
  const legacyFingerprint=digest(["browser-v1",site.id,site.kind,site.businessType,site.physicalSiteId,site.linkedSiteIds,
    location.reason,location.address,location.point,photoInputs]);
  // The sweep seeds a parcel baseline for v1 receipts. Never reopen the portfolio just for a schema change.
  const inputFingerprint=digest(["browser-v2",legacyFingerprint,browserParcelVersion(site)]);
  const matches=(key?:string)=>key===inputFingerprint || key===legacyFingerprint;
  const review=attempt.review;
  const followUp=latestBrowserFollowUp(review);
  const lastAttemptAt=followUp?.checkedAt ?? review?.reviewedAt ?? null;
  const changedAt=Date.parse(attempt.browserEvidenceChangedAt ?? "");
  const newEvidence=!!review && changedAt>Date.parse(review.reviewedAt) && changedAt<=now.getTime();
  const checks=review?.status==="inspected" ? browserAngleChecks(site,review,now) : [];
  const untried=checks.filter(c=>c.state==="untried").map(c=>c.angle);
  const attemptKey=digest([inputFingerprint,lastAttemptAt,newEvidence ? changedAt : null,checks.map(c=>[c.angle,c.state,c.attempt?.checkedAt])]);
  function result(state:BrowserWorkState,reason:string,nextAttemptAt:string|null=null) {
    // A failed repeat visit can postpone a due retry, but never shorten the normal
    // evidence interval or delay an inspection with different inputs.
    const sameInputs=followUp && !(newEvidence && changedAt>Date.parse(followUp.checkedAt)) &&
      (followUp.queueFingerprint ? matches(followUp.queueFingerprint) : state!=="ready" || newEvidence);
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
  if(site.inspectionPaused) return result("held","Reconfirm seller availability before another inspection.");
  if(location.reason) return result("held",location.reason);
  if(!review) return result("ready","First browser inspection.");
  if(Date.parse(lastAttemptAt!)>now.getTime()) return result("held","The recorded attempt is future-dated. Verify its date.");
  if((attempt.locationChanged || review.status==="needs-location") && !matches(review.queueFingerprint)) return result("ready","The site now has a location to check.");
  const changedLegacyInputs=!review.queueFingerprint && !!attempt.staleBrowserAttemptAt &&
    Date.parse(attempt.staleBrowserAttemptAt)===Date.parse(lastAttemptAt!);
  if(changedLegacyInputs || review.queueFingerprint && !matches(review.queueFingerprint)) return result("ready","Location or filed review inputs changed.");
  if(newEvidence) {
    if(!attempt.locationChanged && eligibleInspectionSite(site) && location.point && attempt.browserPanoramaId &&
        /^[\w-]{1,160}$/.test(attempt.browserPanoramaId)) {
      location={...location,viewerUrl:"https://www.google.com/maps/@?api=1&map_action=pano&pano="+attempt.browserPanoramaId};
      return result("ready","A new nearby panorama is available. Confirm the parcel in the viewer.");
    }
    return result("ready","New parcel or matched imagery evidence is available.");
  }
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
const laneCount=2;
export function browserQueueOptions(params:URLSearchParams):Options|null {
  const limit=Number(params.get("limit") ?? "40");
  const scope=params.get("scope") ?? "due";
  if(!Number.isSafeInteger(limit) || limit<1 || limit>100 || (scope!=="due" && scope!=="all")) return null;
  const cursor=params.get("cursor");
  if(!cursor) return {limit,scope,after:"",fingerprint:null};
  if(cursor.length>768 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) return null;
  try{
    const [version, priorScope, fingerprint, after, asOf, lanes, turn]=JSON.parse(Buffer.from(cursor,"base64url").toString("utf8"));
    if(version!==(scope==="all" ? 3 : 4) || typeof asOf!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(asOf) || !Number.isFinite(Date.parse(asOf)) || scope!==priorScope || typeof fingerprint!=="string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      typeof after!=="string") return null;
    const valid=(key:string)=>key==="" || /^[0-3]:(?:[01]:[0-9]{14}:)?[A-Z0-9-]+$/.test(key);
    if(!valid(after) || !Array.isArray(lanes) || lanes.length!==(scope==="all" ? 4 : laneCount) || !lanes.every(k=>typeof k==="string" && valid(k)) ||
        !Number.isSafeInteger(turn) || turn<0 || turn>=(scope==="all" ? 6 : laneCount)) return null;
    return {limit,scope,after,fingerprint,asOf,lanes,turn};
  }catch{return null;}
}

/** Apply the same eligibility and privacy rules before loading attempt history and before paging. */
export function browserQueueSites(sites:SpaceSite[],scope:Options["scope"]) {
  return sites.filter(site=>(scope==="all" || eligibleInspectionSite(site)) && spaceIdentity(site.id) && !site.linkedSiteIds.some(isProtectedId) &&
    !(site.source && (("land_only" in site.source && site.source.land_only===true) || ("quarantine" in site.source && site.source.quarantine===true))));
}

export function browserQueuePage(sites:SpaceSite[],attemptFor:(s:SpaceSite)=>Attempt,options:Options,now=new Date()) {
  const counts={ready:0,revisit:0,waiting:0,current:0,held:0};
  const group=()=>({...counts,first:0});
  const countsByKind={pipeline:group(),universe:group()};
  const countsByMarket={PHX:group(),LAS:group(),MIA:group(),SNA:group()};
  const asOf=options.asOf || now.toISOString();
  const candidates=browserQueueSites(sites,options.scope).map(site=>{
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
  const positions=options.lanes?.slice() ?? Array<string>(options.scope==="all" ? 4 : laneCount).fill("");
  let turn=options.turn ?? 0, after=options.after, more=false;
  let page:typeof candidates;
  if(options.scope==="all") {
    const rest=candidates.filter(c=>c.order>after);
    page=rest.slice(0,options.limit);
    more=rest.length>page.length;
    if(page.length) after=page[page.length-1].order;
  }else{
    // Alternate new or changed acquisition sites with due follow-ups.
    // Seek independently in each lane so completing an earlier item never shifts or duplicates the next page.
    const groups: Array<typeof candidates>=[[],[]];
    for(const c of candidates) {
      if(!["ready","revisit"].includes(c.work.state) || c.work.lastAttemptAt && Date.parse(c.work.lastAttemptAt)>Date.parse(asOf)) continue;
      const lane=c.work.state==="ready" ? 0 : 1;
      if(c.order>positions[lane]) groups[lane].push(c);
    }
    const seen=[0,0];
    page=[];
    let emptyTurns=0;
    while(page.length<options.limit && emptyTurns<laneCount) {
      const lane=turn;
      turn=(turn+1)%laneCount;
      const row=groups[lane][seen[lane]];
      if(!row){emptyTurns++;continue;}
      emptyTurns=0;seen[lane]++;positions[lane]=row.order;page.push(row);
    }
    more=groups.some((g,i)=>seen[i]<g.length);
  }
  const nextCursor=more ? Buffer.from(JSON.stringify([options.scope==="all" ? 3 : 4,options.scope,inventoryFingerprint,after,asOf,positions,turn])).toString("base64url") : null;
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
  // The queue requires browser evidence even when an automatic photo covers the same angle.
  const browser=browserAngleChecks(site,attempt.review,now);
  const retry=browser.filter(c=>c.state==="searched").sort((a,b)=>
    Date.parse(a.attempt!.checkedAt)-Date.parse(b.attempt!.checkedAt))[0];
  // A changed parcel can invalidate the match even if all old views are recent.
  const nextBrowserView=browser.find(c=>c.state==="untried")?.angle ?? retry?.angle ?? (work.state==="ready" ? "frontage" : null);
  const combinedNextView=coverage.nextView?.angle ?? null;
  return {...base,address:location.address,point:location.point,viewerUrl:location.viewerUrl,
    previousOutcome:latestBrowserFollowUp(attempt.review)?.status ?? attempt.review?.status ?? null,automaticCoverageAvailable:available,
    ...(attempt.review?.status==="inspected" ? {parcelFindingsReviewed:parcelFindingsReviewed(attempt.review)} : {}),
    requiredViews:coverage.views.map(({angle,status,newestCapture,newestClearCapture})=>({angle,status,newestCapture,newestClearCapture})),
    nextView:combinedNextView,combinedNextView,nextBrowserView};
}
