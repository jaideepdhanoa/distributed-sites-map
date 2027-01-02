import { workingDrawingHref } from "../spaces/reviewLink";
import { siteDeepLink } from "./visitRecordLink";
import { higherCostBasis, higherCostBasisCell } from "./higherCostBasis";
import { hasAreaEvidence } from "./visitAreaEvidence";
import { csvCell } from "../acquisition/periodReport";
import { amounts } from "../charging/model";
import { publishedCost } from "../charging/costPerCharge";
import { workingForExport } from "../charging/workingLayout";
import type { ChargingSummary } from "../charging/summary";
import type { NativeVisit } from "./nativeVisit";
import type { OpportunitySite } from "./opportunity";
import { isOperatingMarket, type SelectionRow } from "./screen";
import type { VisitAlternative, VisitRecommendation } from "./visitRecommendations";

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
  if (rec.screen?.state==="blocked") return {status:"On hold",reason:rec.nextCheck};
  if (rec.screen?.state!=="clear" || rec.screen.stale || !visit?.evidence || rec.screen.scopeKey!==visit.evidence.scopeKey)
    return {status:"Evidence needed first",reason:rec.nextCheck};
  if (visit.booking?.status==="Ready to arrange" && visit.booking.evidenceVersion!==visit.evidence.version)
    return {status:"Evidence needed first",reason:"Review booking clearance against the updated evidence."};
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

/** Selection Review already excludes protected, dropped and off-market Pipeline records. */
export function isActiveChargingVisit(row?:SelectionRow) {
  return Boolean(row?.financeVisible && row.pipelineTrack==="charging" && isOperatingMarket(row.city) && !row.visitFacts?.land);
}

/** A visit can be on hold while its parcel still has a measurable arrangement. */
export function visitLayoutSummary({row,recommendation}:VisitListItem) {
  const {alternatives,status}=recommendation;
  const lead=status==="recommended" ? alternatives[0] : undefined;
  const ground=row.chargingSpace?.groundFit;
  const maximumCount=alternatives.reduce((count,option)=>
    ground && (ground.status==="hold" || option.stalls>ground.high) ? count : Math.max(count,option.stalls),0);
  const largest=alternatives.filter(option=>option.stalls===maximumCount && maximumCount>0);
  const priced=(option:VisitAlternative)=>option.baseCost!=null || option.highCost!=null;
  const atCurrentAsk=(option:VisitAlternative)=>option.terms==="purchase" && option.price!=null && option.price===row.visitFacts?.comparableAsk;
  const maximum=largest.find(option=>option===lead) ?? largest.find(option=>atCurrentAsk(option) && priced(option))
    ?? largest.find(atCurrentAsk) ?? largest.find(priced) ?? largest[0];
  const footprint=maximum && row.chargingSpace?.layouts?.find(layout=>layout.mixId===maximum.footprintId && layout.stalls===maximum.stalls);
  const checks=maximum ? [...new Set([...maximum.checks,...(footprint?.rights?.checks ?? []),maximum.validation].filter((value):value is string=>Boolean(value)))] : [];
  return {lead,maximum,checks};
}

