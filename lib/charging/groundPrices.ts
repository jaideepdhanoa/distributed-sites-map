import {isHistoricalCapture} from "../spaces/angleCoverage";
import { measuredLayouts } from "./fitEvidence";
import type { DealProps } from "../types";
import type { PipelineFit } from "../spaces/pipelineFit";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import type { PreliminaryCost } from "./preliminary";
import type { PricedLayout } from "./utility";

type Price = {stalls:number; central:number; higher:number; condition:string};
export type GroundPrices = {supported?:Price; conditional?:Price};

/** Models may price an explicitly conditional complete mix. Decisions still use measuredLayouts. */
export function priceableLayouts(site: DealProps) {
  if (!site.chargingSpace?.groundFit) {
    if (!site.chargingSpace?.photoChecks?.some(c=>!c.referenceOnly && !isHistoricalCapture(c.date) && (!c.browserViewKey || c.anchored && c.effect==="constraint"))) {
      const independent = (site.chargingSpace?.layouts ?? []).filter(layout =>
        layout.retainedAreas?.length && layoutGroundBasis(layout) === "conditional");
      return [...measuredLayouts(site), ...independent];
    }
    return (site.chargingSpace.layouts ?? []).filter(l=>!l.accessConflict && l.stalls>0 && (!l.groundFit || layoutGroundBasis(l)!=="hold"));
  }
  return (site.chargingSpace.layouts ?? []).filter(layout=>Number.isInteger(layout.stalls) && layout.stalls > 0 &&
    !!layout.groundFit && layoutGroundBasis(layout) !== "hold");
}

/** Match independently costed full layouts. A subset cannot inherit its parent's price. */
export function groundPrices(fit: PipelineFit | undefined, estimate: PreliminaryCost, utilityRows?: PricedLayout[]) {
  const reviewed = fit?.groundFit;
  if (!reviewed || reviewed.status === "hold" || !("layouts" in estimate)) return;
  const prices: GroundPrices = {};
  for (const [index, layout] of estimate.layouts.entries()) {
    const basis = layoutGroundBasis(layout);
    if (basis !== "supported" && basis !== "conditional") continue;
    const count = basis === "supported" ? reviewed.low : reviewed.high;
    if (layout.stalls !== count) continue;
    const row = utilityRows?.find(candidate=>candidate.layout.key === String(index));
    if (utilityRows && !row) continue;
    const price = {stalls:count, central:row?.priceCentral ?? layout.base.perCharge,
      higher:row?.priceHigh ?? layout.downside.perCharge, condition:layout.condition};
    if (!prices[basis] || price.central < prices[basis]!.central) prices[basis] = price;
  }
  return prices;
}
