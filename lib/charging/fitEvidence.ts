import {layoutGroundBasis} from "../spaces/groundFitDisplay";
import {isHistoricalCapture} from "../spaces/angleCoverage";
import {photoCheckForSelection} from "../spaces/photoChecks";
import type { DealProps } from "../types";
import type { Inputs } from "./model";

export function verifiedStalls(c?: Inputs) {
  const proof = c?.evidence.stalls;
  const count = c?.values.stalls;
  return count != null && Number.isInteger(count) && count >= 0 && proof?.status === "verified" && proof.date && proof.source.trim() ? count : null;
}

export function measuredLayouts(d: DealProps) {
  return (d.chargingSpace?.layouts ?? []).filter(layout => Number.isInteger(layout.stalls) && layout.stalls > 0 &&
    (!layout.groundFit || (layout.groundFit.status === "verified" && layout.groundFit.low === layout.stalls)));
}

/** Reassess only a workbook size flag, using individual current parcel cases. */
export function workbookSizeReview(deal: DealProps): Partial<Pick<DealProps, "suggested_drop" | "chargingSizeCheck">> {
  const disposition = deal.opportunityReview?.primary.disposition;
  const space = deal.chargingSpace;
  if (deal.suggested_drop !== "Lot too small" || deal.kind !== "pipeline" || deal.stage_group !== "desk" ||
      deal.pendingDrop !== false || deal.listing_removed || deal.stage_pending ||
      !disposition || !["Investigate", "Shortlist", "Reserve"].includes(disposition) ||
      !space?.revision || space.groundFit?.status === "hold") return {};

  const cases = (space.layouts ?? []).filter(layout => layout.parcel && layout.mixId && layout.parts?.length &&
    Number.isInteger(layout.stalls) && layout.stalls >= 4 && layoutGroundBasis(layout) !== "hold" &&
    (!space.groundFit || layout.stalls <= space.groundFit.high));
  const supported = cases.some(layout => layoutGroundBasis(layout) === "supported" &&
    (!space.groundFit || space.groundFit.low >= layout.stalls));
  if (supported) return {suggested_drop: undefined};

  // A generated mix represents one solved arrangement only when each part maps back to a measured component.
  const measured = cases.filter(layout => !layout.system || layout.parts!.every(part => layout.componentIds?.[part.area]))
    .sort((a, b) => b.stalls - a.stalls || Number(!!a.system) - Number(!!b.system))[0];
  if (!measured) return {};
  const condition = [...new Set([measured.condition, measured.groundFit?.checks[0], measured.rights?.checks[0]].filter(Boolean))].join(" ");
  return {suggested_drop: undefined, chargingSizeCheck:
    `One measured layout could fit ${measured.stalls} stalls. Verify operating use and access rights. ${condition}`.trim()};
}

export function caseWithSpaceEvidence(d: DealProps, inputs: Inputs) {
  const fit = pricingFitReview(d, inputs);
  const count = inputs.values.stalls;
  if (d.chargingSpace?.groundFit) {
    const eligible = measuredLayouts(d).some(layout => !!inputs.mixId && layout.mixId === inputs.mixId && layout.stalls === count);
    return eligible ? inputs : {...inputs, values:{...inputs.values, stalls:null}};
  }
  if (photoCheckForSelection(d.chargingSpace?.layouts,inputs.mixId)) return {...inputs,values:{...inputs.values,stalls:null}};
  const exceedsEvidence = count != null && count > 0 && verifiedStalls(inputs) !== count &&
    !measuredLayouts(d).some(layout => layout.stalls >= count);
  return fit || exceedsEvidence ? {...inputs, values:{...inputs.values, stalls:null}} : inputs;
}

export function spaceRequest(d: DealProps) {
  const checks = d.chargingSpace?.groundFit?.checks;
  if (checks?.length) return checks[0] + (checks.length > 1 ? " See " + (checks.length - 1) + " more in Spaces." : "");
  const browser=d.chargingSpace?.photoChecks?.find(c=>c.browserViewKey && !c.referenceOnly && !c.anchored && !isHistoricalCapture(c.date));
  if (browser) return browser.area+": "+browser.nextCheck;
  const requests = d.opportunityReview?.planningInputs?.filter(input => input.kind === "Stalls").map(input => input.validation.trim()).filter(Boolean);
  return requests?.length ? [...new Set(requests)].join(" ") :
    [d.chargingSpace?.basis?.replace(/[. ]+$/, ""), "Obtain a parcel-matched plan or measurements showing usable stalls, the drive aisle and vehicle access."].filter(Boolean).join(". ");
}

export function pricingFitReview(d: DealProps, selected?: Inputs) {
  const count = verifiedStalls(selected);
  const layouts = measuredLayouts(d);
  const acquisition = ["Operating acquisition", "Offered acquisition", "Property only", "Site lead"].includes(d.opportunityReview?.primary.route ?? "");
  const siteWideZero = count === 0 && selected?.allOptionsReviewed;
  const belowMinimum = acquisition && selected?.terms === "purchase" && count != null && count < 4 && selected.siteMaximumStalls === count;
  const ground = d.chargingSpace?.groundFit;
  const newerCandidate = d.chargingSpace?.photoChecks?.some(c => !c.referenceOnly && !isHistoricalCapture(c.date) && c.effect==="candidate" && !c.anchored &&
    (!selected?.evidence.stalls?.date || c.date >= selected.evidence.stalls.date));
  const completeGroundReview = !newerCandidate && (!ground || (selected?.allOptionsReviewed && !ground.openArea && count != null && ground.high <= count));
  if (completeGroundReview && (siteWideZero || (belowMinimum && !layouts.some(layout => layout.stalls >= 4)))) {
    return {status:"insufficient" as const, count, next:`The verified site-wide maximum is ${count} ${count === 1 ? "stall" : "stalls"}. Submit the layout and source for human review of a Lot too small recommendation.`};
  }
  const physical=d.chargingSpace;
  if (physical?.photoRecommendationLimited && physical.count===null &&
      !layouts.some(layout=>selected?.mixId && layout.mixId===selected.mixId && layout.stalls===selected.values.stalls))
    return {status:"unmeasured" as const,count:null,next:physical.basis};
  if (d.chargingSpace?.groundFit) {
    const supported = selected ? layouts.some(layout => !!selected.mixId && layout.mixId === selected.mixId && layout.stalls === selected.values.stalls) : layouts.length > 0;
    if (supported) return;
    return {status:"unmeasured" as const, count:null, next:spaceRequest(d)};
  }
  if ((newerCandidate && selected?.allOptionsReviewed && count != null && count < 4 && !layouts.some(l=>selected.mixId && l.mixId===selected.mixId && l.stalls===count)) || photoCheckForSelection(d.chargingSpace?.layouts,selected?.mixId)) {
    const check=d.chargingSpace?.photoChecks?.find(c=>!c.referenceOnly && !isHistoricalCapture(c.date) && (newerCandidate ? c.effect==="candidate" : c.effect==="constraint"));
    return {status:"unmeasured" as const,count:null,next:check?.nextCheck ?? spaceRequest(d)};
  }
  if (layouts.length || (count != null && count > 0)) return;
  return {status:"unmeasured" as const, count:null, next:spaceRequest(d)};
}

export type FitReview = NonNullable<ReturnType<typeof pricingFitReview>>;
