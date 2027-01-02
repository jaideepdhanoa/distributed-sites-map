import { decisionEstimate } from "./headlineLayout";
import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import { costPerCompletedCharge } from "./costPerCharge";
import type { DealProps } from "../types";
import { workingDrawingHref } from "../spaces/reviewLink";
import type { PipelineFit } from "../spaces/pipelineFit";
import { amounts } from "./model";
import { counted, displayedFit, pipelineCost, costRange, displayedPriceDelta, workingLayoutCost } from "./pipelineCost";
import { defaultListAssumptions, preliminaryCost, type ListAssumptions, type PreliminaryCost } from "./preliminary";
import { utilityPair, siteWorkAssumption } from "./screenLedger";
import type { WorkingLayout } from "./workingLayout";
import type { DecisionLayoutCase } from "./decisionLayouts";

export function listSpace(physical?: PipelineFit, charging?:DealProps["charging"], estimate?:PreliminaryCost) {
  const fit=displayedFit(physical,charging,estimate);
  if (fit?.groundFit) {
    const review = fit.groundFit;
    return {...fit, group:review.status === "hold" ? "unmeasured" : review.high > 0 ? "positive" : review.status === "verified" ? "zero" : "unmeasured"};
  }
  if (fit?.count == null) return {value:fit?.value ?? "Needs measurement", basis:fit?.basis || "No measured layout on file", count:null, group:"unmeasured"};
  if (fit.count === 0) return {value:"0 in assessed layout", basis:fit.basis, count:0, group:"zero"};
  return {...fit, group:"positive"};
}

export function listScreen(d: DealProps, assumptions = defaultListAssumptions) {
  const c = d.charging;
  const original = pipelineCost(c);
  const originalGroup = original.amount == null ? "pending" : "priced";
  const result = (cost:typeof original, group:string, estimate?:PreliminaryCost, proxy?:number|null, utility?:NonNullable<DealProps["charging"]>["utility"], workingLayout?:WorkingLayout, preferred?:DecisionLayoutCase) =>
    ({cost, group, estimate, proxy, utility, workingLayout, preferred,
      ...(workingLayout && workingLayout !== c?.workingLayout ? {listTrial:true} : {})});
  const preferred = c?.decisionLayouts?.preferred;
  if (preferred?.base != null && !hasListChanges(assumptions)) {
    const cost = pipelineCost(c);
    return result(cost, "conditional", undefined, preferred.ledger?.proxy ?? c?.workingLayout?.benchmark ?? null, undefined, c?.workingLayout, preferred);
  }
  if (c?.workingLayout) {
    const working = workingListTrial(c.workingLayout, assumptions);
    const group = working.status === "needs-review" ? "pending" : working.support === "supported" ? "priced" : "conditional";
    const cost = workingLayoutCost(working);
    if (working !== c.workingLayout) cost.basis = "List trial · " + cost.basis;
    return result(cost, group, undefined, working.benchmark, undefined, working);
  }
  if(c?.parcelGap || c?.fitReview && !c.groundPrices?.conditional)return result(original,"pending");
  if(c?.utility && !hasListChanges(assumptions))return result(original,c.utility.conditional || c.utility.assumed?"conditional":"priced",c.preliminary,c.utility.target,c.utility);
  const assessed = c?.preliminary && "layouts" in c.preliminary;
  if (!c || (c.stale && !assessed) || (!assessed && !c.stale && c.selected && c.result.siteCost != null)) return result(original, originalGroup, c && !c.stale && c.result.siteCost == null ? c.preliminary : undefined);
  const a = d.purchase?.assumptions ?? c.screenAssumptions;
  if (!a) {
    const estimate = decisionEstimate(c.preliminary,c.decisionFootprint);
    const layout = estimate && "layouts" in estimate ? estimate.layouts[0] : undefined;
    return result(original, layout && (layout.ledger?.validation || layoutGroundBasis(layout) === "conditional") ? "conditional" : originalGroup, layout ? estimate : undefined, layout?.ledger?.proxy);
  }
  if(!assessed) return result(original,originalGroup);
  const custom = hasListChanges(assumptions);
  const candidate = assessed && !custom ? c.preliminary :
    preliminaryCost(d, a, c.screenTenure, {assumptions, hypothetical:false});
  const estimate = decisionEstimate(candidate,c.decisionFootprint);
  if (!estimate || !("layouts" in estimate)) return result(original, originalGroup);
  const layout = estimate.layouts[0];
  const proxy = a.hub != null && a.charging?.charges ? costPerCompletedCharge(a.hub, a.charging.charges) : null;
  const detail = layout.ledger?.validation ? "Conditional estimate · "+counted(layout.stalls,"stall","stalls")+" · "+layout.condition+" · "+layout.ledger.priceBasis+" · "+layout.ledger.validation :
    (layoutGroundBasis(layout) === "conditional" ? (custom ? "Conditional fit trial" : "Conditional fit") : custom ? "Trial" : c.stale ? "System estimate · selected case needs recalculation" : c.decisionFootprint ? "Selected footprint" : "Lowest base cost") + " · " + counted(layout.stalls, "space", "spaces") + " · " + layout.condition;
  return result({amount:layout.base.perCharge, value:costRange(layout), basis:detail + " · excludes electricity"}, layout.ledger?.validation || layoutGroundBasis(layout) === "conditional" ? "conditional" : "priced", estimate, proxy);
}

