import type { DealProps } from "../types";
import { headlineLayout } from "../charging/headlineLayout";
import { acquisitionPrice } from "../selection/acquisitionPrice";
import { newOption, newProposal, safeLink, type Quote } from "./proposal";
import type { Economics } from "./economics";

/** Seed a working copy from the relevant ledger. Never promote a screen to an offer. */
export function fromSite(deal: DealProps, date:string) {
  const summary=deal.charging;
  const picked=summary?.selectedMix;
  const estimate=summary?.preliminary;
  const working=summary?.workingLayout;
  const match=picked && estimate && "layouts" in estimate
    ? estimate.layouts.find(l=>l.mixId===picked && l.stalls===summary?.selectedStalls && l.ledger.terms===summary?.term):undefined;
  const layout=picked?match:headlineLayout(estimate,summary?.utility?.key,summary?.decisionFootprint);
  const ledger=summary?.stale?undefined: picked?match?.ledger:working?.ledger??layout?.ledger;
  const v=ledger?.inputs;
  const grid=summary?.utility;
  const same=!!grid && !!ledger && grid.stalls===v?.stalls && grid.terms===ledger.terms &&
    (grid.mix ? ledger.mixId===grid.mix : layout?.ledger===ledger && summary?.utility?.key!=null);
  const source:Partial<Economics>=v?{
    months:v.years*12,rate:v.rate,closing:v.closing,tax:v.tax,stalls:ledger?.hypothetical?null:v.stalls,
    posts:v.perPost>0?Math.ceil(v.stalls/v.perPost):null,postCost:v.postCost,fixed:v.fixed+v.insurance,
    ports:v.ports,perCharger:v.perCharger,unitBuild:v.unitBuild,conversion:ledger?.allocationNeeded?.includes("conversion")?null:v.conversion,
    upgrade:same?grid.central:v.upgrade,benchmark:same?grid.target:summary?.screenDepot??null,
    volume:v.volume,sessionsPerStall:v.referenceYears*v.referenceStalls>0?v.benchmark/v.referenceYears/v.referenceStalls:null,
    cash:ledger?.allocationNeeded?.includes("displaced")?null:ledger?.creditCash===false?Math.min(0,v.cash-v.displaced):v.cash-v.displaced
  }:{};
  const o=newOption(ledger?.terms==="lease"?"area-lease":"purchase",source);
  o.layout=ledger?.condition??summary?.fitReview?.next??"";
  if(!ledger?.hypothetical && ledger && (same?grid.drawn:working?.ledger===ledger&&working.drawingAvailable))o.fit="Drawn";
  if(ledger?.terms==="purchase")o.cashBasis=ledger.cashBasis;
  if(same){
    o.powerSource=grid.basis;
    o.stress.upgrade=grid.high;
    o.loadKw=grid.peak;
  }
  const p=newProposal(date,o);
  p.benchmarkBasis="Screening reference. Verify local cost, utilization, travel and tariff scope.";
  const facts=acquisitionPrice(deal).facts;
  if(o.base.structure==="purchase")o.quotes=facts.filter(f=>f.kind==="property").slice(0,10).map((f):Quote=>({
    scope:f.label,source:f.source||f.origin,amount:f.value,status:"Unverified",party:"",date:/^\d{4}-\d\d-\d\d$/.test(f.date??"")?f.date!:""
  }));
  p.links=facts.flatMap(f=>f.source&&safeLink(f.source)?[{label:f.label,url:f.source,image:false}]:[]).slice(0,10);
  return p;
}
