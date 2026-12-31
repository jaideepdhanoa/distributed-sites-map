import type { PurchaseAssumptions } from "../purchaseReview";
import type { WorkingLayoutInput } from "../selection/opportunity";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import type { ChargingFootprint } from "../spaces/pipelineFit";
import type { DealProps } from "../types";
import type { FitReview } from "./fitEvidence";
import { filedPurchaseLedger } from "./preliminary";
import { utilityPair, type LedgerBasis } from "./screenLedger";
import { publishedCost } from "./costPerCharge";

/** A commercial comparison can be priced while its use rights and operating releases
 * are conditional. It never becomes a selected underwriting case or an offer. */
export type WorkingLayout = WorkingLayoutInput & {
  status: "priced" | "needs-review";
  drawingAvailable: boolean;
  reason: string;
  support: "supported" | "conditional" | "drawn" | null;
  supportedStalls: number | null;
  baseCost: number | null;
  higherCost: number | null;
  /** No higher allowance is filed. The higher cost uses a 50% larger utility upgrade. */
  higherEstimated: boolean;
  benchmark: number | null;
  parts: NonNullable<ChargingFootprint["parts"]>;
  layoutRevision: string | null;
  ledger?: LedgerBasis;
};

/** Verify the saved inputs and the exact pair before publishing outside the app.
 * A comparison can be conditional. An inconsistent one must never be mirrored. */
export function verifyWorkingPair(w:WorkingLayout) {
  const ledger=w.ledger;
  if (w.status!=="priced") return w.baseCost==null && w.higherCost==null;
  if (!ledger || !w.drawingAvailable || ledger.terms!=="purchase" || ledger.mixId!==w.mixId ||
      !ledger.conversionRecorded || !ledger.displacedRecorded || ledger.hypothetical ||
      ledger.source!==w.source || ledger.date!==w.asOf || w.higherEstimated!==(w.higherUtility==null)) return false;
  const v=ledger.inputs;
  if (v.stalls!==w.stalls || v.price!==w.price || v.upgrade!==w.baseUtility || v.cash!==w.retainedCash ||
      v.conversion!==w.conversionCost || v.displaced!==w.annualDisplaced) return false;
  const {base,high}=utilityPair(ledger,w.higherUtility);
  const same=(a:number|null,b:number|null)=>a!=null && b!=null && Number.isFinite(a) && Number.isFinite(b) &&
    publishedCost(a)===publishedCost(b);
  return same(base.perCharge,w.baseCost) && same(high.perCharge,w.higherCost);
}

/** Validate the full signed-in source before projecting its costs to a flat
 * table. An already flattened read-only row has no model to re-evaluate. */
export function workingForExport(site:Pick<DealProps,"charging"|"chargingSpace">) {
  const w=site.charging?.workingLayout;
  if (!w || (!site.charging?.sourceRevision && !w.ledger)) return w;
  if (verifyWorkingPair(w) && w.layoutRevision===(site.chargingSpace?.revision ?? null)) return w;
  return {...w,status:"needs-review" as const,ledger:undefined,baseCost:null,higherCost:null,benchmark:null,
    reason:"Reconcile the saved costs and drawing revision before publication."};
}

