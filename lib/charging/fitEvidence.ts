import type { DealProps } from "../types";
import type { Inputs } from "./model";

export function verifiedStalls(c?: Inputs) {
  const proof = c?.evidence.stalls;
  const count = c?.values.stalls;
  return count != null && Number.isInteger(count) && count >= 0 && proof?.status === "verified" && proof.date && proof.source.trim() ? count : null;
}

export function measuredLayouts(d: DealProps) {
  return (d.chargingSpace?.layouts ?? []).filter(layout => Number.isInteger(layout.stalls) && layout.stalls > 0);
}

export function caseWithSpaceEvidence(d: DealProps, inputs: Inputs) {
  const fit = pricingFitReview(d, inputs);
  const count = inputs.values.stalls;
  const exceedsEvidence = count != null && count > 0 && verifiedStalls(inputs) !== count &&
    !measuredLayouts(d).some(layout => layout.stalls >= count);
  return fit || exceedsEvidence ? {...inputs, values:{...inputs.values, stalls:null}} : inputs;
}

export function spaceRequest(d: DealProps) {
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
  if (siteWideZero || (belowMinimum && !layouts.some(layout => layout.stalls >= 4))) {
    return {status:"insufficient" as const, count, next:`The verified site-wide maximum is ${count} ${count === 1 ? "stall" : "stalls"}. Submit the layout and source for human review of a Lot too small recommendation.`};
  }
  if (layouts.length || (count != null && count > 0)) return;
  return {status:"unmeasured" as const, count:null, next:spaceRequest(d)};
}

export type FitReview = NonNullable<ReturnType<typeof pricingFitReview>>;
