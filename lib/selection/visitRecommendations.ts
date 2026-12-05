import { createHash } from "node:crypto";
import type { DealProps } from "../types";
import type { ChargingFootprint } from "../spaces/pipelineFit";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import { offerPointAtUtility, workbookOfferRows, type OfferTier } from "../charging/acquisitionOffer";
import { screenLedger, type LedgerBasis } from "../charging/screenLedger";
import { compareUtility, utilityLayouts } from "../charging/utility";
import type { PriceKind } from "./acquisitionPrice";
import type { VisitFrameProof } from "./visitFrameEvidence";
import { isOperatingMarket, type SelectionRow } from "./screen";

export type VisitSourceFacts = {
  serviceArea?: DealProps["service_area_class"]; recordedServiceArea?: DealProps["service_area_class"]; serviceAreaDistanceMi?: number | null; serviceAreaPolygon?: string;
  serviceAreaMethod?: "map-pin" | "reviewed-frame"; serviceAreaDistanceRangeMi?: [number,number]; serviceAreaFrame?: VisitFrameProof;
  insideOrNear?: boolean | null; businessType?: string;
  land?: boolean; operating?: boolean; listed?: boolean; currentOffer?: boolean; listingRemoved?: boolean;
  unavailable?: boolean; controlBlocked?: boolean; outside?: boolean; priceKind?: PriceKind;
  priceConflict?: boolean; comparableAsk?: number | null; recordedBlocker?: string; sourceUrl?: string;
};

export type VisitAlternative = {
  key: string; footprintId: string; stalls: number; supportedStalls: number | null; conditionalStalls: number | null;
  condition: string; support: "supported" | "conditional" | "drawn"; checks: string[]; areas: string[];
  baseCost: number | null; highCost: number | null; benchmark: number | null; price: number | null;
  baseUtility: number | null; highUtility: number | null; utilityBasis: string | null;
  priceBasis: string | null; cashBasis: string | null; validation: string | null; retainedCash: number | null; netCashCredit?: number | null;
  conversionCost: number | null; displacedIncome: number | null; sourceUrl: string | null; priceDate: string | null;
  basePriceCeiling?: number | null; highPriceCeiling?: number | null; offerPrice?: number | null; offerTier?: OfferTier;
  screenIndex?: number; terms: "purchase" | "lease" | null;
};

export type VisitRecommendation = {
  siteId: string; city: string; rank: number | null; status: "recommended" | "reserve" | "evidence-needed" | "hold";
  reasons: string[]; nextCheck: string; alternatives: VisitAlternative[];
  sourceRevision: string | null; layoutRevision: string | null;
};

const acquisitionRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);

function footprint(layout: ChargingFootprint): VisitAlternative | undefined {
  const support = layoutGroundBasis(layout);
  if (!layout.mixId || layout.stalls <= 0 || support === "hold") return;
  const supported = layout.groundFit ? Math.min(layout.stalls, layout.groundFit.low) : null;
  return {
    key: layout.mixId, footprintId: layout.mixId, stalls: layout.stalls,
    supportedStalls: supported, conditionalStalls: supported == null ? null : layout.stalls - supported,
    condition: layout.condition, support: support ?? "drawn", checks: layout.groundFit?.checks ?? [],
    areas: layout.parts?.map(part => part.area) ?? [], terms: null,
    baseCost: null, highCost: null, benchmark: null, price: null, baseUtility: null, highUtility: null,
    utilityBasis: null, priceBasis: null, cashBasis: null, validation: null, retainedCash: null,
    conversionCost: layout.conversionCost ?? null, displacedIncome: layout.lostAnnualCash ?? null,
    sourceUrl: null, priceDate: null,
  };
}

function finiteAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// Old ledgers did not record whether a zero was quoted. Corroborate it with the corresponding footprint.
function modeledAllowance(ledger: LedgerBasis, field: "conversion" | "displaced", physical: number | null) {
  if (ledger.allocationNeeded?.includes(field)) return null;
  const value = finiteAmount(ledger.inputs[field]);
  const recorded = field === "conversion" ? ledger.conversionRecorded : ledger.displacedRecorded;
  return value !== 0 || recorded === true || (recorded == null && physical === 0) ? value : null;
}

