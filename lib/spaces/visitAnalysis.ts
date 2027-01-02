import { inspectionIndex, type InspectionArea } from "./inspectionAreas";
import type { RouteTrial, VisitStudy } from "./assessmentLoad";
import { assessedCases, layoutRights } from "./assessedMix";
import { containsPolygon, sketchCase, type ParcelCase } from "./parcelLayout";
import { isHistoricalCapture } from "./angleCoverage";
import { browserViewKey, type BrowserGroundReview } from "./browserGround";
import type { Assessment, Zone } from "./options";
import type { PhotoCheck } from "./photoChecks";
import type { PipelineFit } from "./pipelineFit";
import { filedPurchaseLedger, preliminaryCost } from "../charging/preliminary";
import { screenLedger, type LedgerBasis } from "../charging/screenLedger";
import { resolveWorkingLayout } from "../charging/workingLayout";
import type { DealProps } from "../types";
import type { PurchaseAssumptions } from "../purchaseReview";

type Scenario = {
  id:string; title:string; test:string; drawing:ParcelCase; links:Record<string,string[]>;
  route?:RouteTrial; zones?:Zone[]; rights:number; supported:number|null; checks:string[];
  ledger?:LedgerBasis; high?:number; reason?:string;
};
type Source = {
  /** The catalog already computed native layouts. Keep their anchors for study validation. */
  includeNative?: boolean;
  areas?:InspectionArea[];
  routes?:RouteTrial[]|null; row?:Assessment; edited?:Zone[]; current:boolean; study?:VisitStudy|null; fit?:PipelineFit;
  browser:BrowserGroundReview|null; checks:PhotoCheck[];
  finance?:{site:DealProps;assumptions:PurchaseAssumptions};
};

function purchaseTest(finance:Source["finance"], study:VisitStudy, count:number, test:string, id:string) {
  const p=study.pricing;
  if (!finance || !p) return {};
  const {site,assumptions}=finance;
  if (site.listing_removed || site.opportunityReview?.primary.disposition==="Watch availability" || site.opportunityReview?.primary.route==="Operating lease" ||
      site.chargingSpace?.value==="Use unavailable") return {reason:"Recheck purchase availability and rights."};
  const result=filedPurchaseLedger(site,assumptions,{value:p.purchaseUSD, label:"Conditional purchase test",
    source:p.sourceUrl,date:study.asOf,validation:p.notes,
    layouts:[{stalls:count,condition:test,parcel:true,mixId:id,conversionCost:p.conversionUSD}]});
  if ("reason" in result) return {reason:result.reason};
  const ledger:LedgerBasis={...result.ledger,terms:"purchase",hypothetical:true, cashBasis:p.notes,
    withheldOperatingCash:undefined,inputs:{...result.ledger.inputs,price:p.purchaseUSD,cash:p.annualCashUSD,
      conversion:p.conversionUSD,upgrade:p.lowUtilityUSD,displaced:0}};
  return {ledger,high:p.highUtilityUSD};
}

/** Runs for every eligible site. A trial owns one frame and one set of mutually
 * exclusive rows. It is never passed to the portfolio solver as additive space. */
