import type { DealProps } from "../types";
import { workingForExport } from "../charging/workingLayout";
import { headlineFootprint, higherUtilityCase, workingLayoutFootprint } from "../charging/calibration";
import { acquisitionPrice } from "../selection/acquisitionPrice";
import { newOption, newProposal, safeLink, type Quote } from "./proposal";
import type { Economics } from "./economics";

/** Only seed a new draft. Its opening price and authority always require separate inputs. */
export function fromSite(deal: DealProps, date:string) {
  const summary=deal.charging;
  const working=workingForExport(deal);
  // An independently priced working drawing takes precedence. A held drawing
  // cannot fall through to a cheaper screen, even if the mix ID matches.
  const current=working ? workingLayoutFootprint(working) :
    !summary || summary.stale ? undefined : headlineFootprint({...summary, decisionLayouts:undefined});
  const matchesSelection=!summary?.selectedMix || (current?.mixId===summary.selectedMix &&
    current.stalls===summary.selectedStalls && current.ledger.terms===summary.term);
  const head=working || matchesSelection ? current : undefined;
  const ledger=head?.ledger;
  const v=ledger?.inputs;
  const grid=head?.model==="utility" ? summary?.utility : undefined;
  const source:Partial<Economics>=v && head && ledger?{
    months:v.years*12,rate:v.rate,closing:v.closing,tax:v.tax,stalls:ledger.hypothetical?null:v.stalls,
    posts:v.perPost>0?Math.ceil(v.stalls/v.perPost):null,postCost:v.postCost,fixed:v.fixed+v.insurance,
    ports:v.ports,perCharger:v.perCharger,unitBuild:v.unitBuild,
    conversion:ledger.allocationNeeded?.includes("conversion") || (!working && ledger.conversionRecorded!==true) ? null : v.conversion,
    upgrade:head.upgrade,benchmark:working ? working.benchmark : grid ? grid.target : ledger.proxy??summary?.screenDepot??null,
    volume:v.volume,sessionsPerStall:v.referenceYears*v.referenceStalls>0?v.benchmark/v.referenceYears/v.referenceStalls:null,
    cash:ledger.allocationNeeded?.includes("displaced")?null:ledger.creditCash===false?Math.min(0,v.cash-v.displaced):v.cash-v.displaced
  }:{};
  const o=newOption(ledger?.terms==="lease"?"area-lease":"purchase",source);
  o.layout=head?.condition??working?.reason??summary?.fitReview?.next??"";
  if(ledger && !ledger.hypothetical && (working?.drawingAvailable || grid?.drawn))o.fit="Drawn";
  if(ledger?.terms==="purchase")o.cashBasis=ledger.cashBasis;
  if(head){
    const sourceLabel=working ? ["Filed acquisition layout",working.mixId,
      working.layoutRevision && "Drawing "+working.layoutRevision,working.asOf].filter(Boolean).join(" · ") : "Workbook";
    o.powerSource=grid?.basis ?? sourceLabel + " · " + higherUtilityCase(head,null).label;
    o.stress.upgrade=head.higherUpgrade;
    o.loadKw=grid?.peak??null;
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