/** Price only intact, independently identified footprints. The native utility model may use different budgets on each mix. */
export function visitAlternatives(row: SelectionRow): VisitAlternative[] {
  if (!row.financeVisible || row.chargingSpace?.groundFit?.status === "hold") return [];
  const { charging, chargingSpace } = row;
  const layouts = new Map<string, VisitAlternative>();
  for (const layout of chargingSpace?.layouts ?? []) {
    const candidate = footprint(layout);
    if (candidate) layouts.set(candidate.footprintId, candidate);
  }
  const result = new Map<string, VisitAlternative>();
  const pricedIds = new Set<string>();
  const estimate = charging?.preliminary;
  if (estimate && "layouts" in estimate) {
    const utility = charging?.grid ? compareUtility(utilityLayouts(estimate), charging.grid).rows : undefined;
    const priceRows = utility ?? workbookOfferRows(estimate);
    estimate.layouts.forEach((layout, index) => {
      const candidate = layout.mixId && layouts.get(layout.mixId);
      const {ledger} = layout;
      if (!candidate || candidate.stalls !== layout.stalls || ledger.hypothetical || layoutGroundBasis(layout) === "hold") return;
      const point = utility?.[index];
      const priceRow = priceRows[index];
      const unallocated = Boolean(ledger.allocationNeeded?.length);
      const baseCost = unallocated ? null : finiteAmount(utility ? point?.priceCentral : layout.base.perCharge);
      const highCost = unallocated ? null : finiteAmount(utility ? point?.priceHigh : layout.downside.perCharge);
      const offer = baseCost != null && highCost != null && charging?.offerCase?.key === String(index) ? charging.offerCase : undefined;
      const {costs} = screenLedger(ledger);
      const net = unallocated ? null : finiteAmount(-(costs.cash + costs.displaced));
      // The same footprint at the same price can have different operating, construction or utility assumptions.
      const inputs = Object.keys(ledger.inputs).sort().map(k => ledger.inputs[k as keyof typeof ledger.inputs]);
      const scenario = JSON.stringify([ledger.terms, ledger.priceBasis, ledger.cashBasis, ledger.source, ledger.date,
        ledger.validation, ledger.creditCash, ledger.proxy, ledger.conversionRecorded, ledger.displacedRecorded,
        [...(ledger.allocationNeeded ?? [])].sort(), inputs, layout.base.upgrade, layout.downside.upgrade]);
      const key = candidate.footprintId + "/" + createHash("sha256").update(scenario).digest("hex").slice(0,24);
      result.set(key, {...candidate, key, terms: ledger.terms, screenIndex: index,
        price: ledger.inputs.price, baseCost, highCost, benchmark: ledger.proxy ?? null,
        baseUtility: point?.central ?? layout.base.upgrade, highUtility: point?.high ?? layout.downside.upgrade,
        utilityBasis: priceRow.basis, priceBasis: ledger.priceBasis,
        basePriceCeiling: baseCost == null ? null : offerPointAtUtility(priceRow, priceRow.central)?.ceiling ?? null,
        highPriceCeiling: highCost == null ? null : offerPointAtUtility(priceRow, priceRow.high)?.ceiling ?? null,
        ...(offer ? {offerPrice:offer.offer, offerTier:offer.tier} : {}),
        cashBasis: ledger.cashBasis, retainedCash: finiteAmount(ledger.inputs.cash), netCashCredit: net === 0 ? 0 : net,
        conversionCost: modeledAllowance(ledger,"conversion",candidate.conversionCost),
        displacedIncome: modeledAllowance(ledger,"displaced",candidate.displacedIncome), validation: ledger.validation ?? null,
        sourceUrl: ledger.source ?? null, priceDate: ledger.date ?? null});
      pricedIds.add(candidate.footprintId);
    });
  }
  for (const layout of layouts.values()) {
    if (!pricedIds.has(layout.footprintId)) result.set(layout.key, layout);
  }
  return [...result.values()].sort((a,b) => a.key.localeCompare(b.key));
}

function holdReason(row: SelectionRow, facts: VisitSourceFacts) {
  const option = row.review?.primary;
  if (row.visitHold) return row.visitHold;
  if (row.pipelineTrack === "service" || (option && !acquisitionRoutes.has(option.route))) return "This opportunity is on a service or host route.";
  if (!isOperatingMarket(row.city) || facts.land) return "The site is outside the current operating-acquisition mandate.";
  if (row.pipelineTrack === "filed" || /dropped|off[ -]?market/i.test(row.stage) || facts.listingRemoved || facts.unavailable || facts.currentOffer === false ||
      ["Dropped","Off-market prospect","Archive listing","Watch availability"].includes(option?.disposition ?? "")) {
    return "Reconfirm an active seller offering and the offered parcel before arranging a visit.";
  }
  if (row.pendingDrop || row.review?.shortlistConcern || option?.disposition === "Suggest drop") return "Resolve the open drop recommendation before arranging access.";
  if (option && !["Investigate","Shortlist","Conditional"].includes(option.disposition)) return option.next;
  if (facts.controlBlocked || facts.operating === false || facts.recordedBlocker) {
    return facts.recordedBlocker || (facts.controlBlocked ? "Confirm possession and charging rights under the current leases." : "Confirm a continuing operating business.");
  }
  if (facts.outside || (hasAreaEvidence(facts) && facts.serviceArea === "outside")) return "Review the operating-area exception before arranging a visit.";
  if (row.charging?.fitReview?.status === "insufficient") return row.charging.fitReview.next;
}

