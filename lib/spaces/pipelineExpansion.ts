import { headlineLayout } from "../charging/headlineLayout";
import type { ChargingSummary } from "../charging/summary";
import {serviceAllowance} from "../charging/utility";
import { areaCounts, assessedParcel, geometryKey, layoutRights, rightsSummary } from "./assessedMix";
import { buildCombinationCatalog, combinationIds, resolveCombination } from "./areaCombination";
import { priceExpansion, priceExistingExpansion } from "./expansionEconomics";
import { operatingTerms, reviewExpansion, reviewExpansionBelow, type ExpansionBranch } from "./expansionReview";
import type { MapSpaceSite } from "./mapCatalog";
import type { Assessment } from "./options";
import { spaceIdentity } from "./spaceIdentity";

export type PricedExpansion = ExpansionBranch & { cost: ReturnType<typeof priceExpansion>; href: string; snapshot: string };
export type ExistingExpansion = {
  mix:string; name:string; scope:string; stalls:number; delta:number; parts:{area:string;stalls:number}[];
  condition:string; rights:string; href:string; cost:ReturnType<typeof priceExistingExpansion>;
};
export type PipelineExpansionReview = {
  site: string; status: "reviewed" | "unavailable" | "out-of-scope"; reason?: string;
  reference?: { name: string; mix: string; stalls: number; basis: string };
  branches: PricedExpansion[]; filedAlternatives: ExistingExpansion[]; checks: string[]; tested: number; limited: boolean;
};

export function expansionUnavailable(site: string, reason: string): PipelineExpansionReview {
  return { site, status: "unavailable", reason, branches: [], filedAlternatives:[], checks: [], tested: 0, limited: false };
}

export function expansionMapHref(site: string, base: string, parts: string[], snapshot?:string) {
  const query = new URLSearchParams({ spaces: "1", spaceSite: site, mix: base, combine: "1" });
  for (const id of parts) query.append("part", id);
  if (snapshot) query.set("expansion", snapshot);
  return "/?" + query;
}

/** Use the same current reviewed site, source assessment and financial summary as the Spaces map. */
export function reviewPipelineExpansion(site: MapSpaceSite, assessment: Assessment, charging?: ChargingSummary): PipelineExpansionReview {
  const result = expansionUnavailable(site.id, "");
  if (spaceIdentity(site.id)?.kind !== "pipeline" || site.cohort !== "active" || (site.pipelineTrack ?? "charging") !== "charging")
    return {...result, status:"out-of-scope", reason:"Expansion review covers active charging Pipeline sites."};
  if (assessment.status !== "reviewed" || !assessment.image || assessment.image.id !== site.frame.id ||
      assessment.revision !== site.revision || !(site.frame.bounds || site.frame.metersPerPixel))
    return {...result, reason:"A current scaled parcel drawing is needed to test additional stalls."};
  const {cases, groups} = assessedParcel(site.zones, site.frame, assessment);
  const working = charging?.workingLayout;
  const headline = charging?.fitReview ? undefined : headlineLayout(charging?.preliminary, charging?.utility?.key, charging?.decisionFootprint);
  const preferred = working?.mixId ?? headline?.mixId ?? (charging?.selected && !charging.stale ? charging.selectedMix : undefined);
  const match = cases.find(c => c.mixId === preferred);
  if (working && (!working.drawingAvailable || !match || working.stalls !== match.rows.reduce((n,r) => n+r.count, 0)))
    return {...result, reason:"Reconcile the shared acquisition layout with the current measured parcel before comparing changes."};
  const reference = match ?? cases[0];
  const catalog = buildCombinationCatalog(site.zones, site.frame, assessment, cases, groups);
  const checks = catalog.areas.filter(a => a.reason).map(a => a.area + " · " + a.reason);
  if (!reference?.mixId) return {...result, checks, reason:"No compatible measured site drawing is available as a starting point."};
  const review = reviewExpansion(catalog, reference);
  if (review.reason && !review.tested) return {...result, checks, reason:review.reason};
  // Assessed and explicitly filed versions can be aliases of exactly the same operating proposal.
  // Retain separate choices when either the release, access or economic terms differ.
  const existing=new Map<string,{result:ExistingExpansion;system:boolean}>();
  const zones=new Map(catalog.zones.map(z=>[z.label,z]));
  for(const candidate of cases) {
    const mix=candidate.mixId;
    const parts=areaCounts(candidate.rows);
    const stalls=parts.reduce((sum,p)=>sum+p.stalls,0);
    if(!mix || stalls<=review.baseStalls) continue;
    const ids=combinationIds(candidate);
    const replay=resolveCombination(catalog,ids,candidate);
    if(!replay.valid || replay.stalls!==stalls) continue;
    const scope=operatingTerms(candidate,zones);
    const cost:ExistingExpansion["cost"]=candidate.period && candidate.period!=="all-hours" ?
      {base:null,high:null,reason:"Model completed charges within the available operating hours.",source:undefined} :
      priceExistingExpansion(charging,mix,stalls);
    const signature=JSON.stringify([[...ids].sort(),scope,candidate.approach ?? null,candidate.condition,
      candidate.conversionCost ?? null,candidate.lostAnnualCash ?? null,cost]);
    const previous=existing.get(signature);
    if(previous && (!previous.system || candidate.system)) continue;
    const href="/?"+new URLSearchParams({spaces:"1",spaceSite:site.id,mix});
    const rights=rightsSummary(layoutRights(candidate.rows,catalog.zones));
    existing.set(signature,{system:!!candidate.system,result:{name:candidate.name,mix,stalls,parts,scope,cost,
      condition:candidate.condition,delta:stalls-review.baseStalls,rights,href}});
  }
  const filedAlternatives=[...existing.values()].map(x=>x.result).sort((a,b)=>b.stalls-a.stalls || a.name.localeCompare(b.name));
  const grid=charging?.grid ?? {spare:null,frontage:null,nearby:null,conflict:false};
  const branches:PricedExpansion[]=[];
  for (const largest of review.branches) {
    const baseCase=cases.find(c=>c.mixId===largest.baseMix);
    if(!baseCase) continue;
    const alternatives=[largest];
    const upper=serviceAllowance(largest.stalls,grid);
    // Keep the largest replayable selection below the adjacent service-cost step too.
    for(let cap=largest.stalls-1; cap>Math.max(largest.baseStalls,largest.knownStalls); cap--) {
      const service=serviceAllowance(cap,grid);
      if (service.central>=upper.central && service.high>=upper.high) continue;
      const smaller=reviewExpansionBelow(catalog,largest,baseCase,cap);
      if(smaller) alternatives.push(smaller);
      break;
    }
    for (const branch of alternatives) {
      const trial=resolveCombination(catalog,branch.ids,baseCase);
      if(!trial.valid || trial.stalls!==branch.stalls) continue;
      const cost=priceExpansion({charging,branch,baseCase,trial,zones:site.zones,assessment});
      const snapshot=geometryKey([site.id,assessment.revision,branch.baseMix,[...branch.ids].sort(),
        branch.stalls,branch.condition,branch.rights,charging?.sourceRevision ?? null,cost]);
      branches.push({...branch,cost,snapshot,href:expansionMapHref(site.id,branch.baseMix,branch.ids,snapshot)});
    }
  }
  return {site:site.id,status:"reviewed",reference:{name:reference.name,mix:reference.mixId,stalls:review.baseStalls,
    basis:working ? "Shared acquisition drawing" : match ? "Current screening drawing" : "System drawing"},
    branches, filedAlternatives, checks, tested:review.tested, limited:review.limited, reason:review.reason};
}
