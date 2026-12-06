import { createHash } from "node:crypto";
import { z } from "zod";
import { photoAngles, summarizeAngleCoverage, type AngleFinding } from "./angleCoverage";
import { browserAddressMatches } from "./browserAddress";
import { distanceAndBearing } from "./publicGroundFrame";
import { spaceIdentity } from "./spaceIdentity";
import type { SpaceSite } from "./spacePortfolio";

const label = (limit:number) => z.string().trim().min(1).max(limit);
const sitePoint = z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)])
  .refine(([lng,lat]) => lng !== 0 || lat !== 0);

function captureDate(value:string) {
  const match=/^(\d{4})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01]))?)?$/.exec(value);
  if (!match) return false;
  const day=match[1]+"-"+(match[2] || "01")+"-"+(match[3] || "01");
  return new Date(day+"T00:00:00Z").toISOString().slice(0,10)===day;
}

function browserLink(value:string) {
  try {
    const url=new URL(value);
    if (url.protocol!=="https:" || url.username || url.password || url.port) return false;
    if (Array.from(url.searchParams.keys()).some(k=>/^(?:key|access_token|api_key|token|signature)$/i.test(k))) return false;
    if (url.hostname==="maps.app.goo.gl") return /^\/[a-zA-Z0-9_-]+$/.test(url.pathname);
    if (!["google.com","www.google.com","maps.google.com"].includes(url.hostname)) return false;
    const path=url.pathname, params=url.searchParams;
    const coordinate=/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/;
    if (/^\/maps\/(?:place\/[^/]+\/)?@-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,/.test(path)) {
      if (/\/data=/.test(path) && /!1e1(?:!|$)/.test(path) && /!1s[^!/?]+/.test(path)) return true;
      return path.startsWith("/maps/@") && /,3a(?:,|\/|$)/i.test(path);
    }
    if (!["/maps","/maps/","/maps/@"].includes(path) && !(url.hostname==="maps.google.com" && path==="/")) return false;
    if (params.get("layer")==="c") return coordinate.test(params.get("cbll") ?? "");
    return params.get("map_action")==="pano" && (/^[\w-]+$/.test(params.get("pano") ?? "") || coordinate.test(params.get("viewpoint") ?? ""));
  } catch { return false; }
}

type Point=[number,number];
function pointDistance(a:Point,b:Point) {
  return distanceAndBearing({lng:a[0],lat:a[1]},{lng:b[0],lat:b[1]}).distance;
}

function cameraPosition(sourceUrl:string):Point|null {
  let url:URL;
  try { url=new URL(sourceUrl); } catch { return null; }
  const pair=url.pathname.match(/@(-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?)/)?.[1]
    || url.searchParams.get("viewpoint") || url.searchParams.get("cbll");
  if (!pair) return null;
  const [lat,lng]=pair.split(",").map(Number);
  const checked=sitePoint.safeParse([lng,lat]);
  return checked.success ? checked.data : null;
}

function nearbyCamera(view:{sourceUrl:string;cameraPoint?:Point},site:Point) {
  const observed=cameraPosition(view.sourceUrl);
  return (!observed || pointDistance(observed,site)<=2000) && (!view.cameraPoint || pointDistance(view.cameraPoint,site)<=2000);
}

const viewSchema=z.object({
  angle:z.enum(photoAngles), area:label(160), sourceUrl:label(2200).refine(browserLink),
  captureDate:z.string().refine(captureDate).nullable(), viewpoint:label(240),cameraPoint:sitePoint.optional(),
  heading:z.number().min(0).lt(360).nullable(), visibility:z.enum(["clear","obscured","uncertain"]),
  observation:label(1200),nextCheck:label(500),
}).strict().refine(v=>!v.sourceUrl.startsWith("https://maps.app.goo.gl/") || !!v.cameraPoint,
  "Record the camera location from the resolved panorama when using a short share link.");

/** An observation keeps its reference when another camera or angle is added to the receipt. */
export function browserViewKey(view:Pick<z.infer<typeof viewSchema>,"sourceUrl"|"captureDate"|"angle"|"area"|"observation">) {
  return createHash("sha256").update(JSON.stringify([
    view.sourceUrl, view.captureDate, view.angle, view.area, view.observation,
  ])).digest("hex");
}

