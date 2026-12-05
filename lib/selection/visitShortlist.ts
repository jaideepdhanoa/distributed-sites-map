import { amounts } from "../charging/model";
import type { ChargingSummary } from "../charging/summary";
import type { FieldVisit } from "./fieldVisit";
import type { FiledReview, OpportunitySite } from "./opportunity";
import type { SelectionRow } from "./screen";
import { pipelineTrack } from "./pipelineTrack";

export const visitReadiness = ["Ready to arrange", "Evidence needed first", "On hold"] as const;
export type VisitReadiness = typeof visitReadiness[number];

export type VisitCandidate = {
  id: string;
  city: string;
  name: string;
  row?: SelectionRow;
  review?: OpportunitySite;
  field?: FieldVisit;
  inPipeline: boolean;
  hasRecord: boolean;
};

const purchaseRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);

export function hasVisitPlan(review?: OpportunitySite) {
  return Boolean(review?.visitPlan && ["Investigate", "Shortlist"].includes(review.primary.disposition)
    && purchaseRoutes.has(review.primary.route));
}

export function visitCandidates(rows: SelectionRow[], filed: FiledReview[] = [], unmatched: Record<string, FieldVisit> = {}) {
  const sites = new Map<string, VisitCandidate>();
  for (const row of rows) {
    const field = row.financeVisible ? row.fieldVisit ?? row.review?.fieldVisit : undefined;
    const inPipeline = (row.pipelineTrack ?? pipelineTrack(row.review?.primary.disposition)) === "charging"
      && !/dropped|off[ -]?market/i.test(row.stage);
    if (!field && (!row.financeVisible || !hasVisitPlan(row.review) || !inPipeline)) continue;
    sites.set(row.id, {id: row.id, name: field?.name || row.name, city: row.city, row, review: row.review, field,
      inPipeline, hasRecord: Boolean(row.mapped || row.hasRecord)});
  }
  for (const item of filed) {
    const field = item.review.fieldVisit;
    if (field && !sites.has(item.id)) sites.set(item.id, {id:item.id, city:item.city, name:field.name, field,
      review:item.review, inPipeline:false, hasRecord:Boolean(item.hasRecord)});
  }
  for (const [id, field] of Object.entries(unmatched)) {
    if (!sites.has(id)) sites.set(id, {id, city:id.split("-")[1], name:field.name, field, inPipeline:false, hasRecord:false});
  }
  return [...sites.values()];
}

/** Readiness is a booking decision. Only explicit booking clearance can make a site ready. */
export function visitGate(site: VisitCandidate): {status: VisitReadiness; reason: string} {
  const {row, review, field} = site;
  const hold = (reason:string) => ({status:"On hold" as const, reason});
  if (!site.inPipeline) return hold("Reconcile the shared list with the active acquisition record before arranging access.");
  if (row?.pendingDrop || review?.shortlistConcern || review?.primary.disposition === "Suggest drop") {
    return hold(review?.shortlistConcern || "Resolve the open drop recommendation before booking.");
  }
  if (review && (!purchaseRoutes.has(review.primary.route) || !["Investigate","Shortlist","Conditional"].includes(review.primary.disposition))) {
    return hold(review.primary.next || "Review the current acquisition disposition before booking.");
  }
  if (row?.visitHold) return hold(row.visitHold);
  if (row && ["Check disposition","Outside mandate","Land paused"].includes(row.priority)) return hold(row.instruction);
  if (field?.bookingStatus === "On hold") return hold(field.bookingCondition || "Booking is on hold in the shared field sheet.");
  if (field?.decision === "Pass") return hold("The reviewer passed on this visit.");
  if (row && ["Resolve recorded blocker","Resolve site rights","Check service area","Confirm operating business"].includes(row.priority)) {
    return {status:"Evidence needed first", reason:row.instruction};
  }
  if (!review) return {status:"Evidence needed first", reason:"Match the visit to a reviewed acquisition opportunity before booking."};
  if (field?.bookingStatus === "Ready to arrange") {
    return {status:"Ready to arrange", reason:field.bookingCondition || "Booking clearance is recorded in the shared field sheet."};
  }
  return {status:"Evidence needed first", reason:field?.bookingCondition || review?.visitPlan?.beforeVisit
    || field?.question || review?.primary.next || row?.instruction || "Confirm access and the visit plan before booking."};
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
