import { decisionEstimate } from "./headlineLayout";
import { groundFitBasis, groundFitLabel, layoutGroundBasis } from "../spaces/groundFitDisplay";
import { higherUpgradeCase,screenLedger } from "./screenLedger";
import type { PipelineFit } from "../spaces/pipelineFit";
import { amounts } from "./model";
import type { LayoutCost, PreliminaryCost } from "./preliminary";
import type { ChargingSummary } from "./summary";
import type { WorkingLayout } from "./workingLayout";
import { headlineDecision } from "./decisionLayouts";
import { layoutLabel } from "../decisionCopy";

import { publishedCost } from "./costPerCharge";
function printedCents(price:number){
  return Number(publishedCost(price)?.replace(".",""));
}

/** Compare the two prices shown to a reviewer. The model keeps its full precision. */
export function displayedPriceDelta(price:number,reference:number){
  return (printedCents(price)-printedCents(reference))/100 || 0;
}

/** One stall or space stays singular. Zero and every larger count stay plural. */
export function counted(count: number, one: string, many: string) {
  return count + " " + (count === 1 ? one : many);
}

function singularCount(value: string) {
  return value.replace(/\b1 stalls\b/g, "1 stall").replace(/\b1 spaces\b/g, "1 space");
}

export function costRange(layout: LayoutCost, stalls?:number) {
  const values=stalls!=null && stalls>0 && stalls!==layout.stalls ?
    [screenLedger(layout.ledger,{stalls}).perCharge!,higherUpgradeCase(layout.ledger,{stalls}).perCharge!] : [layout.base.perCharge,layout.downside.perCharge];
  const low = Math.min(...values);
  const high = Math.max(...values);
  return amounts(low, 2) + "–" + amounts(high, 2);
}

/** The count displayed alongside a price comes from the case supplying that price. */
export function displayedFit(fit?:PipelineFit, c?:ChargingSummary, estimate:PreliminaryCost|undefined=c?.preliminary):PipelineFit|undefined {
  const preferred = headlineDecision(c?.decisionLayouts);
  if (preferred && estimate === c?.preliminary) {
    return {...fit, count:preferred.stalls, value:counted(preferred.stalls,"drawn stall","drawn stalls"),
      basis:"Preferred layout · Provisional field test · "+layoutLabel(preferred.stalls, preferred.title)+" · "+preferred.condition};
  }
  const working = c?.workingLayout;
  if (working && estimate === c?.preliminary) {
    if (working.status === "needs-review" && !working.drawingAvailable)
      return {value:"Drawing needs review", count:null, basis:working.reason};
    return {...fit, count:working.stalls, value:counted(working.stalls,"drawn stall","drawn stalls"),
      basis:working.status === "priced" ? workingLayoutBasis(working) : working.reason};
  }
  if (fit?.groundFit && c?.fitReview?.status !== "insufficient") {
    const review = fit.groundFit;
    return {...fit, value:groundFitLabel(review), basis:groundFitBasis(review), count:review.status === "hold" || review.status === "conditional" && review.high === 0 ? null : review.low};
  }
  if(c?.parcelGap && (!estimate || estimate===c.preliminary))return {value:"Parcel needed",count:null,basis:c.parcelGap.next};
  if (c?.fitReview) {
    const count = c.fitReview.count;
    return {count, value:c.fitReview.status === "insufficient" && count != null ? counted(count, "stall site-wide", "stalls site-wide") : "Stall count unverified", basis:c.fitReview.next};
  }
  if (fit?.photoRecommendationLimited) {
    const selected=c?.selected && !c.stale && c.selectedMix && fit.layouts?.find(layout=>layout.mixId===c.selectedMix &&
      layout.stalls===c.selectedStalls && (!layout.groundFit || layoutGroundBasis(layout)==="supported"));
    return selected ? {...fit,count:selected.stalls,value:counted(selected.stalls,"space","spaces"),basis:"Selected case · "+selected.condition} : fit;
  }
  const u=c?.utility;
  if(u && estimate===c?.preliminary)return {...fit,count:u.stalls,value:counted(u.stalls, u.assumed ? "assumed stall" : "stall", u.assumed ? "assumed stalls" : "stalls"),basis:u.condition};
  const lead=estimate && "layouts" in estimate ? estimate.layouts[0] : undefined;
  if(!lead && c?.selected && !c.stale && c.result.siteCost!=null && c.selectedStalls!=null)
    return {count:c.selectedStalls,value:counted(c.selectedStalls,"space","spaces"),basis:"Selected case · "+c.name+
      (fit ? " · System assessment: "+singularCount(fit.value) : "")};
  const conditional=lead && !lead.ledger?.hypothetical ? lead : fit?.layouts?.[0];
  if(fit?.count===0 && conditional && conditional.stalls>0)
    return {...fit,count:conditional.stalls,value:"Up to "+counted(conditional.stalls,"space","spaces"),basis:conditional.condition+" · "+fit.value+" inside outline"};
  if(lead && !lead.ledger?.hypothetical && fit)
    return {...fit,count:lead.stalls,value:counted(lead.stalls,"space","spaces"),basis:lead.condition};
  if (!fit || fit.count !== 1) return fit;
  const value = singularCount(fit.value);
  return value === fit.value ? fit : {...fit, value};
}

