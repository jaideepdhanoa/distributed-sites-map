import { visitScreen, type VisitScreen } from "./visitScreen";
import { createHash } from "node:crypto";
import type { DealProps } from "../types";
import type { ChargingFootprint } from "../spaces/pipelineFit";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import { offerPointAtUtility, workbookOfferRows, type OfferTier } from "../charging/acquisitionOffer";
import { screenLedger, type LedgerBasis } from "../charging/screenLedger";
import { higherCostBasis } from "./higherCostBasis";
import { verifyWorkingPair } from "../charging/workingLayout";
import { compareUtility, utilityLayouts } from "../charging/utility";
import type { PriceKind } from "./acquisitionPrice";
import type { VisitFrameProof } from "./visitFrameEvidence";
import { hasAreaEvidence } from "./visitAreaEvidence";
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
  working?:boolean;
  screen?:VisitScreen;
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
  screen?:VisitScreen;
  siteId: string; city: string; rank: number | null; status: "recommended" | "evidence-needed" | "hold";
  reasons: string[]; nextCheck: string; alternatives: VisitAlternative[];
  sourceRevision: string | null; layoutRevision: string | null;
};

const acquisitionRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);

function footprint(layout: ChargingFootprint): VisitAlternative | undefined {
  const support = layoutGroundBasis(layout);
  if (!layout.mixId || layout.accessConflict || layout.stalls <= 0 || support === "hold") return;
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
  const working = charging?.workingLayout;
  const filed = working ?? row.review?.workingLayout;
  if (filed) {
    // Never borrow a preliminary price, grid budget or offer from a similar drawing.
    const drawing = layouts.get(filed.mixId);
    if (!working?.ledger || working.status!=="priced" || !verifyWorkingPair(working) ||
        working.layoutRevision!==(chargingSpace?.revision ?? null) ||
        !drawing || drawing.stalls!==working.stalls || working.baseCost==null || working.higherCost==null) return [];
    const {ledger} = working;
    const offer = charging?.offerCase?.key==="working/"+working.mixId ? charging.offerCase : undefined;
    const scope = JSON.stringify(["working",working.mixId,working.layoutRevision,working.asOf,
      working.source,ledger.inputs,working.higherUtility,working.benchmark,working.condition]);
    const key = working.mixId + "/" + createHash("sha256").update(scope).digest("hex").slice(0,24);
    result.set(key,{...drawing,key,working:true,terms:"purchase",condition:working.condition,
      ...(offer ? {offerPrice:offer.offer,offerTier:offer.tier,basePriceCeiling:offer.central.ceiling,
        highPriceCeiling:offer.high.ceiling} : {}),
      price:working.price,priceBasis:ledger.priceBasis,priceDate:working.asOf,sourceUrl:working.source,
      baseCost:working.baseCost,highCost:working.higherCost,benchmark:working.benchmark,
      baseUtility:working.baseUtility,highUtility:working.higherUtility ?? working.baseUtility*1.5,
      utilityBasis:"Shared working layout · "+higherCostBasis(working),cashBasis:ledger.cashBasis,
      retainedCash:working.retainedCash,netCashCredit:working.retainedCash-working.annualDisplaced,
      conversionCost:working.conversionCost,displacedIncome:working.annualDisplaced,validation:working.condition});
    pricedIds.add(working.mixId);
  }
  const estimate = charging?.preliminary;
  if (estimate && "layouts" in estimate) {
    const utility = charging?.grid ? compareUtility(utilityLayouts(estimate), charging.grid).rows : undefined;
    const priceRows = utility ?? workbookOfferRows(estimate);
    estimate.layouts.forEach((layout, index) => {
      const candidate = layout.mixId && layouts.get(layout.mixId);
      const {ledger} = layout;
      if (!candidate || candidate.footprintId===filed?.mixId || candidate.stalls !== layout.stalls ||
          ledger.hypothetical || layoutGroundBasis(layout) === "hold") return;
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
  return [...result.values()].sort((a,b) => Number(!!b.working)-Number(!!a.working) || a.key.localeCompare(b.key));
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
  // Only signed inputs can replace the native acquisition calculation for a visit.
  const reviewed = option.screen?.reviewed && option.screen.checks.some(c=>c.state==="clear" && ["staffing","rights","power"].includes(c.id))
    ? option.screen.trials[0] : undefined;
  const {benchmark} = option;
  const baseCost = reviewed ? reviewed.base : option.baseCost;
  const highCost = reviewed ? reviewed.high : option.highCost;
  if (option.baseCost==null || option.highCost==null) return 3;
  if (benchmark == null || baseCost == null || highCost == null) return 3;
  if (baseCost <= benchmark && highCost <= benchmark) return 0;
  if (baseCost <= benchmark) return 1;
  if (reviewed) return 4;
  const offer = row.charging?.offerCase;
  const offerKey=option.working ? "working/"+option.footprintId : String(option.screenIndex);
  if (offer && offer.ask === ask && offer.stalls === option.stalls && offerKey===offer.key) return 2;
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

// Compare the stressed drawn case and its one-stall downside. Alternatives never confer rights.
function risk(a:VisitAlternative) {
  const [drawn,oneLess]=a.screen?.trials ?? [];
  if (drawn?.annualRoom==null) return 3;
  if (drawn.annualRoom<0) return 2;
  return oneLess?.annualRoom!=null && oneLess.annualRoom>=0 ? 0 : 1;
}

function evaluate(row: SelectionRow): Priority {
  const facts = row.visitFacts ?? {};
  const alternatives = visitAlternatives(row);
  const selected = row.charging?.decisionFootprint;
  const filed = row.charging?.workingLayout ?? row.review?.workingLayout;
  const compatible = (a:VisitAlternative) => filed ? !!a.working : !selected ||
    a.footprintId===selected.mixId && a.stalls===selected.stalls && a.terms===selected.terms;
  // Leave archived and service records in their original read-only flow.
  const screenable=isOperatingMarket(row.city) && !facts.land && (!row.pipelineTrack || row.pipelineTrack==="charging");
  if (screenable) for (const a of alternatives) a.screen=visitScreen(row,a);
  const assessed=alternatives.find(a=>a.screen?.reviewed);
  const stale=!!row.visitEvidence && (!assessed || !compatible(assessed));
  if (stale) for (const a of alternatives) if (a.screen) a.screen.stale=true;
  const candidates=alternatives.filter(a=>compatible(a) && a.stalls>=4 && a.terms!=="lease");
  // Never silently switch a reviewer away from a scoped finding, even to a cheaper mix.
  const eligible=assessed && compatible(assessed) ? candidates.filter(a=>a===assessed) : candidates;
  const ordered=eligible.map(option=>({option,tier:economics(row,option,facts.comparableAsk)}))
    .sort((a,b)=>Number(a.option.screen?.state!=="clear")-Number(b.option.screen?.state!=="clear") ||
      a.tier-b.tier || risk(a.option)-risk(b.option) ||
      Number(a.option.support!=="supported")-Number(b.option.support!=="supported") ||
      (a.option.baseCost??Infinity)-(b.option.baseCost??Infinity) || a.option.key.localeCompare(b.option.key));
  const best=ordered.find(a=>a.tier<3);
  const reference=assessed ?? best?.option ?? ordered.find(a=>a.tier===4)?.option ?? ordered[0]?.option ??
    alternatives.find(compatible) ?? alternatives[0];
  const decision: VisitRecommendation = {siteId:row.id, city:row.city, rank:null, status:"evidence-needed", reasons:[],
    nextCheck:"", alternatives, ...(reference?.screen && {screen:reference.screen}), sourceRevision:row.charging?.sourceRevision ?? null, layoutRevision:row.chargingSpace?.revision ?? null};
  const deferred = (reason: string, hold=false): Priority => {
    decision.status = hold ? "hold" : "evidence-needed";
    const comparison = acquisitionAreaComparison(facts);
    decision.reasons = comparison ? [reason, comparison] : [reason]; decision.nextCheck = reason;
    return {decision,order:[]};
  };
  const hardHold = holdReason(row, facts);
  if (hardHold) return deferred(hardHold, true);
  if (filed && !alternatives.some(a=>a.working))
    return deferred(row.charging?.workingLayout?.status==="needs-review" ? row.charging.workingLayout.reason :
      "Reconcile the saved working layout and its current drawing before using a cost.");
  if (stale) return deferred("The reviewed layout or cost inputs changed. Reconcile the dated findings with the current drawing.");
  const blocker=assessed?.screen?.checks.find(c=>c.state==="blocked");
  if (blocker) return deferred(blocker.label+" · "+blocker.detail,true);
  if (facts.currentOffer !== true && !(facts.currentOffer === undefined && facts.listed)) return deferred("Confirm a current property offering and the seller’s or broker’s authority to grant access.");
  if (facts.priceConflict || ["historical","withdrawn","package","restricted"].includes(facts.priceKind ?? "")) {
    return deferred("Reconcile the current price, the property covered and the right to operate before scheduling.");
  }
  const area = geography(facts);
  if (!area) return deferred("Locate the offered parcel against the current fleet operating polygon and record its distance.");
  const wash = /\b(?:car\s*wash|self[- ]serve wash|self[- ]service wash)\b/i.test(facts.businessType ?? "");
  if (!best && ordered.some(c=>c.tier===3))
    return deferred("The acquisition economics remain unresolved. Confirm a comparable price, utility allowance and cost for the drawn layout.");
  if (!best) {
    if (ordered.length && ordered.every(candidate => candidate.tier === 4)) return deferred("The tested layouts exceed depot cost at current terms. Reprice the property or obtain a scoped utility quote before visiting.");
    return deferred(row.chargingSpace?.groundFit?.checks[0] || row.chargingSpace?.photoChecks?.find(check=>!check.referenceOnly)?.nextCheck || row.charging?.fitReview?.next ||
      (eligible.length ? "Confirm current transaction terms and an identifiable operational check for the proposed footprint." : "Identify a compatible four-stall footprint on the offered parcel and the access or operating condition a visit would settle."));
  }
  const {option,tier} = best;
  decision.status = "recommended";
  decision.reasons = [area.label, wash ? (facts.operating === true ? "Operating car wash" : "Car wash · verify operating status") : facts.businessType || "Business type unconfirmed", viability[tier]];
  const comparison = acquisitionAreaComparison(facts);
  if (row.charging?.fitReview?.status==="unmeasured" && row.chargingSpace?.photoRecommendationLimited)
    decision.reasons.push("This visit tests the "+option.stalls+"-stall alternative. The site's recommended footprint still needs verification.");
  if (option.screen?.reviewed && tier<2) decision.reasons[2]=tier===0
    ? "With the recorded inputs the layout meets the benchmark at both utility budgets."
    : "With the recorded inputs only the base utility budget meets the benchmark.";
  if (comparison) decision.reasons.push(comparison);
  const open=option.screen!.checks.filter(c=>c.state==="open");
  if (open.length) decision.reasons.push(open.length+" of 5 visit checks remain open. Review these before arranging access.");
  const trial=option.screen!.trials[0];
  if (trial?.annualRoom!=null && trial.annualRoom<0) decision.reasons.push("The higher utility and conversion case exceeds depot cost. Recheck the price and scope of work.");
  decision.nextCheck = open.length ? (open[0].id==="access" ? fieldCheck(option,wash) : open[0].detail)
    : "Review the broker’s permission and confirm a visit date.";
  decision.alternatives = [option, ...alternatives.filter(a => a !== option)];
  return {decision, order:[Number(option.screen!.state!=="clear"), open.length, tier, risk(option), Number(option.support!=="supported"), area.order === 0 && wash ? 0 : wash ? 1 : 2, area.order,
    Number(facts.operating !== true),
    option.screen!.reviewed ? trial?.base ?? Infinity : option.baseCost ?? Infinity,
    option.screen!.reviewed ? trial?.high ?? Infinity : option.highCost ?? Infinity,
    -(option.supportedStalls ?? 0), -option.stalls]};
}

/** Every qualifying site receives a rank in its market. Coordination is independent of eligibility and ordering. */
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
    if (item.decision.status !== "recommended") continue;
    const n = (ranks.get(item.decision.city) ?? 0) + 1;
    ranks.set(item.decision.city,n);
    item.decision.rank = n;
  }
  return scored.map(item => item.decision);
}
