import { headlineLayout } from "../charging/headlineLayout";
import type { ChargingSummary } from "../charging/summary";
import {serviceAllowance} from "../charging/utility";
import { assessedParcel, geometryKey } from "./assessedMix";
import { buildCombinationCatalog, resolveCombination } from "./areaCombination";
import { priceExpansion } from "./expansionEconomics";
import { reviewExpansion, reviewExpansionBelow, type ExpansionBranch } from "./expansionReview";
import type { MapSpaceSite } from "./mapCatalog";
import type { Assessment } from "./options";
import { spaceIdentity } from "./spaceIdentity";

export type PricedExpansion = ExpansionBranch & { cost: ReturnType<typeof priceExpansion>; href: string; snapshot: string };
export type PipelineExpansionReview = {
  site: string; status: "reviewed" | "unavailable" | "out-of-scope"; reason?: string;
  reference?: { name: string; mix: string; stalls: number; basis: string };
  branches: PricedExpansion[]; checks: string[]; tested: number; limited: boolean;
};

export function expansionUnavailable(site: string, reason: string): PipelineExpansionReview {
  return { site, status: "unavailable", reason, branches: [], checks: [], tested: 0, limited: false };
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
    branches, checks, tested:review.tested, limited:review.limited, reason:review.reason};
}