/** Summary links open the priced layout that supplied the headline. */
export function screenBasis(c?:ChargingSummary) {
  if(headlineDecision(c?.decisionLayouts) || c?.workingLayout)return "working";
  if (c?.groundPrices?.conditional && !c.grid) return "screen";
  if(c?.fitReview || c?.utility || c?.parcelGap || (c?.grid && (!c.selected || (c.preliminary && "reason" in c.preliminary))))return "utility";
  return c?.preliminary && "layouts" in c.preliminary ? "screen" : undefined;
}

export function displayedDepot(c:ChargingSummary) {
  const preferred = headlineDecision(c.decisionLayouts);
  if (preferred?.ledger?.proxy != null) return {amount:preferred.ledger.proxy,label:"Workbook depot proxy"};
  if(c.workingLayout)return {amount:c.workingLayout.benchmark,label:"Workbook depot proxy"};
  if(c.utility)return {amount:c.utility.target,label:"Workbook depot proxy"};
  const estimate=decisionEstimate(c.preliminary,c.decisionFootprint);
  const screen=screenBasis(c) && estimate && "layouts" in estimate ? estimate.layouts[0] : undefined;
  return screen ? {amount:screen.ledger?.proxy??c.screenDepot??null,label:"Workbook depot proxy"} :
    {amount:c.stale?null:c.result.depot,label:c.comparator==="local"?"Local depot":"Workbook depot proxy"};
}

export function preferredLayoutCost(preferred: NonNullable<ReturnType<typeof headlineDecision>>) {
  if (preferred.base == null) return {value:"Preferred layout needs review", amount:null, basis:preferred.condition};
  return {value:amounts(preferred.base,2), amount:preferred.base,
    basis:["Preferred layout", "Provisional field test", layoutLabel(preferred.stalls, preferred.title), preferred.condition].filter(Boolean).join(" · ")};
}

export function pipelineCost(charging?: ChargingSummary) {
  if (!charging) return { value: "No charging case", basis: "", amount: null };
  const preferred = headlineDecision(charging.decisionLayouts);
  if (preferred) return preferredLayoutCost(preferred);
  if (charging.workingLayout) return workingLayoutCost(charging.workingLayout);
  if(charging.parcelGap)return {value:"Parcel needed",basis:charging.parcelGap.next,amount:null};
  if (charging.fitReview && (charging.fitReview.status === "insufficient" || !charging.groundPrices?.conditional)) return {value:charging.fitReview.status === "insufficient" ? "Too little space" : "Stall count unverified", basis:charging.fitReview.next, amount:null};
  const u=charging.utility;
  if(u)return {value:amounts(u.price,2),amount:u.price,basis:[counted(u.stalls,"stall","stalls"),u.groundBasis === "conditional" ? "Conditional fit" : u.groundBasis === "supported" ? "Supported fit" : "",u.groundBasis === "conditional" ? "" : u.assumed?"Assumed footprint":u.qualifying?"At depot cost":u.target==null?"Depot benchmark needed":u.drawn?"Above depot cost":"Fit needs confirmation",u.basis].filter(Boolean).join(" · ")};
  if (charging.stale && !screenBasis(charging)) return { value: "Needs recalculation", basis: "Site inputs have changed", amount: null };
  const amount = charging.result.siteCost;
  if (!screenBasis(charging) && !charging.stale && amount != null && (charging.selected || !charging.preliminary)) {
    const scope = charging.energyScope === "excluded" ? " · excludes electricity" : charging.energyScope==="included" ? " · includes electricity" : "";
    return { value: amounts(amount, 2), basis: (charging.selected ? "Selected case" + (charging.selectedStalls != null ? " · " + counted(charging.selectedStalls, "stall", "stalls") : "") : "Planning estimate") + scope, amount };
  }
  const estimate=decisionEstimate(charging.preliminary,charging.decisionFootprint);
  if (estimate) {
    if ("layouts" in estimate) {
      const layout = estimate.layouts[0];
      return {value:costRange(layout), amount:layout.base.perCharge,
        basis:(layoutGroundBasis(layout) === "conditional" ? "Conditional fit · " : layout.ledger?.validation ? "Conditional estimate · " : charging.stale ? "System estimate · selected case needs recalculation · " : charging.decisionFootprint ? "Selected footprint · " : "Lowest base cost · ") + counted(layout.stalls, "space", "spaces") + " · " + layout.condition + (layout.ledger?.validation ? " · "+layout.ledger.priceBasis+" · "+layout.ledger.validation : "") + " · excludes electricity"};
    }
    return {value:"Not estimated", basis:estimate.reason, amount:null};
  }
  const missing = charging.result.missing?.[0];
  return { value: "Not calculated", basis: missing ? "Needed: " + missing : "Check site inputs and completed charges", amount: null };
}