function workingListTrial(working: WorkingLayout, assumptions: ListAssumptions): WorkingLayout {
  if (!working.ledger || !hasListChanges(assumptions)) return working;
  const {inputs} = working.ledger;
  const baseUtility = assumptions.upgrade ?? working.baseUtility;
  const higherUtility = assumptions.upgrade != null ? null : working.higherUtility;
  const ledger = {...working.ledger, creditCash:assumptions.creditCash, inputs:{...inputs,
    upgrade:baseUtility, unitBuild:assumptions.unitBuild ?? inputs.unitBuild, postCost:assumptions.attendant ?? inputs.postCost}};
  const {base,high} = utilityPair(ledger,higherUtility);
  return {...working, ledger, baseUtility, higherUtility, baseCost:base.perCharge, retainedCash:-base.costs.cash,
    higherCost:high.perCharge, higherEstimated:higherUtility == null};
}

/** A provisional field test cannot borrow the saved layout’s documented support. */
export function listAtDepotParity(screen?: ReturnType<typeof listScreen>) {
  if (!screen || screen.preferred) return false;
  if (screen.utility) return screen.utility.qualifying > 0;
  if (screen.cost.amount == null || screen.proxy == null || screen.cost.amount > screen.proxy) return false;
  if (screen.workingLayout) return screen.workingLayout.support === "supported";
  const layout = screen.estimate && "layouts" in screen.estimate ? screen.estimate.layouts[0] : undefined;
  return !!layout && !layout.ledger.hypothetical && layoutGroundBasis(layout) !== "conditional";
}

/** Edited list assumptions price the saved footprint, even if a different trial led the list. */
export function listScreenSpace(deal: DealProps, screen?: ReturnType<typeof listScreen>) {
  const c = deal.charging;
  const source = screen?.workingLayout && !screen.preferred && c?.decisionLayouts?.preferred
    ? {...c, decisionLayouts:undefined} : c;
  return listSpace(deal.chargingSpace, source, screen?.estimate);
}

export function listDrawingHref(deal: DealProps, screen: ReturnType<typeof listScreen> | undefined, origin: string) {
  const site = deal.deal_id;
  if (screen?.preferred) {
    const revision = deal.chargingSpace?.revision;
    if (!revision) return null;
    const params = new URLSearchParams({spaces:"1", spaceSite:site, spacePreview:screen.preferred.id,
      spaceRevision:revision, returnTo:origin});
    const market = /^PIPE-([A-Z]{3})-/.exec(site)?.[1];
    if (market) { params.set("city", market); params.set("funnel", "pipeline"); }
    return "/?" + params;
  }
  const saved = screen?.workingLayout;
  return saved?.drawingAvailable ? workingDrawingHref(site, saved.mixId, origin, saved.layoutRevision) : null;
}

