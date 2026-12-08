import { layoutGroundBasis } from "../spaces/groundFitDisplay";
import originalPlanningRates from "../../config/utility-planning-v1.json";
import { mapPower } from "../mapPower";
import { annualCostWithUpgrade, annualRecovery, costPerCompletedCharge } from "./costPerCharge";
import type { DealProps, SiteProps } from "../types";
import type { PreliminaryCost } from "./preliminary";

// Earlier saved trials used these exact rates without storing them in their snapshots.
export const legacyUtilityRates = originalPlanningRates;
export const currentUtilityRates = originalPlanningRates;
export type UtilityRates = typeof originalPlanningRates;

export const profiles = {"Managed 15%":170, "Unmanaged":200, "Managed 10%":180, "Managed 20%":160, "Ledger 171":171} as const;
export type Profile = keyof typeof profiles;
export type CostEvidence = {status:"assumed"|"quoted"|"measured"; source?:string; date?:string};
export type LayoutTrial = {
  controlsEvidence?:CostEvidence; conversionEvidence?:CostEvidence; lostEvidence?:CostEvidence;
  profile?:Profile; cap?:number; controls?:number; fees?:number; conversion?:number; lost?:number;
  method?:"quote"|"route"; minKW?:number; maxKW?:number; source?:string; date?:string; scope?:string;
  quoteLow?:number; quoteHigh?:number; overhead?:number; underground?:number; equipmentLow?:number; equipmentHigh?:number;
  share?:number; credit?:number; otherLow?:number; otherHigh?:number;
};
export type UtilityTrial = {profile:Profile; spare?:number; spareSource?:string; spareDate?:string;
  controls?:number; fees?:number; controlsEvidence?:CostEvidence; overrides:Record<string,LayoutTrial>};
export const defaultUtilityTrial:UtilityTrial = {profile:"Managed 15%", overrides:{}};

export function utilityEvidence(deal:DealProps, linked?:SiteProps) {
  const power=mapPower(deal,linked);
  const known=power.service.find(s=>s.available!=null && s.date && !power.differing);
  const conflict=(key:"frontage"|"nearby"|"horizon")=>new Set(power.street.map(s=>s[key]).filter(v=>v!=null && v!=="")).size>1;
  return {power,utility:linked?.serving_utility || "", spare:known?.available!=null?known.available*1000:null,
    frontage:power.street.find(s=>s.frontage!=null)?.frontage??null, nearby:power.street.find(s=>s.nearby!=null)?.nearby??null,
    conflict:conflict("frontage") || conflict("nearby") || conflict("horizon")};
}
export type UtilityEvidence=ReturnType<typeof utilityEvidence>;
export function utilityLayouts(estimate?:PreliminaryCost) {
  if (!estimate || !("layouts" in estimate)) return [];
  return estimate.layouts.map((layout,index)=>{
    const {ledger,base}=layout, v=ledger.inputs;
    const groundBasis = layoutGroundBasis(layout);
    const drawn=!!(layout.mixId || layout.parcel) && !ledger.hypothetical;
    const recovery=annualRecovery(v.rate/100,v.years);
    const annualFactor=recovery+v.tax/100;
    return {key:String(index), ...(groundBasis ? {groundBasis} : {}), mix:layout.mixId, name:layout.condition.split(". ")[0], condition:layout.condition,
      areas:layout.parts?.map(p=>p.stalls+" × "+p.area).join(" + "), drawn, assumed:!!ledger.hypothetical,
      stalls:layout.stalls, terms:ledger.terms, price:v.price, priceBasis:ledger.priceBasis, priceSource:ledger.source, priceDate:ledger.date,
      validation:ledger.validation, cashBasis:ledger.cashBasis, target:ledger.proxy??null, sessions:base.sessions, annualFactor, purchaseFactor:recovery*(1+v.closing/100),
      annualWithoutUtility:base.annualCost-base.upgrade*annualFactor};
  });
}
type CurrentUtilityLayout=ReturnType<typeof utilityLayouts>[number];
// Earlier immutable utility snapshots do not contain the purchase carrying cost.
export type UtilityLayout=Omit<CurrentUtilityLayout,"purchaseFactor"> & {purchaseFactor?:number};
type Grid = Pick<UtilityEvidence,"spare"|"frontage"|"nearby"|"conflict">;
const finite=(n:unknown):n is number=>typeof n==="number" && Number.isFinite(n) && n>=0;
const ordered=(low?:number,high?:number)=>finite(low) && finite(high) && high>=low;

