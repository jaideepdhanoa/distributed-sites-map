import { groundPrices, type GroundPrices } from "./groundPrices";
import { costPerCompletedCharge } from "./costPerCharge";
import { caseWithSpaceEvidence, pricingFitReview, type FitReview } from "./fitEvidence";
import { headlineLayout, type DecisionFootprint } from "./headlineLayout";
import { acquisitionPrice } from "../selection/acquisitionPrice";
import { acquisitionOffer, workingOffer, workbookOfferRows, type AcquisitionOfferCase } from "./acquisitionOffer";
import { compareUtility, utilityLayouts, utilityEvidence, utilityHeadline, utilityWinners, parcelGap, type UtilityEvidence, type UtilityHeadline } from "./utility";
import type { SiteProps } from "../types";
import { preliminaryCost, type PreliminaryCost, type ScreenTenure } from "./preliminary";
import type { PurchaseAssumptions } from "../purchaseReview";
import { displayedDepot, pipelineCost, pricedCaseContext, pricedCaseLabel } from "./pipelineCost";
import { siteMerit,type Merit } from "./merit";
import { paidScreen } from "./reference";
import type { DealProps } from "../types";
import { amounts,calculate,initialCase,modelVersion,type Result,type SavedCase } from "./model";
import { resolveWorkingLayout, type WorkingLayout } from "./workingLayout";
import type { DecisionLayouts } from "./decisionLayouts";

