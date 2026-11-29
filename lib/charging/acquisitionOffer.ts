import type { PreliminaryCost } from "./preliminary";
import { utilityLayouts, type PricedLayout } from "./utility";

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

type CentralPrice = Pick<PricedLayout, "layout" | "central" | "priceCentral">;
type OfferRow = CentralPrice & Pick<PricedLayout, "basis" | "high"> & {low: number | null};

export function offerPointAtUtility(row: CentralPrice, upgrade: number, ask?: number | null): OfferPoint | null {
  const {price, target, sessions, annualFactor, purchaseFactor, terms} = row.layout;
  if (terms !== "purchase" || target == null || !Number.isFinite(target) || target <= 0 ||
      !purchaseFactor || !Number.isFinite(purchaseFactor) || purchaseFactor <= 0 || sessions <= 0 ||
      !Number.isFinite(upgrade) || upgrade < 0) return null;
  const cost = row.priceCentral + (upgrade - row.central) * annualFactor / sessions;
  const ceiling = price + (target - cost) * sessions / purchaseFactor;
  const atAsk = cost + ((ask ?? price) - price) * purchaseFactor / sessions;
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
  const {price, annualFactor, purchaseFactor, terms} = row.layout;
  if (terms !== "purchase" || row.ceiling == null || !purchaseFactor || purchaseFactor <= 0 ||
      annualFactor <= 0 || !Number.isFinite(purchasePrice) || purchasePrice < 0) return null;
  const ceiling = row.ceiling + (price - purchasePrice) * purchaseFactor / annualFactor;
  return Number.isFinite(ceiling) ? ceiling : null;
}

function supports(ceiling: number, price: number) {
  // Offset only floating-point noise from annualizing and inverting the same price.
  return ceiling >= price - 8 * Number.EPSILON * Math.max(1, price);
}

function layoutOffer(row: OfferRow, ask: number | null): AcquisitionOfferCase | undefined {
  const layout = row.layout;
  if (!layout.drawn || layout.assumed || layout.stalls < 4 || layout.target == null) return;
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
      priceCentral:base.perCharge, basis:"Workbook upgrade allowance"};
  });
}