/** Reordering the file preserves the assessment. New or revised sightlines reopen it. */
export function browserDecisionViewSetKey(views:readonly z.infer<typeof viewSchema>[]) {
  const inputs=views.map(view=>JSON.stringify([browserViewKey(view),view.visibility,view.viewpoint,
    view.heading,view.cameraPoint ?? null,view.nextCheck])).sort();
  return createHash("sha256").update(JSON.stringify(inputs)).digest("hex");
}

const decisionFinding=z.object({
  viewKey:z.string().regex(/^[a-f0-9]{64}$/), effect:z.enum(["candidate","constraint"]),
  area:label(160), observation:label(1200), nextCheck:label(500),
  binding:z.object({
    footprint:z.string().regex(/^geo-[a-f0-9]{16}$/),
    layoutRevision:z.string().regex(/^[a-f0-9]{12}$/), landmark:label(1200),
  }).strict().optional(),
}).strict();

// Record where an alternate approach was actually searched independently of captured images.
const angleAttempt=z.object({
  angle:z.enum(photoAngles).exclude(["other"]),checkedAt:z.string().datetime({offset:true}),
  outcome:z.enum(["no-line-of-sight","no-newer-imagery","no-public-panorama","obscured"]),
  searchedFrom:label(300),nextCheck:label(500),
}).strict();

