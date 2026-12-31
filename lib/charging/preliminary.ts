import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import { costPerCompletedCharge } from "./costPerCharge";
import { priceableLayouts } from "./groundPrices";
import { spaceRequest } from "./fitEvidence";
import { acquisitionPrice } from "../selection/acquisitionPrice";
import { planningPriceCases, type PlanningPrice } from "./planningInputs";
import type { DealProps } from "../types";
import type { PurchaseAssumptions } from "../purchaseReview";
import type { ChargingFootprint } from "../spaces/pipelineFit";
import { illustrativeConversion, siteWorkAssumption, utilityPair, type LedgerBasis } from "./screenLedger";
import { type Inputs } from "./model";

export type RangeCase = { sessions: number; upgrade: number; annualCost: number; perCharge: number };
export type LayoutCost = ChargingFootprint & {
  ledger: LedgerBasis; base: RangeCase; downside: RangeCase; build: number; layoutCash?:number; staffing: number; upkeep: number;
};
export type PreliminaryCost = { reason: string; disputedPrice?:boolean } | {
  layouts: LayoutCost[]; space: string; price: number; terms: "purchase" | "lease"; priceBasis: string;
  cash: number; cashBasis: string; years: number; closing: number; capital: number; tax: number;
};

export type ListAssumptions = {
  assumeFit?:boolean; stalls: number; volume: number; upgrade?: number; unitBuild?: number; attendant?: number; creditCash: boolean;
};
export const defaultListAssumptions: ListAssumptions = { assumeFit:false, stalls: 6, volume: 100, creditCash: true };

export type ScreenTenure = Pick<Inputs, "rights" | "terms"> & {values: Pick<Inputs["values"], "rent">};
type Trial = {assumptions: ListAssumptions; hypothetical: boolean};

function displayOrder(a:LayoutCost,b:LayoutCost) {
  return Number(layoutGroundBasis(a) === "conditional") - Number(layoutGroundBasis(b) === "conditional") || a.base.perCharge - b.base.perCharge;
}