export function workingLayoutBasis(working:WorkingLayout) {
  const fit = working.support === "supported" ? "Supported fit" : working.support === "conditional" ? "Conditional fit" : "Drawn fit";
  return ["Shared acquisition comparison", fit, working.condition].join(" · ");
}

export function workingLayoutCost(working:WorkingLayout) {
  if (working.status !== "priced" || working.baseCost == null)
    return {value:"Comparison needs review", amount:null, basis:working.reason};
  return {value:amounts(working.baseCost,2), amount:working.baseCost, basis:workingLayoutBasis(working)};
}

type PriceCaseContext = {
  model: "working"|"utility"|"workbook"|"saved"|"planning"|"offer";
  label: string;
  stalls: number|null;
  layout?: LayoutCost;
  parts: NonNullable<LayoutCost["parts"]>;
  workingLayout?: WorkingLayout;
};

/** Identify the ledger behind the displayed price. A site-wide fit or a similarly sized case cannot supply its footprint. */
export function pricedCaseContext(c?: ChargingSummary, purpose: "headline"|"offer" = "headline"): PriceCaseContext|undefined {
  if (!c || (purpose==="offer" ? !c.offerCase : pipelineCost(c).amount==null)) return;
  const priced = c.preliminary && "layouts" in c.preliminary ? c.preliminary.layouts : [];
  function context(model:PriceCaseContext["model"], label:string, stalls:number|null, layout?:LayoutCost): PriceCaseContext {
    const parts = layout?.parts;
    const complete = parts?.length && parts.every(p=>p.area.trim() && Number.isInteger(p.stalls) && p.stalls>0)
      && parts.reduce((sum,p)=>sum+p.stalls,0)===stalls && new Set(parts.map(p=>p.area)).size===parts.length;
    return {model,label,stalls,layout,parts:complete ? parts : []};
  }
  if (purpose==="offer") {
    const offer=c.offerCase!;
    if (c.workingLayout && offer.key==="working/"+c.workingLayout.mixId)
      return {model:"offer",label:"Working layout offer",stalls:offer.stalls,
        parts:c.workingLayout.parts,workingLayout:c.workingLayout};
    const row=/^(0|[1-9]\d*)$/.test(offer.key) ? priced[Number(offer.key)] : undefined;
    const exact=row?.stalls===offer.stalls && row.condition===offer.condition && row.ledger.inputs.price===offer.modeledPrice;
    return context("offer","Acquisition offer",offer.stalls,exact ? row : undefined);
  }
  const preferred = headlineDecision(c.decisionLayouts);
  // A preferred trial cannot inherit the saved mix’s footprint or field support.
  if (preferred) return context("working", "Preferred layout · Provisional field test", preferred.stalls);
  if (c.workingLayout) return {model:"working", label:"Shared acquisition comparison", stalls:c.workingLayout.stalls,
    parts:c.workingLayout.parts, workingLayout:c.workingLayout};
  if (c.utility) {
    const u=c.utility;
    const row=/^(0|[1-9]\d*)$/.test(u.key) ? priced[Number(u.key)] : undefined;
    const exact=row?.mixId && u.mix===row.mixId && row.stalls===u.stalls && row.ledger.terms===u.terms;
    return context("utility","Utility estimate",u.stalls,exact ? row : undefined);
  }
  const decision=decisionEstimate(c.preliminary,c.decisionFootprint);
  if (screenBasis(c) && decision && "layouts" in decision) {
    const layout=decision.layouts[0];
    return context("workbook","Workbook layout estimate",layout.stalls,layout);
  }
  if (c.selected && !c.stale) return context("saved","Saved operating case",c.selectedStalls ?? null);
  return context("planning","Operating model",null);
}

export function pricedCaseLabel(priced?: PriceCaseContext) {
  if (!priced) return "";
  const labels = [priced.label];
  if (priced.stalls!=null) labels.push(counted(priced.stalls,"charger stall","charger stalls"));
  if (priced.parts.length) labels.push(counted(priced.parts.length,"mapped operating area","mapped operating areas")+" ("+priced.parts.map(p=>p.area).join(", ")+")");
  const support=priced.workingLayout?.support ?? (priced.layout && layoutGroundBasis(priced.layout));
  if (support==="supported") labels.push("Field-supported layout");
  if (support==="conditional") labels.push("Conditional layout");
  if (priced.layout?.rights?.pending) labels.push("Use rights pending for "+counted(priced.layout.rights.pending,"stall","stalls"));
  return labels.join(" · ");
}
