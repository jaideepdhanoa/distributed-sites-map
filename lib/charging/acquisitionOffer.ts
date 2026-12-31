import { annualCostWithUpgrade, costPerCompletedCharge } from "./costPerCharge";
import type { PreliminaryCost } from "./preliminary";
import { utilityLayouts, type PricedLayout } from "./utility";
import { screenLedger } from "./screenLedger";
import type { WorkingLayout } from "./workingLayout";

export const MAX_ACQUISITION_DISCOUNT = 0.35;
export type OfferTier = "at-ask" | "negotiated" | "lower-utility";

export type OfferPoint = {
  upgrade: number;
  /** Raw purchase ceiling. Below zero means even a free property misses the target. */
  ceiling: number;
  atAsk: number;
};

export type AcquisitionOfferCase = {
  tier: OfferTier; key: string; stalls: number; condition: string; ask: number | null;
  modeledPrice: number; priceBasis: string; offer: number | null; discount: number | null;
  target: number; utilityBasis: string; central: OfferPoint; low: OfferPoint | null; high: OfferPoint;
};

type CentralPrice = Pick<PricedLayout, "layout" | "annualBeforeUtility">;
type OfferRow = CentralPrice & Pick<PricedLayout, "basis" | "central" | "high"> & {low: number | null};

export function offerPointAtUtility(row: CentralPrice, upgrade: number, ask?: number | null): OfferPoint | null {
  const {price, target, sessions, annualFactor, purchaseFactor, terms} = row.layout;
  if (terms !== "purchase" || target == null || !Number.isFinite(target) || target <= 0 ||
      !purchaseFactor || !Number.isFinite(purchaseFactor) || purchaseFactor <= 0 || sessions <= 0 ||
      !Number.isFinite(upgrade) || upgrade < 0) return null;
  // Solve in annual dollars before dividing by charge volume. Inverting the per-charge
  // quotient can move an exact whole-dollar ceiling just below the integer.
  const annual = annualCostWithUpgrade(row.annualBeforeUtility, upgrade, annualFactor);
  const ceiling = price + (target * sessions - annual) / purchaseFactor;
  const atAsk = costPerCompletedCharge(annual + ((ask ?? price) - price) * purchaseFactor, sessions);
  return Number.isFinite(ceiling) && Number.isFinite(atAsk) ? {upgrade, ceiling, atAsk} : null;
}

/** Compare two purchase prices with the same layout, utility budget and annual charges. */
export function purchaseTermsAtUtility(row: CentralPrice, upgrade: number, ask: number | null) {
  const atAsk = offerPointAtUtility(row, upgrade, ask);
  if (!atAsk) return null;
  const askingPrice = ask ?? row.layout.price;
  const offerPrice = atAsk.ceiling >= 0 ? Math.min(askingPrice, Math.floor(atAsk.ceiling)) : null;
  const atOffer = offerPrice == null ? null : offerPointAtUtility(row, upgrade, offerPrice);
  return { askingPrice, atAsk, offerPrice, atOffer };
}

export function utilityBudgetAtPrice(row: PricedLayout, purchasePrice: number): number | null {
  const {price, sessions, target, annualFactor, purchaseFactor, terms} = row.layout;
  if (terms !== "purchase" || target == null || !purchaseFactor || purchaseFactor <= 0 ||
      annualFactor <= 0 || !Number.isFinite(purchasePrice) || purchasePrice < 0) return null;
  const annual = row.annualBeforeUtility + (purchasePrice - price) * purchaseFactor;
  const ceiling = (target * sessions - annual) / annualFactor;
  return Number.isFinite(ceiling) ? ceiling : null;
}

function supports(ceiling: number, price: number) {
  // Offset only floating-point noise from annualizing and inverting the same price.
  return ceiling >= price - 8 * Number.EPSILON * Math.max(1, price);
}

