import { isolatedKey } from "../preview/safety";
import { redisCommand } from "../redisCommand";
import type { BrowserGroundReview } from "./browserGround";
import { credibleStreetPoint } from "./groundLocation";
import { eligibleInspectionSite } from "./inspectionScope";
import type { SpaceSite } from "./spacePortfolio";

type ReadReview=(site:SpaceSite)=>BrowserGroundReview|null;
type Services={request:typeof fetch; command:typeof redisCommand};

// Compare at the coarser precision. A new panorama ID alone may be a provider refresh.
function newerCapture(date:unknown,review:BrowserGroundReview,now:Date) {
  if(typeof date!=="string" || !/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(date) ||
      date>now.toISOString().slice(0,date.length)) return false;
  const previous=review.views.map(v=>v.captureDate || "").filter(Boolean);
  if(!previous.length) previous.push(review.reviewedAt);
  return previous.every(prior=>{
    const n=Math.min(date.length,prior.length);
    return date.slice(0,n)>prior.slice(0,n);
  });
}

/** Probe only the metadata endpoint, by verified point. Never fetch images, save the
 * response or treat availability as a completed inspection. One request per sweep,
 * at most weekly per site. Only a subsequent change can wake a sleeping receipt. */
export async function checkBrowserMetadata(sites:SpaceSite[],read:ReadReview,signal:AbortSignal,
  now=new Date(),services:Services={request:fetch,command:redisCommand}) {
  const key=process.env.GOOGLE_STREET_VIEW_METADATA_KEY?.trim();
  if(!key || process.env.VERCEL_ENV!=="production" || signal.aborted) return;
  const targets=sites.flatMap(site=>{
    if(!eligibleInspectionSite(site) || site.source && (("land_only" in site.source && site.source.land_only===true) ||
      ("quarantine" in site.source && site.source.quarantine===true))) return [];
    const point=credibleStreetPoint(site);
    const review=point && read(site);
    if(!point || !review || review.locationChanged || !["inspected","no-panorama"].includes(review.status) ||
        !(Date.parse(review.reviewedAt)<=now.getTime())) return [];
    return [{site,point,review}];
  }).sort((a,b)=>a.site.id.localeCompare(b.site.id));
  if(!targets.length) return;
  const {site,point,review}=targets[Math.floor(now.getTime()/900000)%targets.length];
  const gate=isolatedKey("browser-metadata:gate:v1");
  const cooldown=isolatedKey("browser-metadata:site:v1:"+site.id);
  if(await services.command(["SET",gate,"1","NX","EX",840])!=="OK" ||
      await services.command(["SET",cooldown,"1","NX","EX",7*86400])!=="OK" || signal.aborted) return;
  try {
    const params=new URLSearchParams({location:point.lat+","+point.lng,radius:"50",source:"outdoor",key});
    const response=await services.request("https://maps.googleapis.com/maps/api/streetview/metadata?"+params,
      {cache:"no-store",signal:AbortSignal.any([signal,AbortSignal.timeout(3000)]),redirect:"error"});
    const body=response.ok ? await response.json() : null;
    if(body?.status==="ZERO_RESULTS") return {siteId:site.id,id:null,newer:false};
    if(body?.status==="OK" && typeof body.pano_id==="string" && /^[\w-]{1,160}$/.test(body.pano_id)) {
      return {siteId:site.id,id:body.pano_id as string,newer:newerCapture(body.date,review,now)};
    }
  } catch { /* No response is not evidence of missing coverage. */ }
  // Denials, quota limits, bad responses and timeouts must not fan out to more sites.
  await services.command(["EXPIRE",gate,6*3600]);
}