function costCase(d: DealProps, a?: PurchaseAssumptions, selected?: ScreenTenure,
  trial?: Trial, planning?: PlanningPrice): PreliminaryCost {
  const option = d.opportunityReview?.primary;
  if (d.kind === "land" || option?.disposition === "Outside mandate") return { reason: "Outside the current charging acquisition scope" };
  if (["Dropped","Off-market prospect","Archive listing"].includes(option?.disposition ?? "") || d.stage_group === "dropped" || /^dropped\b/i.test(d.stage ?? "")) return {reason:"No active acquisition offering"};
  if (!planning && (d.listing_removed || option?.disposition === "Watch availability")) {
    return { reason: "Confirm the property is available and obtain current terms" };
  }
  const layouts = planning?.layouts ?? priceableLayouts(d);
  if (!layouts.length) return {reason:spaceRequest(d)};
  if (selected?.rights === "unavailable") return { reason: "Charging rights are unavailable for the selected case" };
  if (!planning && d.chargingHold && /seller availability/i.test(d.chargingHold)) return { reason: d.chargingHold };
  const lease = option?.route === "Operating lease" || selected?.terms === "lease";
  if (["Host agreement", "Fleet service", "Service premises"].includes(option?.route ?? "")) {
    return { reason: "Charging access and commercial terms are needed for this service offer" };
  }
  const research = d.selectionResearch;
  const w = d.purchase?.inputs;
  const prices = acquisitionPrice(d);
  const offer = prices.primary;
  const explicitTerms = prices.facts.some(f => f.origin === "planning");
  const wholeProperty = d.asking_price_scope && d.asking_price_as_of ? d.asking_price_scope === "property"
    : research ? research.basis === "Public whole-property ask" ||
    (research.basis === "Workbook asking price" && /real estate included/i.test(research.scope)) : /^yes$/i.test(w?.ownership ?? "");
  // A filed sensitivity can have explicit test terms while the actual offer still needs confirmation.
  const filedDrawings = (d.chargingSpace?.layouts ?? []).filter(l=>l.parcel && !l.system && !l.retainedAreas?.length);
  // The legacy coverage ledger identifies a filed drawing only by its stall count.
  const identified = filedDrawings.filter(l=>!filedDrawings.some(other=>other!==l && other.stalls===l.stalls));
  const matchedCases = identified.map(l=>
    d.opportunityReview?.coverage?.cases.find(c=>c.stalls===l.stalls && c.price!=null && c.base!=null));
  const sharedTerms = matchedCases[0];
  const parcelTerms = !lease && option?.route?.includes("acquisition") && sharedTerms &&
    matchedCases.every(c=>c?.price===sharedTerms.price && c?.cash===sharedTerms.cash) ? sharedTerms : undefined;
  const filed = parcelTerms;
  const price = planning?.value ?? filed?.price ?? (lease ? selected?.terms === "lease" && selected.rights === "controlled" ? selected.values.rent : null
    : wholeProperty ? prices.comparable : null);
  if (!planning && !lease && explicitTerms) return {reason:"Use the reviewed purchase terms for this offering"};
  if (!planning && filed?.price != null && prices.comparable != null && Math.abs(prices.comparable - filed.price) > 1) return {reason:"Reconcile the filed test price and current property terms"};
  if (!planning && !lease && prices.conflict) {
    return {reason:"Reconcile the two asking prices and confirm which assets are included"};
  }
  if (price == null || !Number.isFinite(price) || price <= 0) return { reason: lease
    ? "Confirm monthly rent and rights to use the spaces for charging" : "Confirm a current purchase price that includes the property" };

  const fit = d.chargingSpace;
  const c = a?.charging;
  if (!a || !c || !(a.horizon && a.horizon > 0 && a.demand && a.demand > 0 && c.charges && c.charges > 0 &&
    c.ports && c.ports > 0 && c.perPost && c.perPost > 0) || a.capital == null || a.closing == null ||
    c.attendant == null || c.unitBuild == null || c.upgrade == null || c.fixed == null || c.insurance == null ||
    c.perCharger == null || c.tax == null) return {reason:"The workbook charging and cost assumptions are incomplete"};

  // Use retained business cash only for an operating purchase. A missing figure earns no credit.
  const operatingPurchase = !lease && option?.route !== "Property only" && !/^no$/i.test(w?.open ?? "");
  const retained = operatingPurchase ? w?.cash : null;
  const lossProxy = planning && operatingPurchase && retained == null && w?.normalized != null && w.normalized<0 ? w.normalized : undefined;
  const credited = planning ? Math.min(0, retained ?? lossProxy ?? 0) : filed && option?.route !== "Property only" && !/^no$/i.test(w?.open ?? "") ? filed.cash : retained;
  // Removing credit for positive earnings must preserve any operating loss.
  const cash = trial?.assumptions.creditCash === false ? Math.min(0, credited ?? 0) : credited ?? 0;
  const upgrade = trial?.assumptions.upgrade ?? c.upgrade;
  const terms=lease ? "lease" : "purchase";
  const priceBasis=planning?.label ?? (filed ? "Filed test price · confirm the offering" : lease ? "Selected charging lease" : offer?.label || "Workbook property ask");
  const cashBasis=lossProxy!=null ? "Negative normalized EBITDA used as a proxy until operating cash is verified" : planning ? (credited && credited<0 ? "Recorded operating loss included" : "No positive business income credited pending validation") : trial?.assumptions.creditCash===false && (credited??0)>0 ? "Credit removed in list trial" : credited==null ? "No business income credited" : filed ? "Retained cash in filed test" : "Workbook retained annual cash";
  const space=fit?.value ?? "unmeasured";
  const costed: LayoutCost[] = [];
  for (const layout of layouts) {
    if (layout.accessConflict || layoutGroundBasis(layout) === "hold") continue;
    // A generated layout needs independent property terms, even if it fits the same stall count.
    const needsPropertyTerms = !!(filed && !planning && !identified.includes(layout));
    if (needsPropertyTerms && (!wholeProperty || prices.comparable == null || prices.comparable <= 0)) continue;
    const layoutPrice = needsPropertyTerms ? prices.comparable! : price;
    const businessCash = needsPropertyTerms ? retained : credited;
    const layoutCashBasis = needsPropertyTerms ? (retained == null ? "No business income credited" : "Workbook retained annual cash") : cashBasis;
    const incomeUnverified=layout.operatingConversion && layout.lostAnnualCash==null && (businessCash??0)>0;
    const layoutIncome=incomeUnverified ? 0 : businessCash??0;
    const assumedWork = layout.conversionCost == null;
    const validation = [planning?.validation, assumedWork ? siteWorkAssumption : undefined].filter(Boolean).join(" · ");
    const ledger:LedgerBasis = {
      mixId:layout.mixId, componentIds:layout.componentIds, areaKinds:layout.areaKinds, terms, siteDrivers:true, withheldOperatingCash:incomeUnverified?businessCash??undefined:undefined, parts:layout.parts, rightsByArea:layout.rightsByArea, businessType:d.business_type, creditCash:trial?.assumptions.creditCash, condition:layout.condition, space:layout.system ? layout.stalls+" assessed stalls" : space, priceBasis:needsPropertyTerms ? offer?.label || "Workbook property ask" : priceBasis, cashBasis:incomeUnverified ? "Positive business income excluded until conversion losses are quantified" : layoutCashBasis, hypothetical:false,
      ...(validation ? {validation} : {}),
      ...(assumedWork ? {termsValidation:planning?.validation ?? null} : {}),
      parcel:layout.parcel, conversionRecorded:layout.conversionCost!=null, displacedRecorded:layout.lostAnnualCash!=null,
      workbookDefaults:trial ? {volume:100,unitBuild:c.unitBuild,postCost:c.attendant,upgrade:c.upgrade,cash:businessCash??0} : undefined,
      source:planning ? planning.source : lease || (filed && !needsPropertyTerms) ? null : offer?.source, date:planning ? planning.date : lease || (filed && !needsPropertyTerms) ? null : offer?.date,
      proxy:a.hub!=null ? costPerCompletedCharge(a.hub, c.charges) : null,
      inputs:{stalls:layout.stalls, volume:100, benchmark:c.charges, referenceYears:a.horizon, referenceStalls:a.demand,
        price:layoutPrice, years:a.horizon, rate:a.capital*100, closing:a.closing*100, unitBuild:trial?.assumptions.unitBuild??c.unitBuild, upgrade,
        tax:c.tax*100, postCost:trial?.assumptions.attendant??c.attendant, perPost:c.perPost, fixed:c.fixed, insurance:c.insurance,
        ports:c.ports, perCharger:c.perCharger, cash:layoutIncome, conversion:layout.conversionCost ?? illustrativeConversion, displaced:lease?0:layout.lostAnnualCash??0},
    };
    const {base,high:downside}=utilityPair(ledger,null);
    if(!Number.isFinite(base.perCharge) || !Number.isFinite(downside.perCharge)) continue;
    const range=(r:typeof base):RangeCase=>({sessions:r.sessions,upgrade:r.upgrade,annualCost:r.annualCost,perCharge:r.perCharge!});
    costed.push({...layout, ...(layout.parcel?{layoutCash:-base.costs.cash-base.costs.displaced}:{}), ledger, build:base.build, staffing:base.costs.staffing, upkeep:base.costs.upkeep,
      base:range(base), downside:range(downside)});
  }
  if (!costed.length) return {reason:"No completed charges in this layout"};
  costed.sort(displayOrder);
  return {layouts:costed, space, price, terms, priceBasis, cash, cashBasis,
    years:a.horizon, capital:a.capital, closing:a.closing, tax:c.tax};
}