function layoutOffer(row: OfferRow, ask: number | null): AcquisitionOfferCase | undefined {
  const layout = row.layout;
  if (!layout.drawn || layout.assumed || layout.stalls < 4 || layout.target == null ||
      layout.groundBasis === "conditional" || layout.groundBasis === "hold") return;
  const central = offerPointAtUtility(row, row.central, ask);
  const high = offerPointAtUtility(row, row.high, ask);
  if (!central || !high) return;
  const low = row.low == null ? null : offerPointAtUtility(row, row.low, ask);
  const floor = ask == null ? null : ask * (1 - MAX_ACQUISITION_DISCOUNT);
  let tier: OfferTier;
  let selected = central;
  if (supports(central.ceiling, ask ?? layout.price)) tier = "at-ask";
  else if (floor != null && supports(central.ceiling, floor)) tier = "negotiated";
  else if (floor != null && low && supports(low.ceiling, floor)) {
    selected = low;
    tier = "lower-utility";
  } else return;
  const offer = ask == null ? null : supports(selected.ceiling, ask) ? ask : Math.max(floor ?? 0, selected.ceiling);
  return {tier, key:layout.key, stalls:layout.stalls, condition:layout.condition, ask,
    modeledPrice:layout.price, priceBasis:layout.priceBasis, offer, discount:ask != null && offer != null ? (ask - offer) / ask : null,
    target:layout.target, utilityBasis:row.basis, low, central, high};
}

const tierOrder: Record<OfferTier, number> = {"at-ask":0, negotiated:1, "lower-utility":2};

/** Apply the usual acquisition ceiling to the saved purchase, never to an
 * unrelated utility winner. Conditional drawings still cannot support an offer. */
export function workingOffer(w:WorkingLayout, ask:number|null) {
  if (!w.ledger || w.status!=="priced" || !w.drawingAvailable || w.support==="conditional" ||
      ask==null || ask!==w.price || w.ledger.terms!=="purchase") return;
  const v=w.ledger.inputs;
  const {recovery,sessions,annualCost}=screenLedger(w.ledger,{upgrade:0});
  return acquisitionOffer([{
    layout:{
      key:"working/"+w.mixId, mix:w.mixId, drawn:true, assumed:false, name:w.condition, condition:w.condition,
      areas:w.parts.map(p=>p.area).join(" + "), stalls:w.stalls, terms:"purchase", price:w.price,
      priceBasis:w.ledger.priceBasis, priceSource:w.source, priceDate:w.asOf, validation:w.ledger.validation,
      cashBasis:w.ledger.cashBasis, target:w.benchmark, sessions, annualFactor:recovery+v.tax/100,
      purchaseFactor:recovery*(1+v.closing/100), annualWithoutUtility:annualCost,
    },
    annualBeforeUtility:annualCost,central:w.baseUtility,high:w.higherUtility ?? w.baseUtility*1.5,
    low:null,basis:"Shared working layout",
  }],ask);
}

export function acquisitionOffer(rows: OfferRow[], comparableAsk: number | null) {
  const ask = comparableAsk != null && Number.isFinite(comparableAsk) && comparableAsk > 0 ? comparableAsk : null;
  const cases = rows.flatMap(row => {
    // A package allocation or another transaction can carry different cash and use rights.
    if (ask != null && row.layout.price !== ask) return [];
    const offer = layoutOffer(row, ask);
    return offer ? [offer] : [];
  });
  cases.sort((a,b) => tierOrder[a.tier] - tierOrder[b.tier] || b.stalls - a.stalls ||
    (a.discount ?? 0) - (b.discount ?? 0) || a.central.atAsk - b.central.atAsk);
  return cases.at(0);
}

/** The older workbook screen has a base and a higher upgrade allowance, but no scoped low estimate. */
export function workbookOfferRows(estimate: PreliminaryCost | undefined): OfferRow[] {
  if (!estimate || !("layouts" in estimate)) return [];
  return utilityLayouts(estimate).map((layout, index) => {
    const {base, downside} = estimate.layouts[index];
    return {layout, central:base.upgrade, low:null, high:downside.upgrade,
      annualBeforeUtility:layout.annualWithoutUtility, basis:"Workbook upgrade allowance"};
  });
}
