import {stageKey} from "../stageOverlay";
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
  return (d.chargingSpace?.layouts ?? []).filter(layout => !layout.accessConflict && Number.isInteger(layout.stalls) && layout.stalls > 0 &&
    (!layout.groundFit || (layout.groundFit.status === "verified" && layout.groundFit.low === layout.stalls)));
}

/** Reassess only a workbook size flag, using individual current parcel cases. */
export function workbookSizeReview(deal: DealProps): Partial<Pick<DealProps, "suggested_drop" | "chargingSizeCheck">> {
  const primary = deal.opportunityReview?.primary;
  const disposition = primary?.disposition;
  const filedSizeDrop = disposition === "Suggest drop" && primary?.dropReason === "Lot too small";
  const space = deal.chargingSpace;
  if (deal.suggested_drop !== "Lot too small" || deal.kind !== "pipeline" || deal.stage_group === "dropped" ||
      (stageKey(deal.stage) || deal.stage_group) !== "desk" ||
      !disposition || (!filedSizeDrop && !["Investigate", "Shortlist", "Reserve"].includes(disposition))) return {};

  const proposalReason = deal.pendingDropReason?.trim().replace(/[.!?]+$/, "");
  const holds = [
    filedSizeDrop ? "A filed drop recommendation needs a reviewer decision." : undefined,
    deal.pendingDrop ? "An open drop proposal needs a reviewer decision." + (proposalReason ? ` Filed reason: ${proposalReason}.` : "") :
      deal.pendingDrop === undefined ? "Check whether a drop proposal is open." : undefined,
    deal.stage_pending ? "Confirm the pending stage change." : undefined,
    deal.stage_group !== "desk" ? "Reconcile the desk screen with the recorded stage group." : undefined,
    deal.listing_removed ? "Confirm that the offering is available." : undefined,
  ].filter(Boolean);
  const keepFlag = (detail: string) => ({chargingSizeCheck:[...holds, detail].join(" ")});
  if (!space?.revision) return keepFlag("Verify the current parcel drawing and vehicle approach.");

  // Each solver result is a single arrangement with traceable geometry for every component.
  const drawings = (space.layouts ?? []).filter(layout => layout.parcel && layout.mixId && layout.parts?.length &&
    Number.isInteger(layout.stalls) && layout.stalls > 0 &&
    (!layout.system || layout.parts.every(part => layout.componentIds?.[part.area])))
    .sort((a, b) => b.stalls - a.stalls || Number(!!a.system) - Number(!!b.system));
  const ground = space.groundFit;
  const eligible = drawings.filter(layout => layout.stalls >= 4 && layoutGroundBasis(layout) !== "hold" &&
    (!ground || (ground.status !== "hold" && layout.stalls <= ground.high)));
  const supported = eligible.find(layout => layoutGroundBasis(layout) === "supported" &&
    (!ground || ground.low >= layout.stalls));
  if (supported) return holds.length ? keepFlag(`The current drawing supports ${supported.stalls} stalls.`) : {suggested_drop:undefined};

  const measured = eligible[0];
  if (measured) {
    const condition = [...new Set([measured.condition, measured.groundFit?.checks[0], measured.rights?.checks[0]].filter(Boolean))].join(" ");
    const detail = `One measured layout could fit ${measured.stalls} stalls. Verify operating use and access rights. ${condition}`.trim();
    return holds.length ? keepFlag(detail) : {suggested_drop:undefined, chargingSizeCheck:detail};
  }

  const drawn = drawings[0];
  const check = ground?.checks[0] || drawn?.groundFit?.checks[0] || space.basis;
  const detail = drawn && drawn.stalls >= 4 ? `The ${drawn.stalls}-stall drawing has an unresolved ground or access constraint.` :
    drawn ? `The largest current measured layout has ${drawn.stalls} ${drawn.stalls === 1 ? "stall" : "stalls"}. Check whether four fit.` :
    "The current review has no measured four-stall layout.";
  return keepFlag([detail, check].filter(Boolean).join(" "));
}

export function caseWithSpaceEvidence(d: DealProps, inputs: Inputs) {
  if (inputs.mixId && d.chargingSpace?.layouts?.some(l=>l.mixId===inputs.mixId && l.accessConflict))
    return {...inputs,values:{...inputs.values,stalls:null}};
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
  if (selected?.mixId && physical?.layouts?.some(l=>l.accessConflict && l.mixId===selected.mixId))
    return {status:"unmeasured" as const,count:null,next:"Redraw the approach to the selected layout before using its cost."};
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
