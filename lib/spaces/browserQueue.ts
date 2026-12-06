import { createHash } from "node:crypto";
import { summarizeAngleCoverage, type AngleFinding } from "./angleCoverage";
import { browserAngleFindings, type BrowserGroundReview } from "./browserGround";
import { credibleStreetPoint, groundLocationBlocker } from "./groundLocation";
import { frontageOrientation } from "./frontage";
import { priorityWash } from "./groundQueue";
import { spaceIdentity } from "./spaceIdentity";
import { isProtectedId } from "../protectedSite";
import type { SpaceSite } from "./spacePortfolio";
import { groundImages } from "./visualEvidence";

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const day=86_400_000;
type Attempt={review:BrowserGroundReview|null; locationChanged:boolean};
export type BrowserWorkState="ready"|"revisit"|"waiting"|"current"|"held";

function browseLocation(site:SpaceSite) {
  const reason=groundLocationBlocker(site);
  if(/\b(?:confidential|withheld|undisclosed)\b/i.test([site.streetAddress,site.coordStatus].join(" ")) ||
    /(?:confidential|undisclosed|withheld) (?:location|site)|(?:address|location) (?:after|subject to|pending) (?:an? )?NDA/i.test(site.name)) return {reason:"The street address is withheld."};
  if(site.source?.photo_status==="Deferred") return {reason:"Site imagery review is deferred."};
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
  const lastAttemptAt=review?.reviewedAt ?? null;
  const attemptKey=digest([inputFingerprint,lastAttemptAt]);
  function result(state:BrowserWorkState,reason:string,nextAttemptAt:string|null=null) {
    return {state,reason,inputFingerprint,attemptKey,lastAttemptAt,nextAttemptAt,location};
  }
  if(location.reason) return result("held",location.reason);
  if(!review) return result("ready","First browser inspection.");
  if((attempt.locationChanged || review.status==="needs-location") && review.queueFingerprint!==inputFingerprint) return result("ready","The site now has a location to check.");
  if(review.queueFingerprint && review.queueFingerprint!==inputFingerprint) return result("ready","Location or filed review inputs changed.");
  const elapsed=now.getTime()-Date.parse(review.reviewedAt);
  if(elapsed<0) return result("held","The recorded attempt is future-dated. Verify its date.");
  const coverage=summarizeAngleCoverage(site,browserAngleFindings(review),now);
  if(review.status==="inspected" && !coverage.nextView) return result("current","All required browser views have recent, clear imagery.");
  const interval=review.status==="viewer-unavailable" ? 1 : review.status==="inspected" ? 90 : 14;
  const nextAttemptAt=new Date(Date.parse(review.reviewedAt)+interval*day).toISOString();
  const reason=review.status==="inspected" ? "A prior inspection left a missing, obscured or dated view." :
    review.status==="no-panorama" ? "The prior lookup found no panorama." :
    review.status==="identity-uncertain" ? "The prior view could not be matched to the site." :
    review.status==="needs-location" ? "The prior attempt could not confirm this location." : "The viewer was unavailable on the prior attempt.";
  return result(elapsed>=interval*day ? "revisit" : "waiting",reason,nextAttemptAt);
}

function priority(site:SpaceSite) {
  if(site.kind==="pipeline" && site.cohort==="active") return priorityWash(site) ? 0 : 1;
  return site.kind==="universe" && site.cohort!=="dropped" ? 2 : 3;
}

type Options={scope:"due"|"all";limit:number;after:string;fingerprint:string|null};
export function browserQueueOptions(params:URLSearchParams):Options|null {
  const limit=Number(params.get("limit") ?? "40");
  const scope=params.get("scope") ?? "due";
  if(!Number.isSafeInteger(limit) || limit<1 || limit>100 || (scope!=="due" && scope!=="all")) return null;
  const cursor=params.get("cursor");
  if(!cursor) return {limit,scope,after:"",fingerprint:null};
  if(cursor.length>400 || !/^[a-zA-Z0-9_-]+$/.test(cursor)) return null;
  try{
    const [version, priorScope, fingerprint, after]=JSON.parse(Buffer.from(cursor,"base64url").toString("utf8"));
    if(version!==1 || scope!==priorScope || typeof fingerprint!=="string" || !/^[a-f0-9]{64}$/.test(fingerprint) ||
      typeof after!=="string" || !/^[0-3]:[A-Z0-9-]+$/.test(after)) return null;
    return {limit,scope,after,fingerprint};
  }catch{return null;}
}

export function browserQueuePage(sites:SpaceSite[],attemptFor:(s:SpaceSite)=>Attempt,options:Options,now=new Date()) {
  const counts={ready:0,revisit:0,waiting:0,current:0,held:0};
  const candidates=sites.filter(site=>spaceIdentity(site.id) && !site.linkedSiteIds.some(isProtectedId) &&
    !(site.source && (("land_only" in site.source && site.source.land_only===true) || ("quarantine" in site.source && site.source.quarantine===true)))).map(site=>{
    const attempt=attemptFor(site);
    const work=browserQueueState(site,attempt,now);
    counts[work.state]++;
    return {site,attempt,work,order:priority(site)+":"+site.id};
  }).sort((a,b)=>a.order<b.order ? -1 : a.order>b.order ? 1 : 0);
  const inventoryFingerprint=digest(candidates.map(c=>[c.order,c.work.inputFingerprint]));
  const after=candidates.filter(c=>c.order>options.after && (options.scope==="all" || ["ready","revisit"].includes(c.work.state)));
  const page=after.slice(0,options.limit);
  const nextCursor=after.length>page.length ? Buffer.from(JSON.stringify([1,options.scope,inventoryFingerprint,page[page.length-1].order])).toString("base64url") : null;
  return {page,counts,totalRecords:candidates.length,inventoryFingerprint,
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
    previousOutcome:attempt.review?.status ?? null,automaticCoverageAvailable:available,
    requiredViews:coverage.views.map(({angle,status,newestCapture,newestClearCapture})=>({angle,status,newestCapture,newestClearCapture})),
    nextView:coverage.nextView?.angle ?? null};
}
