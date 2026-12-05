import { hasAreaEvidence } from "./visitAreaEvidence";
import { csvCell } from "../acquisition/periodReport";
import { amounts } from "../charging/model";
import type { ChargingSummary } from "../charging/summary";
import type { NativeVisit } from "./nativeVisit";
import type { OpportunitySite } from "./opportunity";
import type { SelectionRow } from "./screen";
import type { VisitRecommendation } from "./visitRecommendations";

export const visitReadiness = ["Ready to arrange", "Evidence needed first", "On hold"] as const;
export type VisitReadiness = typeof visitReadiness[number];

const purchaseRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);

export function hasVisitPlan(review?: OpportunitySite) {
  return Boolean(review?.visitPlan && ["Investigate", "Shortlist"].includes(review.primary.disposition)
    && purchaseRoutes.has(review.primary.route));
}


export function visitGate(rec:VisitRecommendation, visit?:NativeVisit): {status:VisitReadiness; reason:string} {
  if (rec.status === "hold") return {status:"On hold",reason:rec.nextCheck};
  if (visit?.choice?.decision === "Pass") return {status:"On hold",reason:"The visitor passed on this stop."};
  if (visit?.booking?.status === "On hold") return {status:"On hold",reason:visit.booking.condition};
  if (rec.status === "evidence-needed") return {status:"Evidence needed first",reason:rec.nextCheck};
  if (visit?.booking) return {status:visit.booking.status,reason:visit.booking.condition};
  return {status:"Evidence needed first",reason:rec.nextCheck};
}

export function savedVisitCase(charging?:Pick<ChargingSummary,"selected"|"selectedStalls"|"stale"|"name"|"selectedSiteCost">) {
  if (!charging) return "Selection unavailable";
  if (!charging.selected) return "None selected";
  const stalls = charging.selectedStalls;
  const unitCost = charging.selectedSiteCost;
  return [charging.name, stalls == null ? "Stalls unrecorded" : stalls + (stalls === 1 ? " stall" : " stalls"),
    unitCost == null ? "Saved cost unavailable" : amounts(unitCost,2) + " / charge as saved",
    charging.stale ? "Needs recalculation against current inputs" : "Current inputs and model"].join(" · ");
}

/** Display published measurements without substituting a frame midpoint or a recorded class. */
export function visitAreaEvidence(facts:SelectionRow["visitFacts"]) {
  const polygon=facts?.serviceAreaPolygon?.trim();
  const unresolved={method:"Unverified",description:"Distance unavailable",point:null,range:null,polygon:null,frame:undefined};
  if(!facts || !polygon || !hasAreaEvidence(facts))return unresolved;
  if(facts.serviceAreaMethod==="reviewed-frame") {
    const range=facts.serviceAreaDistanceRangeMi, frame=facts.serviceAreaFrame;
    if(!range || !frame)return unresolved;
    const low=Math.floor(range[0]*100)/100, high=Math.ceil(range[1]*100)/100;
    return {method:"Reviewed frame",description:range[1]===0 ? "Whole reviewed frame inside" : low+"–"+high+" mi across the frame",point:null,range,polygon,frame};
  }
  const point=facts.serviceAreaDistanceMi;
  if(point==null)return unresolved;
  const distance=point>0 && point<0.01 ? "<0.01" : String(Math.round(point*100)/100);
  const pin=facts.serviceAreaMethod==="map-pin";
  return {method:pin ? "Map pin" : "Recorded distance",description:distance+(pin ? " mi from pin" : " mi"),point,range:null,polygon,frame:undefined};
}

export type VisitListItem={row:SelectionRow; recommendation:VisitRecommendation};

export function visitExport(items:readonly VisitListItem[], visits:Record<string,NativeVisit>|undefined, origin:string) {
  const headers=["Market","Site ID","Site","Site URL","Visit status","Market rank","Why visit","Next check","Asking price","Lead layout","Modeled price",
    "Layout stalls","Supported stalls","Additional conditional stalls","Layout evidence","Base utility allowance","Higher utility allowance",
    "Base cost per charge","Higher-utility cost per charge","Depot benchmark","Base price ceiling","Higher price ceiling","Modeled offer",
    "Net annual operating cash credited in cost per charge","Annual operating cash before displacement","Operating cash basis","Conversion works","Annual displaced income","Conditions","Layout alternatives","Acquisition disposition",
    "Visitor choice","Preferred date","Booking readiness","Broker-confirmed date","Broker contact","Decision owner",
    "Service-area evidence","Operating polygon","Single measured distance (mi)","Reviewed-frame minimum (mi)","Reviewed-frame maximum (mi)",
    "Layout reviewed","County match checked","County evidence","Layout evidence"];
  const lines=items.map(({row,recommendation:r})=>{
    const layout=r.alternatives[0],visit=visits?.[row.id],area=visitAreaEvidence(row.visitFacts);
    const link=row.mapped || row.hasRecord ? new URL("/?"+new URLSearchParams({funnel:"pipeline",site:row.id,city:row.city,sheet:"full"}),origin).href :
      new URL("/selection-review?"+new URLSearchParams({view:"visits",cohort:"all",q:row.id}),origin).href;
    const unavailable="Visit records unavailable";
    return [row.city,row.id,row.name,link,r.status,r.rank,r.reasons.join(" · "),r.nextCheck,row.asking,layout?.condition,layout?.price,
      layout?.stalls,layout?.supportedStalls,layout?.conditionalStalls,layout?.support,layout?.baseUtility,layout?.highUtility,layout?.baseCost,
      layout?.highCost,layout?.benchmark,layout?.basePriceCeiling,layout?.highPriceCeiling,layout?.offerPrice,layout?.netCashCredit ?? "Unmodeled",layout?.retainedCash ?? "Unmodeled",layout?.cashBasis,
      layout?.conversionCost ?? "Unmodeled",layout?.displacedIncome ?? "Unmodeled",layout && [...layout.checks,layout.validation].filter(Boolean).join(" · "),
      r.alternatives.length,row.review?.primary.disposition,visits ? visit?.choice?.decision || "To decide" : unavailable,
      visits ? visit?.choice?.preferredDate : unavailable,visits ? visitGate(r,visit).status : unavailable,
      visits ? visit?.booking?.confirmedDate : unavailable,row.visitContact,row.review?.primary.owner,area.method,area.polygon,area.point,area.range?.[0],area.range?.[1],
      area.frame?.reviewedOn,area.frame?.countyCheckedOn,area.frame?.countySource,area.frame?.layoutSource];
  });
  return "\uFEFF"+[headers,...lines].map(line=>line.map(cell=>csvCell(cell ?? null)).join(",")).join("\r\n")+"\r\n";
}