export function resolveWorkingLayout(
  site: DealProps, assumptions: PurchaseAssumptions | undefined, fitReview?: FitReview,
  selectedRights?: "unknown" | "controlled" | "unavailable",
): WorkingLayout | undefined {
  const input = site.opportunityReview?.workingLayout;
  if (!input) return;
  const fit = site.chargingSpace;
  const matches = fit?.layouts?.filter(layout => layout.mixId === input.mixId && layout.stalls === input.stalls && layout.parcel) ?? [];
  const footprint = matches.length === 1 ? matches[0] : undefined;
  const parts = footprint?.parts ?? [];
  const drawingAvailable = parts.length > 0 && new Set(parts.map(part => part.area)).size === parts.length &&
    parts.every(part => part.area.trim() && Number.isInteger(part.stalls) && part.stalls > 0) &&
    parts.reduce((sum,part) => sum + part.stalls,0) === input.stalls;
  const pending = (reason: string): WorkingLayout => ({
    ...input, status: "needs-review", reason, drawingAvailable, parts: drawingAvailable ? parts : [], layoutRevision: fit?.revision ?? null,
    support: null, supportedStalls: null, baseCost: null, higherCost: null, higherEstimated: input.higherUtility == null, benchmark: null,
  });
  if (!footprint) return pending("The filed footprint or stall count no longer matches a unique current parcel drawing.");
  if (![input.price,input.baseUtility,input.retainedCash,input.conversionCost,input.annualDisplaced].every(Number.isFinite) ||
      input.price<=0 || input.baseUtility<0 || input.conversionCost<0 || input.annualDisplaced<0 ||
      (input.higherUtility!==null && (!Number.isFinite(input.higherUtility) || input.higherUtility<input.baseUtility)))
    return pending("Complete the filed purchase, utility, work, cash and displacement assumptions before publishing.");
  if (!drawingAvailable) return pending("Reconcile the areas and stalls on the current parcel drawing.");
  const review = site.opportunityReview!.primary;
  if (site.kind !== "pipeline" || site.listing_removed || site.stage_group === "dropped" ||
      /dropped|off[- ]market/i.test(site.stage ?? "") ||
      ["Dropped","Outside mandate","Off-market prospect","Archive listing","Watch availability","Service diligence"].includes(review.disposition) ||
      !["Operating acquisition","Offered acquisition","Property only","Site lead"].includes(review.route))
    return pending("Recheck the active acquisition offering before using this comparison.");
  if (selectedRights === "unavailable" || fit?.value === "Use unavailable")
    return pending("The current record excludes charging rights for this use.");
  if (fitReview?.status === "insufficient") return pending(fitReview.next);
  if (footprint.accessConflict) return pending("Access conflict. Redraw the approach before using this price. " + input.condition);
  const ground = layoutGroundBasis(footprint);
  if (ground === "hold" || (fit?.groundFit && (fit.groundFit.status === "hold" || fit.groundFit.high < input.stalls)))
    return pending("The current ground review withholds this footprint. Review its vehicle access and operating constraints.");

  const result = filedPurchaseLedger(site, assumptions, {
    value: input.price, label: "Filed purchase scenario", validation: input.condition,
    source: input.source, date: input.asOf,
    layouts: [{...footprint,conversionCost:input.conversionCost,lostAnnualCash:input.annualDisplaced}],
  });
  if ("reason" in result) return pending(result.reason);
  const ledger: LedgerBasis = {
    ...result.ledger,
    inputs: {...result.ledger.inputs, price: input.price, cash: input.retainedCash,
      upgrade: input.baseUtility, conversion: input.conversionCost, displaced: input.annualDisplaced},
    cashBasis: "Annual operating cash in the filed purchase scenario",
    withheldOperatingCash: undefined,
  };
  const {base,high}=utilityPair(ledger,input.higherUtility);
  const baseCost = base.perCharge;
  const higherEstimated = input.higherUtility == null;
  const higherCost = high.perCharge;
  if (baseCost == null || !Number.isFinite(baseCost) || higherCost == null || !Number.isFinite(higherCost))
    return pending("The filed footprint needs complete charging and cost assumptions.");
  // The ground evidence lower bound already accounts for control, operating release and access.
  const supportedStalls = footprint.groundFit?.low ?? null;
  return {
    ...input, status: "priced", reason: input.condition, drawingAvailable, ledger, baseCost, higherCost, higherEstimated, parts,
    support: ground ?? (footprint.rights?.pending ? "conditional" : "drawn"),
    benchmark: ledger.proxy ?? null, supportedStalls, layoutRevision: fit?.revision ?? null,
  };
}