/** Service allowances and evidence apply to the requested load. */
export function serviceAllowance(stalls:number, grid:Grid, trial:UtilityTrial=defaultUtilityTrial,
  t:LayoutTrial={}, rates:UtilityRates=currentUtilityRates) {
  const profile=t.profile??trial.profile;
  const peak=t.cap??stalls*profiles[profile];
  const managed=t.cap!=null || profile!=="Unmanaged";
  const spare=finite(trial.spare) && trial.spareSource?.trim() && trial.spareDate ? trial.spare:grid.spare;
  const extra=Math.max(0,peak-(spare??0));
  const feeder=grid.conflict?"Conflicting records":grid.frontage!=null && grid.frontage*1000>=extra?"Frontage indicated":
    grid.nearby!=null && grid.nearby*1000>=extra?"Nearby indicated":
    grid.frontage!=null && grid.nearby!=null?"Both below request":"Incomplete forecast";
  const scoped=!!(t.source?.trim() && t.date && t.scope?.trim() && ordered(t.minKW,t.maxKW) && peak>=t.minKW! && peak<=t.maxKW!);
  const large=peak>rates.largeServiceThresholdKW || feeder==="Both below request";
  let basis=large?"Larger-service estimate":"Small-service estimate";
  let {low, high}=large ? rates.largeServiceUSD : rates.smallServiceUSD;
  let applied=false;
  if(spare!=null && extra===0) {basis="Existing service";low=0;high=0;}
  if(scoped && t.method==="quote" && ordered(t.quoteLow,t.quoteHigh)) {
    basis="Written net quote";low=t.quoteLow!;high=t.quoteHigh!;applied=true;
  } else if(scoped && t.method==="route" && finite(t.overhead) && finite(t.underground) &&
    ordered(t.equipmentLow,t.equipmentHigh) && finite(t.share) && t.share<=100 && ordered(t.otherLow,t.otherHigh)) {
    const route=(oh:number,ug:number,equipment:number,other:number)=>
      Math.max(0,(t.overhead!*oh+t.underground!*ug+equipment)*t.share!/100-(t.credit??0))+other;
    basis="Routed estimate";
    low=route(rates.overheadUSDPerFoot.low,rates.undergroundUSDPerFoot.low,t.equipmentLow!,t.otherLow!);
    high=route(rates.overheadUSDPerFoot.high,rates.undergroundUSDPerFoot.high,t.equipmentHigh!,t.otherHigh!);
    applied=true;
  }
  return {profile,peak,managed,spare,extra,feeder,basis,low,central:(low+high)/2,high,evidenceSkipped:!!t.method && !applied};
}