const areaLabels = {
  inside:"Inside", near_0_5:"Near (0–5 mi)", near_5_10:"Near (5–10 mi)", outside:"Outside",
  edge_legacy:"Legacy edge", unknown:"Unknown",
};
function hasAreaEvidence(facts: VisitSourceFacts) {
  if (!facts.serviceAreaPolygon?.trim()) return false;
  if (facts.serviceAreaMethod === "reviewed-frame") {
    const range = facts.serviceAreaDistanceRangeMi;
    if (!facts.serviceAreaFrame || !range || range.length !== 2 || !range.every(Number.isFinite) ||
      range[0] < 0 || range[1] < range[0] || facts.serviceAreaDistanceMi != null) return false;
    return facts.serviceArea === "inside" ? range[1] === 0 :
      facts.serviceArea === "near_0_5" ? range[0] > 0 && range[1] <= 5 :
      facts.serviceArea === "near_5_10" ? range[0] > 5 && range[1] <= 10 :
      facts.serviceArea === "outside" && range[0] > 10;
  }
  const distance = facts.serviceAreaDistanceMi;
  return distance != null && Number.isFinite(distance) && distance >= 0;
}
function distanceDetail(facts: VisitSourceFacts) {
  const range = facts.serviceAreaDistanceRangeMi;
  if (facts.serviceAreaMethod === "reviewed-frame" && range) {
    const lower = (Math.floor(range[0] * 100) / 100).toFixed(2);
    const upper = (Math.ceil(range[1] * 100) / 100).toFixed(2);
    return (range[1] === 0 ? "entire reviewed aerial inside" : lower + "–" + upper + " mi across the reviewed aerial") + ", " + facts.serviceAreaPolygon;
  }
  return facts.serviceAreaDistanceMi!.toFixed(1) + " mi, " + facts.serviceAreaPolygon;
}
function geography(facts: VisitSourceFacts) {
  if (!hasAreaEvidence(facts)) return;
  const label = facts.serviceArea && areaLabels[facts.serviceArea];
  const order = ["inside","near_0_5","near_5_10"].indexOf(facts.serviceArea ?? "");
  if (!label || order < 0) return;
  return {order, label:"Current operating area · " + label + " (" + distanceDetail(facts) + ")"};
}
function acquisitionAreaComparison(facts: VisitSourceFacts) {
  const recorded = facts.recordedServiceArea, current = facts.serviceArea;
  if (!hasAreaEvidence(facts) || !recorded || recorded === "unknown" || !current || recorded === current) return;
  return "Recorded acquisition area · " + areaLabels[recorded] + ". Current fleet operating area · " + areaLabels[current] +
    " (" + distanceDetail(facts) + ").";
}

type Priority = {decision: VisitRecommendation; order: number[]};

/** A modeled transaction with different rights or price cannot qualify a visit on economics. */
function economics(row: SelectionRow, option: VisitAlternative, ask?: number | null) {
  if (option.stalls < 4 || ask == null || option.price !== ask || option.terms !== "purchase") return 3;
  const {baseCost, highCost, benchmark} = option;
  if (benchmark == null || baseCost == null || highCost == null) return 3;
  if (baseCost <= benchmark && highCost <= benchmark) return 0;
  if (baseCost <= benchmark) return 1;
  const offer = row.charging?.offerCase;
  if (offer && offer.ask === ask && offer.stalls === option.stalls && String(option.screenIndex) === offer.key) return 2;
  return 4;
}
const viability = [
  "At the comparable asking price the native case meets depot cost at both utility budgets.",
  "The native case meets depot cost at the base utility budget. The higher budget exceeds it.",
  "The modeled ask misses base parity. The acquisition model identifies a qualifying offer or lower utility case.",
  "The footprint is identified. The acquisition economics remain unresolved.",
];
function fieldCheck(option: VisitAlternative, wash: boolean) {
  if (option.checks.length) return option.checks[0];
  const area = option.areas.length ? option.areas.join(" + ") : "the drawn footprint";
  if (option.support === "supported") {
    return "Walk the utility route to " + area + " for a scoped installation quote on the " + option.stalls + "-stall layout.";
  }
  const operation = wash ? "the wash queue, vacuums and bay exits" : "customer, service and delivery access";
  return "Measure " + area + " and trace the entrance, turns and exit at peak use. Confirm whether " + option.stalls + " stalls can operate while preserving " + operation + ".";
}