/** Use the same ledger defaults as other measured purchase scenarios. Commercial terms
 * can be filed for an exact footprint before a supported underwriting case exists. */
export function filedPurchaseLedger(site: DealProps, assumptions: PurchaseAssumptions | undefined, price: PlanningPrice) {
  const estimate = costCase(site, assumptions, undefined, undefined, price);
  return "reason" in estimate ? estimate : {ledger: estimate.layouts[0].ledger};
}

export function preliminaryCost(d:DealProps, a?:PurchaseAssumptions, selected?:ScreenTenure, trial?:Trial):PreliminaryCost {
  // A numeric workbook ask can survive a dispute. Do this before the fallback
  // that would otherwise turn that same quote into a new planning scenario.
  if (d.purchase?.inputs.priceProblem && selected?.terms!=="lease" &&
      d.opportunityReview?.primary.route!=="Operating lease" &&
      !d.opportunityReview?.planningInputs?.some(f=>f.kind==="Price" && f.value>0)) {
    return {disputedPrice:true,reason:"Confirm the disputed price and the property included before comparing purchase costs."};
  }
  const original=costCase(d,a,selected,trial);
  if ("layouts" in original) return original;
  const offers = planningPriceCases(d,selected).flatMap(planning => {
    const estimate = costCase(d,a,selected,trial,planning);
    return "layouts" in estimate ? [estimate] : [];
  });
  if (!offers.length) return original;
  // Keep the purchase terms and evidence of the winning price scenario with its layout.
  offers.sort((a,b) => displayOrder(a.layouts[0],b.layouts[0]));
  return {...offers[0], layouts:offers.flatMap(offer => offer.layouts).sort(displayOrder)};
}