/** A missing higher budget belongs to the same case as the base price. */
export function listCostLines(screen: ReturnType<typeof listScreen>, deal: DealProps) {
  const {preferred, workingLayout:working, cost} = screen;
  const layout = screen.estimate && "layouts" in screen.estimate ? screen.estimate.layouts[0] : undefined;
  const stalls = preferred?.stalls ?? working?.stalls ?? layout?.stalls ?? deal.chargingSpace?.count;
  const role = preferred ? "Preferred trial" : screen.listTrial ? "List trial" : working ? "Saved layout" : "";
  const figure = cost.amount != null ? amounts(cost.amount, 2) : cost.value && cost.value !== "—" ? cost.value : "Unpriced";
  const high = preferred ? preferred.high : working?.higherCost;
  const estimated = preferred ? preferred.higherEstimated : working?.higherEstimated;
  const higher = !role || cost.amount == null ? "" : high == null ? "Higher unpriced" :
    amounts(high, 2) + " higher" + (estimated ? " (+50% estimate)" : "");
  return {
    line:[figure, stalls ? counted(stalls, "stall", "stalls") : ""].filter(Boolean).join(" · "),
    higher:[role, higher].filter(Boolean).join(" · "),
  };
}

/** Label each price in compact list rows and mobile cards. */
export function listCostFigures(screen:ReturnType<typeof listScreen>) {
  const preferred = screen.preferred;
  if (preferred?.base != null) return amounts(preferred.base,2) + " base · " +
    (preferred.high == null ? "higher utility unpriced" : amounts(preferred.high,2) + (preferred.higherEstimated ? " higher utility (+50% estimate)" : " higher utility")) +
    " · preferred " + preferred.stalls + "-stall layout (provisional)";
  const working = screen.workingLayout;
  if (working?.baseCost != null) return amounts(working.baseCost,2) + " base · " +
    (working.higherCost == null ? "higher utility unpriced" : amounts(working.higherCost,2) + (working.higherEstimated ? " higher utility (+50% estimate)" : " higher utility"));
  const layout = screen.estimate && "layouts" in screen.estimate ? screen.estimate.layouts[0] : undefined;
  if(screen.utility)return screen.cost.value;
  if (screen.cost.amount == null) return screen.cost.value && screen.cost.value !== "—" ? screen.cost.value : "Unpriced";
  return layout ? amounts(layout.base.perCharge,2)+" base · "+amounts(layout.downside.perCharge,2)+" higher utility" : screen.cost.value;
}

/** Brief qualifiers for scanning. The calculation keeps the complete evidence and conditions. */
export function listCostLabel(screen: ReturnType<typeof listScreen>, charging?: DealProps["charging"]) {
  if (screen.preferred) return screen.cost.basis;
  if (screen.workingLayout) return screen.cost.basis;
  const layout = screen.estimate && "layouts" in screen.estimate ? screen.estimate.layouts[0] : undefined;
  if(screen.utility)return (screen.utility.groundBasis === "conditional" ? "Conditional fit · " : screen.utility.assumed ? "Assumed footprint · " : "")+(screen.utility.groundBasis === "conditional" || screen.utility.qualifying || !screen.utility.drawn || screen.utility.target==null?"":"Above depot cost · ")+"Utility estimated"+(screen.utility.basis?.includes(siteWorkAssumption)?" · "+siteWorkAssumption:"");
  if (layout?.ledger.hypothetical) return counted(layout.stalls, "assumed stall", "assumed stalls");
  if (layout) {
    const labels = [];
    if (layout.ledger.validation?.includes(siteWorkAssumption)) labels.push(siteWorkAssumption);
    if (layoutGroundBasis(layout) === "conditional") labels.push("Conditional fit");
    else if (layout.ledger.validation) labels.push("Conditional");
    if (layout.stalls > 20) labels.push("Validate build cost");
    return labels.join(" · ");
  }
  return charging?.selected && !charging.stale && screen.cost.amount != null ? "Selected case" : "";
}

export function hasListChanges(a:ListAssumptions) {
  return !a.creditCash ||
    a.upgrade != null || a.unitBuild != null || a.attendant != null;
}

export function proxyReading(screen: ReturnType<typeof listScreen>) {
  const base = screen.preferred?.base ?? screen.workingLayout?.baseCost ?? screen.utility?.price ?? (screen.estimate && "layouts" in screen.estimate ? screen.estimate.layouts[0].base.perCharge : null);
  if (screen.proxy == null || base == null) return "";
  const gap = displayedPriceDelta(base,screen.proxy);
  const basis = screen.utility ? "central utility" : "base utility";
  if (gap === 0) return screen.utility ? "Central utility cost matches the depot benchmark to the cent" : "Base cost matches the depot benchmark to the cent";
  return amounts(Math.abs(gap),2) + (gap < 0 ? " below" : " above") + " the depot benchmark at "+basis;
}
