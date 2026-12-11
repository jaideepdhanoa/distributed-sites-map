import {isHistoricalCapture} from "./angleCoverage";
import {photoFields} from "./photoFields";
import { usableOutline, type Assessment } from "./options";
import { laterRouteVisit, laterAreaVisit } from "./groundEvidence";
import type { ChargingFootprint, PipelineFit } from "./pipelineFit";

export type PhotoCheck = {
  browserViewKey?:string; referenceOnly?:boolean; area:string; observation:string; nextCheck:string; effect:"candidate"|"constraint"; sourceUrl:string;
  date:string; attribution:string; licenseUrl?:string; anchored:boolean; landmark?:string; proposed?:boolean; route?:string;
};
export type BoundPhotoCheck = PhotoCheck & {observedArea:string; footprint?:string; bindingRevision?:string};

// A later field visit must fall after the entire possible Street View capture period.
function lastCaptureDay(date:string) {
  if (date.length===4) return date+"-12-31";
  if (date.length!==7) return date;
  const [year,month]=date.split("-").map(Number);
  return new Date(Date.UTC(year,month,0)).toISOString().slice(0,10);
}

export function currentPhotoChecks(assessment?:Assessment, zones=assessment?.zones, outlinesCurrent=true): PhotoCheck[] {
  if (!assessment?.photoChecks?.length) return [];
  const found:PhotoCheck[] = [];
  const fields=photoFields(assessment,zones);
  const frame=assessment.image;
  const bounds=frame?.bounds;
  const calibrated=bounds ? bounds[2]>bounds[0] && bounds[1]>bounds[3] : (frame?.metersPerPixel ?? 0)>0;
  const registered=outlinesCurrent && assessment.status==="reviewed" && frame && frame.kind!=="site-photo" &&
    frame.width>0 && frame.height>0 && calibrated;
  for (const {footprint,bindingRevision,observedArea,...check} of assessment.photoChecks) {
    const browserBinding=Boolean(check.browserViewKey && footprint);
    const frameMatches=!browserBinding || (registered && bindingRevision===assessment.revision && !check.referenceOnly);
    const target = frameMatches && footprint && fields.filter(f=>f.id===footprint);
    const field=target && target.length===1 ? target[0] : undefined;
    // The existing solver addresses mix parts by label. A duplicated label cannot identify a single area.
    const ambiguous=browserBinding && field && (!usableOutline(field.zone.points) ||
      (!field.route && fields.filter(f=>!f.route && f.zone.label===field.zone.label).length!==1));
    if (!field || ambiguous) {
      const {landmark: _landmark,...unlocated} = check;
      found.push({...unlocated,area:observedArea || check.area,anchored:false,proposed:undefined,route:undefined,...(browserBinding ? {referenceOnly:true} : {})});
    } else {
      const {zone,route}=field;
      const capture=check.browserViewKey ? lastCaptureDay(check.date) : check.date;
      if (route ? laterRouteVisit(assessment,route,capture,zones!) : laterAreaVisit(assessment,zone,capture,zones!)) continue;
      found.push({...check,area:zone.label,anchored:true,route});
    }
  }
  return found;
}

/** A current, matched constraint affects only mixes containing that physical area. */
export function applyPhotoChecks(base:PipelineFit, checks:PhotoCheck[]):PipelineFit {
  if (!checks.length) return base;
  const constraints = checks.filter(c => !c.referenceOnly && !isHistoricalCapture(c.date) && c.anchored && (c.effect === "constraint" || c.proposed));
  let changed = false;
  const layouts = base.layouts?.map(layout => {
    const touches = (c:PhotoCheck,area:string) => c.route ? layout.approachesByArea?.[area]?.includes(c.route) : c.area===area;
    const hit = constraints.filter(c => layout.parts?.some(p => touches(c,p.area)));
    if (!hit.length || layout.groundFit?.status === "hold") return layout;
    const affected = new Set(layout.parts?.filter(p=>hit.some(c=>touches(c,p.area))).map(p=>p.area));
    const outside = (layout.parts ?? []).filter(p => !affected.has(p.area)).reduce((n,p) => n+p.stalls,0);
    const previous = layout.groundFit;
    // A partially supported aggregate has no per-area lower allocation. Only preserve a provable lower bound.
    const contested = layout.stalls-outside;
    const low = previous ? Math.max(0,previous.low-contested) : 0;
    const high = previous?.high ?? layout.stalls;
    changed = true;
    return {...layout,groundFit:{...previous,status:"conditional" as const,low,high,
      checks:[...new Set([...hit.map(c => c.area+": "+c.nextCheck),...(previous?.checks ?? [])])]}};
  });
  if (!changed || !layouts) return {...base,photoChecks:checks};
  const supported = Math.max(0,...layouts.map(l => l.groundFit?.low ?? 0));
  const possible = Math.max(0,...layouts.map(l => l.groundFit?.high ?? l.stalls));
  const low = base.groundFit ? Math.min(base.groundFit.low,supported) : supported;
  const high = base.groundFit ? Math.min(base.groundFit.high,possible) : possible;
  const next = constraints.map(c=>c.area+": "+c.nextCheck);
  if (base.groundFit) {
    const status:NonNullable<PipelineFit["groundFit"]>["status"]=base.groundFit.status==="hold" ? "hold" : base.groundFit.status==="verified" && low===high && low>0 ? "verified" : "conditional";
    const groundFit = {...base.groundFit,low,high,status,
      checks:[...new Set([...next,...base.groundFit.checks])],openArea:true};
    return {...base,layouts,photoChecks:checks,groundFit,count:low || null,
      value:low===high?low+" supported":low+" supported · up to "+high+" conditional",basis:groundFit.checks[0]};
  }
  // Preserve the prior basis for unchallenged layouts. Do not relabel an aerial fallback as field-verified.
  const unaffected = layouts.filter(l=>!l.groundFit);
  if (!unaffected.length && high>0) {
    return {...base,layouts,photoChecks:checks,count:null,value:"Up to "+high+" conditional",basis:next[0],
      groundFit:{status:"conditional",low:0,high,checks:next,openArea:true}};
  }
  const previousCount = base.count;
  // A newly observed obstruction may lower the existing recommendation. Keep larger separately measured
  // alternatives visible until they are independently selected on their own terms.
  const remaining = previousCount===null ? [] : unaffected.filter(l=>l.stalls<=previousCount);
  const safeCount = remaining.length ? Math.max(...remaining.map(l=>l.stalls)) : null;
  const limited=previousCount!==safeCount && constraints.some(c=>c.browserViewKey);
  return {...base,photoChecks:checks,layouts,count:safeCount,...(limited ? {photoRecommendationLimited:true} : {}),value:safeCount==null?"Photo check needed":safeCount===1?"1 space":safeCount+" spaces",
    basis:next[0]};
}

export function photoCheckForSelection(layouts:ChargingFootprint[]|undefined, mix?:string) {
  return mix && layouts?.find(l=>l.mixId===mix)?.groundFit?.status === "conditional";
}