function evaluate(row: SelectionRow): Priority {
  const facts = row.visitFacts ?? {};
  const alternatives = visitAlternatives(row);
  const decision: VisitRecommendation = {siteId:row.id, city:row.city, rank:null, status:"evidence-needed", reasons:[],
    nextCheck:"", alternatives, sourceRevision:row.charging?.sourceRevision ?? null, layoutRevision:row.chargingSpace?.revision ?? null};
  const deferred = (reason: string, hold=false): Priority => {
    decision.status = hold ? "hold" : "evidence-needed";
    const comparison = acquisitionAreaComparison(facts);
    decision.reasons = comparison ? [reason, comparison] : [reason]; decision.nextCheck = reason;
    return {decision,order:[]};
  };
  const hardHold = holdReason(row, facts);
  if (hardHold) return deferred(hardHold, true);
  if (facts.currentOffer !== true && !(facts.currentOffer === undefined && facts.listed)) return deferred("Confirm a current property offering and the seller’s or broker’s authority to grant access.");
  if (facts.priceConflict || ["historical","withdrawn","package","restricted"].includes(facts.priceKind ?? "")) {
    return deferred("Reconcile the current price, the property covered and the right to operate before scheduling.");
  }
  const area = geography(facts);
  if (!area) return deferred("Locate the offered parcel against the current fleet operating polygon and record its distance.");
  const wash = /\b(?:car\s*wash|self[- ]serve wash|self[- ]service wash)\b/i.test(facts.businessType ?? "");
  const eligible = alternatives.filter(a => a.stalls >= 4 && a.terms !== "lease");
  const ordered = eligible.map(option => ({option, tier:economics(row,option,facts.comparableAsk)}))
    .sort((a,b) => a.tier - b.tier || Number(a.option.support !== "conditional") - Number(b.option.support !== "conditional")
      || (a.option.baseCost ?? Infinity) - (b.option.baseCost ?? Infinity) || a.option.key.localeCompare(b.option.key));
  const best = ordered.find(({tier,option}) => tier < 3 || (tier === 3 && (option.checks.length > 0 || option.areas.length > 0)
    && (option.support !== "supported" || option.checks.length > 0)
    && (option.terms === null || facts.comparableAsk == null || option.price === facts.comparableAsk)));
  if (!best) {
    if (ordered.length && ordered.every(candidate => candidate.tier === 4)) return deferred("The tested layouts exceed depot cost at current terms. Reprice the property or obtain a scoped utility quote before visiting.");
    return deferred(row.chargingSpace?.groundFit?.checks[0] || row.chargingSpace?.photoChecks?.[0]?.nextCheck || row.charging?.fitReview?.next ||
      (eligible.length ? "Confirm current transaction terms and an identifiable operational check for the proposed footprint." : "Identify a compatible four-stall footprint on the offered parcel and the access or operating condition a visit would settle."));
  }
  const {option,tier} = best;
  decision.status = "reserve";
  decision.reasons = [area.label, wash ? (facts.operating === true ? "Operating car wash" : "Car wash · verify operating status") : facts.businessType || "Business type unconfirmed", viability[tier]];
  const comparison = acquisitionAreaComparison(facts);
  if (comparison) decision.reasons.push(comparison);
  decision.nextCheck = fieldCheck(option, wash);
  decision.alternatives = [option, ...alternatives.filter(a => a !== option)];
  return {decision, order:[Number(tier === 3), area.order === 0 && wash ? 0 : wash ? 1 : 2, area.order,
    Number(facts.operating !== true), tier, option.support === "conditional" ? 0 : 1,
    tier < 3 ? option.baseCost ?? Infinity : Infinity, tier < 3 ? option.highCost ?? Infinity : Infinity,
    -(option.supportedStalls ?? 0), -option.stalls]};
}

/** Rank all active inputs afresh per market. Human coordination never enters eligibility, ordering or prices. */
export function recommendVisits(rows: readonly SelectionRow[]): VisitRecommendation[] {
  const scored = rows.filter(row => row.financeVisible).map(evaluate);
  scored.sort((a,b) => {
    if (a.decision.city !== b.decision.city) return a.decision.city.localeCompare(b.decision.city);
    if (a.order.length !== b.order.length) return b.order.length - a.order.length;
    for (let i=0; i<a.order.length; i++) if (a.order[i] !== b.order[i]) return a.order[i]-b.order[i];
    return a.decision.siteId.localeCompare(b.decision.siteId);
  });
  const ranks = new Map<string, number>();
  for (const item of scored) {
    if (!item.order.length) continue;
    const n = (ranks.get(item.decision.city) ?? 0) + 1;
    ranks.set(item.decision.city,n);
    item.decision.rank = n;
    if (n <= 5) item.decision.status = "recommended";
  }
  return scored.map(item => item.decision);
}