export type ChargingSummary = {decisionLayouts?:DecisionLayouts;workingLayout?:WorkingLayout;decisionFootprint?:DecisionFootprint;groundPrices?:GroundPrices;fitReview?:FitReview;offerCase?:AcquisitionOfferCase; utility?:UtilityHeadline; grid?:UtilityEvidence; parcelGap?:ReturnType<typeof parcelGap>;selectedMix?:string;selectedSiteCost?:number|null;selectedStalls?:number|null;screenTenure?:ScreenTenure;screenAssumptions?: PurchaseAssumptions;preliminary?: PreliminaryCost;energyScope?:ReturnType<typeof initialCase>["energyScope"];merit:Merit;screen:ReturnType<typeof paidScreen>;screenDepot:number|null;name:string;sourceRevision:string;stale:boolean;result:Result;selected:string|null;term:"purchase"|"lease";comparator:"workbook"|"local"};
export function summarize(deal:DealProps,sourceRevision:string,active?:SavedCase, assumptions: PurchaseAssumptions | undefined = deal.purchase?.assumptions, linked?:SiteProps):ChargingSummary {
  const stale=!!active && (active.sourceRevision!==sourceRevision || active.model!==modelVersion);
  const fitReview = deal.kind === "pipeline" && !/dropped|off[ -]?market/i.test(deal.stage ?? "") && !["Dropped","Outside mandate","Off-market prospect","Archive listing","Service diligence"].includes(deal.opportunityReview?.primary.disposition ?? "") ? pricingFitReview(deal, stale ? undefined : active?.inputs) : undefined;
  const canModelConditional = fitReview?.status === "unmeasured" && (deal.chargingSpace?.groundFit?.status === "conditional" || deal.chargingSpace?.photoRecommendationLimited);
  const preliminary = fitReview && !canModelConditional
    ? {reason:fitReview.next}
    : preliminaryCost(deal,assumptions,stale ? undefined : active?.inputs);
  const acquisition=deal.opportunityReview && ["Operating acquisition","Offered acquisition","Property only","Site lead"].includes(deal.opportunityReview.primary.route);
  const grid=acquisition?utilityEvidence(deal,linked):undefined;
  const comparison=grid ? compareUtility(utilityLayouts(preliminary),grid) : undefined;
  // Unselected alternative footprints stay available in the scenario comparison.
  // They cannot supply a site-wide headline or offer while the recommended footprint needs verification.
  const needsFootprintSelection=fitReview?.status==="unmeasured" && deal.chargingSpace?.photoRecommendationLimited;
  const picked=active?.inputs;
  const decisionFootprint = !stale && !fitReview && deal.chargingSpace?.photoRecommendationLimited &&
    picked?.mixId && picked.values.stalls != null ? {mixId:picked.mixId, stalls:picked.values.stalls, terms:picked.terms} : undefined;
  const matchesDecision = ({layout}: {layout:{mix?:string; stalls:number; terms:string}}) => !decisionFootprint ||
    (layout.mix===decisionFootprint.mixId && layout.stalls===decisionFootprint.stalls && layout.terms===decisionFootprint.terms);
  const headline = decisionFootprint && comparison ? utilityWinners(comparison.rows.filter(matchesDecision)) : comparison;
  const utility=grid && headline && !needsFootprintSelection ? utilityHeadline(preliminary,grid,headline) : undefined;
  const ask=acquisitionPrice(deal).comparable;
  const workingLayout = resolveWorkingLayout(deal, assumptions, fitReview, stale ? undefined : active?.inputs.rights);
  const offerCase=fitReview ? undefined : workingLayout ? workingOffer(workingLayout,ask) :
    acquisitionOffer(headline?.rows ?? workbookOfferRows(preliminary).filter(matchesDecision),ask);
  const inputs=active?.inputs ?? initialCase(deal,headlineLayout(preliminary,utility?.key));
  const a=deal.purchase?.assumptions;
  const screenDepot = a?.hub && a.charging?.charges ? costPerCompletedCharge(a.hub, a.charging.charges) : null;
  const screen=fitReview ? [] : paidScreen(deal);
  const fit=inputs.values.stalls;
  const supported=screen.filter(s=>fit!=null && s.stalls<=fit).sort((a,b)=>b.stalls-a.stalls)[0];
  const pricedInputs = fitReview ? {...inputs,values:{...inputs.values,stalls:null}} :
    active || deal.chargingSpace?.groundFit || deal.chargingSpace?.photoRecommendationLimited ? caseWithSpaceEvidence(deal,inputs) : inputs;
  const merit=siteMerit(deal,pricedInputs,!!active,stale,!!supported && supported.downside>=0);
  if (fitReview?.status === "insufficient") {
    merit.action="Suggest drop"; merit.order=7; merit.next=fitReview.next;
  } else if (fitReview && merit.action==="Evidence needed") {
    merit.next=fitReview.next;
  }
  const workingResult = pricedInputs === inputs && active ? active.result : calculate(pricedInputs);
  const result = fitReview ? {...workingResult,decision:fitReview.status === "insufficient" ? "Suggest drop" as const : "Evidence needed" as const,next:fitReview.next} : workingResult;
  return {workingLayout,decisionFootprint,groundPrices:groundPrices(deal.chargingSpace,preliminary,comparison?.rows),fitReview,grid,utility,offerCase,parcelGap:acquisition?parcelGap(deal,preliminary):undefined,selectedMix:active?.inputs.mixId,selectedSiteCost:active?.result.siteCost,selectedStalls:active?.inputs.values.stalls,screenTenure:active && !stale ? {rights:inputs.rights, terms:inputs.terms, values:{rent:inputs.values.rent}} : undefined,screenAssumptions:deal.purchase ? undefined : assumptions,preliminary,energyScope:inputs.energyScope,merit,screen,screenDepot,name:active?.name??"Moove staffed · planning",sourceRevision,selected:active?active.id+":"+active.revision:null,
    stale,result,term:inputs.terms,comparator:inputs.comparator};
}
export function filedScreenLabel(screen:ReturnType<typeof paidScreen>) {
  if(!screen.length)return "";
  const first=[...screen].sort((a,b)=>a.stalls-b.stalls).find(c=>c.downside>=0);
  return first?"Paid Moove coverage reaches depot parity in the filed downside at "+first.stalls+" hypothetical stalls. Confirm a usable footprint.":"Every filed stall count exceeds depot cost under the paid Moove downside.";
}
export function chargingRows(d:DealProps) {
  const c=d.charging;
  if(!c)return [];
  const r=c.result;
  const cost=pipelineCost(c),depot=displayedDepot(c);
  const values=[
    ["Dispatch pool",c.merit.network?.pool??"Unknown"],["Charging decision",c.merit.action],["Working gap per charge",amounts(r.difference,2)],["Downside gap per charge",amounts(c.merit.downsideGap,2)],["Downside network value",amounts(c.merit.netValue)],["Downside offer ceiling",amounts(c.merit.downsideCeiling)+(c.term==="lease"?" / month":"")],["First-year cash",amounts(r.yearOne)],["Opening window",r.opening||"Unknown"],
    ["Peak charges per shift",r.peakSessions?.toString()??"Unknown"],
    ["Parity offer ceiling",amounts(r.offer)+(c.term==="lease"?" / month":"")],["Charging next check",c.merit.next],
  ];
  const basis=(c.stale ? "Saved operating assumptions, recalculation needed" : c.selected ? "Saved operating case" : "Detailed operating model")+" · "+c.name+(c.selectedStalls!=null ? " · "+c.selectedStalls+" stalls" : "")+" · "+(c.comparator==="workbook"?"Workbook proxy":"Local depot");
  return [{label:"Site cost per charge",value:cost.value,key:cost.amount,basis:[pricedCaseLabel(pricedCaseContext(c)),cost.basis].filter(Boolean).join(" · ")}, {label:"Depot cost per charge",value:amounts(depot.amount,2),key:depot.amount,basis:depot.label}, ...values.map(([label,value])=>({label,value,key:value,basis}))];
}
export const chargingLabels=["Charging decision","Working gap per charge","Dispatch pool","Marginal value in comparison","Downside gap per charge","Downside network value","Downside offer ceiling","First-year cash","Opening window","Site cost per charge","Depot cost per charge","Peak charges per shift","Parity offer ceiling","Charging next check"];
