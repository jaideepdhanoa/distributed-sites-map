import type { PreliminaryCost } from "./preliminary";

export function headlineLayout(estimate?: PreliminaryCost, utilityKey?: string, footprint?: DecisionFootprint) {
  if (!estimate || !("layouts" in estimate)) return undefined;
  if (utilityKey != null && estimate.layouts[Number(utilityKey)]) return estimate.layouts[Number(utilityKey)];
  const eligible=decisionEstimate(estimate,footprint);
  return eligible && "layouts" in eligible ? eligible.layouts[0] : undefined;
}

export type DecisionFootprint = {mixId:string; stalls:number; terms:"purchase"|"lease"};

/** Preserve the full scenario list and its keys. Only this footprint can supply a selected site's price. */
export function decisionEstimate(estimate: PreliminaryCost | undefined, footprint?: DecisionFootprint) {
  if (!footprint || !estimate || !("layouts" in estimate)) return estimate;
  const layouts = estimate.layouts.filter(layout => layout.mixId === footprint.mixId && layout.stalls === footprint.stalls &&
    layout.ledger.terms === footprint.terms);
  return layouts.length ? {...estimate, layouts} : {reason:"The selected footprint needs a matching price and transaction terms."};
}