export function visitExport(items:readonly VisitListItem[], visits:Record<string,NativeVisit>|undefined, origin:string) {
  const headers=["Market","Site ID","Site","Site URL","Visit status","Market rank","Why visit","Next check","Asking price","Lead layout","Modeled price",
    "Layout stalls","Supported stalls","Additional conditional stalls","Lead layout support","Base utility allowance","Higher utility allowance",
    "Base cost per charge","Higher-utility cost per charge","Depot benchmark","Base price ceiling","Higher price ceiling","Modeled offer",
    "Net annual operating cash credited in cost per charge","Annual operating cash before displacement","Operating cash basis","Conversion works","Annual displaced income","Conditions","Layout alternatives","Acquisition disposition",
    "Visitor choice","Preferred date","Booking readiness","Broker-confirmed date","Broker contact","Decision owner",
    "Service-area evidence","Operating polygon","Single measured distance (mi)","Reviewed-frame minimum (mi)","Reviewed-frame maximum (mi)",
    "Layout reviewed","County match checked","County evidence","Layout evidence URL",
    "Largest measured layout","Largest measured stalls","Largest layout support","Largest layout supported stalls","Largest layout additional conditional stalls",
    "Largest layout areas","Largest layout checks","Largest layout terms","Largest layout modeled price","Largest layout price basis","Largest layout price date",
    "Largest layout base utility allowance","Largest layout higher utility allowance","Largest layout base cost per charge","Largest layout higher-utility cost per charge",
    "Largest layout cash basis","Largest layout conversion works","Largest layout annual displaced income","Largest layout price evidence","Largest layout footprint ID","Largest layout scenario key",
    "Shared acquisition order","Shared footprint ID","Shared drawing URL","Shared modeled price","Shared filed stalls","Shared base cost per charge","Shared higher cost per charge","Shared higher cost basis","Shared case status",
    "Visit checks","Reviewed layout key","Screen stalls","Access and hours","Staffing","Power and timing","Control and cost","Property constraints",
    "Evidence as of","EV load kW","Staffed posts","Screen base","Screen higher","Conversion basis","Higher with conversion",
    "One more post","Annual room","Smaller trials (stalls / posts / kW / higher with conversion)",
    "Screen scope","Drawn cases (JSON)"];
  const basisColumn=headers.indexOf("Shared higher cost basis");
  const lines=items.map(({row,recommendation:r})=>{
    const {lead:layout,maximum,checks}=visitLayoutSummary({row,recommendation:r});
    const visit=visits?.[row.id],area=visitAreaEvidence(row.visitFacts);
    const link=siteDeepLink(row.id);
    const unavailable="Visit records unavailable";
    const shared=row.financeVisible ? workingForExport(row) : undefined;
    // A held visit can still publish a largest drawing or trial. Verify every filed
    // alternative even when there is no recommended lead.
    const staleShared = r.alternatives.some(a => a.working && (
      !shared || shared.status!=="priced" || r.siteId!==row.id ||
      r.layoutRevision!==shared.layoutRevision || r.sourceRevision!==(row.charging?.sourceRevision ?? null) ||
      a.terms!=="purchase" || a.footprintId!==shared.mixId || a.stalls!==shared.stalls || a.price!==shared.price ||
      a.priceDate!==shared.asOf || a.sourceUrl!==shared.source ||
      a.baseUtility!==shared.baseUtility || a.highUtility!==(shared.higherUtility ?? shared.baseUtility*1.5) ||
      a.conversionCost!==shared.conversionCost || a.displacedIncome!==shared.annualDisplaced ||
      a.retainedCash!==shared.retainedCash || publishedCost(a.baseCost)!==publishedCost(shared.baseCost) ||
      publishedCost(a.highCost)!==publishedCost(shared.higherCost)));
    if (staleShared || (layout && shared && !layout.working))
      throw Error("Refresh the visit shortlist against the current working layout before export.");
    const screen=r.screen, trial=screen?.trials[0];
    const reference=r.alternatives.find(a=>a.screen && a.screen.scopeKey===screen?.scopeKey);
    const cases=r.alternatives.filter(a=>a.screen).map(a=>[a.key,a.stalls,a.price,a.terms,a.support,
      a.screen!.state,a.benchmark,a.screen!.trials[0]?.base,a.screen!.trials[0]?.high,a.screen!.trials[0]?.stress]);
    const findings=screen?.checks.map(c=>c.state+" · "+c.detail) ?? Array(5).fill(null);
    return [row.city,row.id,row.name,link,r.status,r.rank,r.reasons.join(" · "),r.nextCheck,row.asking,layout?.condition,layout?.price,
      layout?.stalls,layout?.supportedStalls,layout?.conditionalStalls,layout?.support,layout?.baseUtility,layout?.highUtility,layout?.baseCost,
      layout?.highCost,layout?.benchmark,layout?.basePriceCeiling,layout?.highPriceCeiling,layout?.offerPrice,layout && (layout.netCashCredit ?? "Unmodeled"),layout && (layout.retainedCash ?? "Unmodeled"),layout?.cashBasis,
      layout && (layout.conversionCost ?? "Unmodeled"),layout && (layout.displacedIncome ?? "Unmodeled"),layout && [...layout.checks,layout.validation].filter(Boolean).join(" · "),
      r.alternatives.length,row.review?.primary.disposition,visits ? visit?.choice?.decision || "To decide" : unavailable,
      visits ? visit?.choice?.preferredDate : unavailable,visits ? visitGate(r,visit).status : unavailable,
      visits ? visit?.booking?.confirmedDate : unavailable,row.visitContact,row.review?.primary.owner,area.method,area.polygon,area.point,area.range?.[0],area.range?.[1],
      area.frame?.reviewedOn,area.frame?.countyCheckedOn,area.frame?.countySource,area.frame?.layoutSource,
      maximum?.condition,maximum?.stalls,maximum?.support,maximum?.supportedStalls,maximum?.conditionalStalls,maximum?.areas.join(" · "),checks.join(" · "),
      maximum?.terms,maximum?.price,maximum?.priceBasis,maximum?.priceDate,maximum?.baseUtility,maximum?.highUtility,maximum?.baseCost,maximum?.highCost,
      maximum?.cashBasis,maximum?.conversionCost,maximum?.displacedIncome,maximum?.sourceUrl,maximum?.footprintId,maximum?.key,
      shared?.order,shared?.mixId,shared?.drawingAvailable ? new URL(workingDrawingHref(row.id,shared.mixId,undefined,shared.layoutRevision),origin).href : null,
      shared?.price,shared?.stalls,publishedCost(shared?.baseCost),publishedCost(shared?.higherCost),higherCostBasis(shared),shared?.status,
      screen?.stale?"stale":screen?.state ?? "No layout",reference?.key,screen?.stalls,...findings,
      row.visitEvidence?.asOf,trial?.loadKw,trial?.posts,trial?.base,trial?.high,
      trial ? (screen?.stressAssumed?"Illustrative $250k":"Recorded") : null,trial?.stress,trial?.extraPost,trial?.annualRoom,
      screen?.trials.slice(1).map(t=>[t.stalls,t.posts,t.loadKw,publishedCost(t.stress)??"Unpriced"].join(" / ")).join(" · "),
      screen?.scopeKey,cases.length ? JSON.stringify(cases):null];
  });
  return "\uFEFF"+[headers,...lines].map(line=>line.map((cell,i)=>i === basisColumn ? higherCostBasisCell(cell ?? null, csvCell) : csvCell(cell ?? null)).join(",")).join("\r\n")+"\r\n";
}