// A later viewer failure records the visit without advancing the successful inspection date.
const followUpAttempt=z.object({
  checkedAt:z.string().datetime({offset:true}),
  status:z.enum(["viewer-unavailable","no-panorama"]),
  note:label(700),queueFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();

const recordSchema=z.object({
  status:z.enum(["inspected","no-panorama","needs-location","viewer-unavailable","identity-uncertain"]),
  reviewedAt:z.string().datetime({offset:true}),note:label(700),locationChanged:z.literal(true).optional(),queueFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  siteAddress:label(400).optional(),sitePoint:sitePoint.optional(),views:z.array(viewSchema).max(500),
  angleAttempts:z.array(angleAttempt).max(500).optional(),
  followUpAttempts:z.array(followUpAttempt).max(500).optional(),
  decisionFindings:z.array(decisionFinding).max(1000).optional(),
  decisionViewSetKey:z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict().refine(r=>(r.status==="inspected") === (r.views.length>0),"Only inspected records include observed views.")
  .refine(r=>{
    if (!r.decisionFindings) return r.decisionViewSetKey===undefined;
    if (r.status!=="inspected") return false;
    const views=new Map(r.views.map(v=>[browserViewKey(v),v]));
    return r.decisionFindings.every(f=>{
      const view=views.get(f.viewKey);
      return view && (!f.binding || view.visibility==="clear" && !!view.captureDate);
    });
  },"A parcel finding must reference an observation from the inspected property. A footprint needs a clear, dated view.")
  .refine(r=>!r.angleAttempts?.length || (["inspected","no-panorama"].includes(r.status) &&
    r.angleAttempts.every(a=>Date.parse(a.checkedAt)<=Date.parse(r.reviewedAt))),
    "An attempted angle needs a matched site and a search time at or before the last inspection.")
  .refine(r=>!r.locationChanged || r.status==="identity-uncertain","A moved location must be held for another inspection.")
  .refine(r=>!["inspected","no-panorama"].includes(r.status) || !!r.siteAddress || !!r.sitePoint,
    "Identify the reviewed site with its address or location.")
  .refine(r=>r.views.every(v=>!v.captureDate || v.captureDate<=new Date(r.reviewedAt).toISOString().slice(0,10)),
    "Capture dates must precede or match the review.")
  .refine(r=>!r.sitePoint || r.views.every(view=>nearbyCamera(view,r.sitePoint!)),
    "The panorama camera is too far from the recorded site.");

export const browserGroundFile=z.object({
  version:z.literal(1),sites:z.record(z.string().refine(id=>!!spaceIdentity(id)),recordSchema),
}).strict();
export type BrowserGroundReview=z.infer<typeof recordSchema>;
export type BrowserGroundSummary=NonNullable<ReturnType<typeof browserGroundSummary>>;

export function latestBrowserFollowUp(review:BrowserGroundReview|null) {
  if (!review?.followUpAttempts?.length) return null;
  const latest=review.followUpAttempts.reduce((a,b)=>Date.parse(a.checkedAt)>=Date.parse(b.checkedAt) ? a : b);
  return Date.parse(latest.checkedAt)>Date.parse(review.reviewedAt) ? latest : null;
}

export function parcelFindingsReviewed(review:BrowserGroundReview) {
  return review.status==="inspected" && review.decisionFindings!==undefined && !!review.decisionViewSetKey &&
    review.decisionViewSetKey===browserDecisionViewSetKey(review.views);
}

export function browserGroundSummary(review:BrowserGroundReview|null) {
  if (!review) return null;
  const attempt=latestBrowserFollowUp(review);
  return {status:review.status,reviewedAt:review.reviewedAt,note:review.note,viewCount:review.views.length,
    ...(attempt ? {latestFollowUp:{checkedAt:attempt.checkedAt,status:attempt.status}} : {}),
    ...(review.decisionFindings ? {decisionFindingCount:review.decisionFindings.length,parcelFindingsReviewed:parcelFindingsReviewed(review)} : {})};
}

/** A changed property identity invalidates old visual matches even if a deal kept its ID. */
export function browserGroundForLocation(record:BrowserGroundReview,site:Pick<SpaceSite,"streetAddress"|"geometry"|"coordStatus">):BrowserGroundReview {
  if (!["inspected","no-panorama"].includes(record.status)) return record;
  const addressAvailable=Boolean(record.siteAddress && site.streetAddress);
  const xy=site.geometry?.type==="Point" ? sitePoint.safeParse(site.geometry.coordinates) : null;
  const point=xy?.success ? xy.data : null;
  const pointAvailable=Boolean(record.sitePoint && point);
  const pointChanged=record.sitePoint && point && pointDistance(record.sitePoint,point)>50;
  const approximate=/^(?:unknown|unlocated|failed|missing|unverified|city(?: only)?|approximate)$/i.test(site.coordStatus?.trim() || "");
  const nearby=!!point && !approximate && ((!!record.sitePoint && !pointChanged) ||
    record.views.some(view=>{
      const camera=cameraPosition(view.sourceUrl) || view.cameraPoint;
      return !!camera && pointDistance(point,camera)<=100;
    }));
  const addressChanged=addressAvailable && !browserAddressMatches(record.siteAddress!,site.streetAddress!,nearby);
  const currentPoint=point || record.sitePoint;
  const matchesCamera=record.views.every(v=>currentPoint ? nearbyCamera(v,currentPoint) : !v.sourceUrl.startsWith("https://maps.app.goo.gl/"));
  if (!addressChanged && !pointChanged && matchesCamera && (addressAvailable || pointAvailable)) return record;
  const {angleAttempts: _previousSearches,followUpAttempts: _previousVisits,decisionFindings: _previousFindings,
    decisionViewSetKey: _oldSet,...identity}=record;
  return {...identity,status:"identity-uncertain",locationChanged:true,note:"Recheck the current site location against the earlier Google Street View review.",views:[]};
}

/** Only attributed text observations enter angle coverage. Imagery stays in its viewer. */
export function browserAngleFindings(review:BrowserGroundReview|null):AngleFinding[] {
  if (review?.status!=="inspected") return [];
  return review.views.map(v=>({
    sourceUrl:v.sourceUrl,date:v.captureDate ?? "",view:v.angle,alignment:"matched",
    visibility:v.visibility==="obscured" ? "occluded" : v.visibility,
    effect:v.visibility==="clear" ? "observation" : "unseen",nextCheck:v.nextCheck,
  }));
}


/** A historical or blocked photograph cannot establish that alternate public approaches were searched. */
export function browserAngleChecks(site:{businessType?:string},review:BrowserGroundReview|null,now=new Date()) {
  const coverage=summarizeAngleCoverage(site,browserAngleFindings(review),now);
  const matched=review?.status==="inspected" || review?.status==="no-panorama";
  const attempts=matched ? review.angleAttempts ?? [] : [];
  return coverage.views.map(({angle,label,status})=>{
    const attempt=attempts.filter(a=>a.angle===angle && Date.parse(a.checkedAt)<=now.getTime())
      .sort((a,b)=>Date.parse(b.checkedAt)-Date.parse(a.checkedAt))[0] ?? null;
    const state=status==="recent" ? "current" as const : attempt ? "searched" as const : "untried" as const;
    return {angle,label,state,attempt};
  });
}