export function visitAnalysis({includeNative=true,areas=[],row,edited,current,study,routes,fit,browser,checks,finance}:Source) {
  const views=browser?.status==="inspected" ? browser.views.map(view=>({
    ...view,key:browserViewKey(view),historical:isHistoricalCapture(view.captureDate ?? undefined),
  })) : [];
  const known=new Set(views.map(v=>v.key));
  const linked=new Set<string>();
  const cases:Scenario[]=[];
  let shared:string|undefined;
  const warnings:string[]=[];
  const native=edited ?? row?.zones ?? [];
  const crosswalk:Record<string,string[]>=Object.create(null);
  for (const c of checks) {
    if (!c.anchored || !c.browserViewKey || !known.has(c.browserViewKey)) continue;
    const zone=native.find(z=>z.label===c.area);
    if (zone) {
      (crosswalk[zone.id || zone.label]??=[]).push(c.browserViewKey);
      linked.add(c.browserViewKey);
    }
  }
  const moved=edited && row && (edited.length!==row.zones.length || edited.some((z,i)=>{
    const prior=row.zones[i];
    return !prior || z.label!==prior.label || z.kind!==prior.kind ||
      JSON.stringify(z.points)!==JSON.stringify(prior.points) || JSON.stringify(z.driveAisle)!==JSON.stringify(prior.driveAisle);
  }));
  if (routes===null) warnings.push("Access drawings failed validation. Review the source.");
  const matching=current && !moved ? routes?.filter(t=>t.frameId===row?.image?.id && t.revision===row?.revision) : undefined;
  const stale=study && (moved || study.baseRevision!==row?.revision || study.baseImageId!==(row?.image?.id ?? null));
  if (study===null) warnings.push("The filed trial could not be validated.");
  if (stale) warnings.push("The reference drawing changed. Recheck the alternative footprints.");
  if (!current) warnings.push("Current outline or field edits are unavailable. Prices are withheld.");
  if (study && !stale && current) {
    for (const item of study.alternatives) {
      const trial={...item.assessment,image:study.image};
      const drawing=trial.parcelCases?.[0];
      const sketch=drawing && sketchCase(drawing,trial.zones,study.image);
      const unavailable=drawing?.rows.some(r=>trial.zones.find(z=>z.label===r.area)?.useRight?.status==="unavailable");
      if (!drawing || !sketch || unavailable || ![...sketch.stalls,...sketch.aisles].every(p=>containsPolygon(study.outline,p))) {
        warnings.push(item.title+" needs a new geometry or access check."); continue;
      }
      const links:Record<string,string[]>=Object.create(null);
      let missing=!item.links.route?.length || trial.zones.some(z=>!z.id || !item.links[z.id]?.length)
        || new Set(trial.zones.map(z=>z.id)).size!==trial.zones.length;
      for (const [id,keys] of Object.entries(item.links)) {
        if (id!=="route" && !trial.zones.some(z=>z.id===id)) { missing=true;continue; }
        links[id]=keys.filter(k=>known.has(k));
        if (links[id].length!==keys.length) missing=true;
        for (const key of links[id]) linked.add(key);
      }
      const id="study:"+item.id;
      // Separate field studies can have a different image than the base map.
      const route=routes?.find(r=>r.mixId===id && r.frameId===study.image.id && r.revision===trial.revision);
      const invalid=routes===null || (!route && routes?.some(r=>r.mixId===id));
      const price=invalid ? {reason:"The approach belongs to an earlier drawing. Check the path again."} : route?.status==="conflict" ? {reason:"Access conflict. Redraw before pricing."} : missing ? {reason:"Dated camera references changed. Recheck before pricing."} :
        purchaseTest(finance,study,sketch.stalls.length,item.test,id);
      cases.push({id,route,title:item.title,test:item.test,links,zones:trial.zones,
        drawing:{name:drawing.name,condition:drawing.condition,rows:drawing.rows,approach:drawing.approach},
        rights:layoutRights(drawing.rows,trial.zones).documented,supported:null,checks:[trial.summary],...price});
    }
  }
  if (includeNative && row?.image && current && row.status==="reviewed") {
    const working=finance && resolveWorkingLayout(finance.site,finance.assumptions);
    const prices=finance && preliminaryCost(finance.site,finance.assumptions);
    for (const drawing of assessedCases(native,row.image,row)) {
      const id=drawing.mixId;
      if (!id || cases.some(c=>c.id===id)) continue;
      const layout=fit?.layouts?.find(l=>l.mixId===id);
      const ground=layout?.groundFit;
      const active=working?.mixId===id ? working : undefined;
      const priced=prices && "layouts" in prices ? prices.layouts.find(l=>l.mixId===id) : undefined;
      const route=matching?.find(t=>t.mixId===id);
      const blocked=route?.status==="conflict" || !!layout?.accessConflict;
      const allowed=!blocked && ground?.status!=="hold" && layout && (!ground || layout.stalls<=ground.high);
      if (active && allowed && active.status==="priced") shared=id;
      const basis=allowed ? (active ? active.ledger : priced?.ledger) : undefined;
      const unquoted=basis?.terms==="lease" && (basis.hypothetical || !basis.source);
      const ledger=unquoted ? undefined : basis;
      const reason=unquoted ? "Confirm the rent and lease scope before pricing." : blocked ? "Access conflict. Redraw before pricing." : active?.status==="needs-review" ? active.reason : prices && "reason" in prices ? prices.reason : undefined;
      const rights=layoutRights(drawing.rows,native);
      const {name,condition,rows,approach}=drawing;
      cases.push({id,route,title:name,test:condition,drawing:{name,condition,rows,approach},links:crosswalk,
        rights:rights.documented,supported:route || ground?.status==="hold" ? null : ground?.low ?? null,
        checks:[...rights.checks,...(ground?.checks??[])],ledger,
        high:active ? active.higherUtility ?? active.baseUtility*1.5 : priced?.downside.upgrade,reason});
    }
  }
  if (routes?.some(t=>(includeNative || t.mixId.startsWith("study:")) && !cases.some(c=>c.route===t))) warnings.push("An access test no longer matches the layout. Recheck the path.");
  // The reviewer files mutually exclusive studies in test order. Compare only
  // linked drawings with a current path and both budgets. Never change a user's
  // map choice or turn a sensitivity into an operating decision.
  const tests=cases.flatMap(c=>{
    if (!c.zones || !c.route || c.route.status==="conflict" || !c.ledger || c.high==null) return [];
    const base=screenLedger(c.ledger).perCharge, high=screenLedger(c.ledger,{upgrade:c.high}).perCharge;
    if (base==null || high==null || !Number.isFinite(base) || !Number.isFinite(high)) return [];
    return [{id:c.id,stalls:c.ledger.inputs.stalls,base,high}];
  });
  const first=tests[0], smaller=first && tests.find(t=>t.stalls<first.stalls);
  const initial=first?.id ?? shared ?? cases.find(c=>c.route?.status!=="conflict" && c.ledger)?.id ??
    cases.find(c=>c.route?.status!=="conflict")?.id;
  return {cases,initial,...(first ? {fieldTest:{first,smaller}} : {}),views,frameId:row?.image?.id,studyOutline:study && !stale && current ? study.outline : undefined,unlinked:views.filter(v=>!linked.has(v.key)).map(v=>v.key),warnings,
    inspection:inspectionIndex(areas,browser,row,native,current,linked),
    native,studyImage:study && !stale && current ? study.image : undefined,
    revision:row?.revision,asOf:study?.asOf,canPrice:Boolean(finance)};
}
export type VisitAnalysis=ReturnType<typeof visitAnalysis>;