export function priceLayout(layout:UtilityLayout,grid:Grid,trial:UtilityTrial,rates:UtilityRates=currentUtilityRates) {
  const t=trial.overrides[layout.key]??{};
  const {profile,peak,managed,spare,extra,feeder,basis,low,central,high,evidenceSkipped}=serviceAllowance(layout.stalls,grid,trial,t,rates);
  const controls=managed?(t.controls??trial.controls??0):0, fees=managed?(t.fees??trial.fees??0):0;
  const fixed=layout.annualWithoutUtility+(controls+(t.conversion??0))*layout.annualFactor+fees+(t.lost??0);
  const price = (upgrade: number) =>
    costPerCompletedCharge(annualCostWithUpgrade(fixed, upgrade, layout.annualFactor), layout.sessions);
  const annualBudget=layout.target==null?null:layout.target*layout.sessions-fixed;
  return {layout,profile,peak,extra,spare,feeder,basis,low,central,high,controls,fees,annualBeforeUtility:fixed,
    priceCentral:price(central),priceHigh:price(high),priceFree:price(0),
    ceiling:annualBudget==null || layout.annualFactor<=0?null:annualBudget/layout.annualFactor,
    remaining:annualBudget==null?null:annualBudget-high*layout.annualFactor,
    evidenceSkipped};
}
export type PricedLayout=ReturnType<typeof priceLayout>;
export function compareUtility(layouts:UtilityLayout[],grid:Grid,trial=defaultUtilityTrial,rates:UtilityRates=currentUtilityRates) {
  return utilityWinners(layouts.map(l=>priceLayout(l,grid,trial,rates)));
}

export function utilityWinners(rows: PricedLayout[]) {
  function winner(field:"priceCentral"|"priceHigh") {
    return rows.filter(r=>r.layout.drawn && r.layout.groundBasis !== "conditional" && r.layout.groundBasis !== "hold" && r.layout.target!=null && r[field]<=r.layout.target)
      .sort((a,b)=>b.layout.stalls-a.layout.stalls || a[field]-b[field])[0];
  }
  const central=winner("priceCentral"), higher=winner("priceHigh");
  const available=rows.filter(row=>row.layout.groundBasis !== "hold");
  const reference=central??available.sort((a,b)=>Number(a.layout.groundBasis === "conditional")-Number(b.layout.groundBasis === "conditional") || a.priceCentral-b.priceCentral)[0];
  return {rows,central,higher,reference};
}
export function utilityHeadline(estimate:PreliminaryCost,evidence:UtilityEvidence,
  comparison=compareUtility(utilityLayouts(estimate),evidence)) {
  const {central,higher,reference:r}=comparison;
  if(!r) return undefined;
  return {stalls:r.layout.stalls,qualifying:central?.layout.stalls??0,higherQualifying:higher?.layout.stalls??0,
    key:r.layout.key,...(r.layout.mix ? {mix:r.layout.mix} : {}),terms:r.layout.terms,assumed:r.layout.assumed,drawn:r.layout.drawn,
    ...(r.layout.groundBasis ? {groundBasis:r.layout.groundBasis} : {}), conditional:!!r.layout.validation || r.layout.groundBasis === "conditional",
    target:r.layout.target,price:r.priceCentral,highPrice:r.priceHigh,central:r.central,high:r.high,peak:r.peak,
    basis:r.basis,condition:r.layout.name};
}
export type UtilityHeadline=NonNullable<ReturnType<typeof utilityHeadline>>;
export function parcelGap(site:DealProps,estimate:PreliminaryCost) {
  const coverage=site.opportunityReview?.coverage;
  if(!("reason" in estimate) || !site.opportunityReview || site.chargingSpace?.count===0 ||
    /unavailable|verified site-wide|outside|service offer/i.test(estimate.reason)) return undefined;
  const location=[site.address,site.opportunityReview.name,site.opportunityReview.primary.rationale,site.chargingSpace?.basis,coverage?.countyStatus,coverage?.county].filter(Boolean).join(" ");
  if(!/address to come|address (?:is )?(?:withheld|needed|unknown|unconfirmed)|needs (?:an? )?(?:address|parcel)|without a confirmed (?:street )?address|parcel (?:needed|unknown|cannot be identified)|no (?:confirmed|verified) (?:address|parcel)|unlocated|withheld.*address/i.test(location)) return undefined;
  return {reason:"Address or parcel needed", detail:site.chargingSpace?.basis, next:site.opportunityReview.primary.next};
}
