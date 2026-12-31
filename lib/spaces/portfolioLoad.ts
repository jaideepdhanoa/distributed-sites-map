import {effectivePhotoHolds} from "./groundLocationLoad";
import {photoReviewDeferred} from "./groundLocation";
import {createHash} from "node:crypto";
import {readGroundScreenReceipts} from "./automatedGround";
import {readBrowserGroundReview} from "./browserGroundLoad";
import {browserGroundSummary, type BrowserGroundSummary} from "./browserGround";
import {browserDecisionChecks} from "./browserDecisionChecks";
import {preparePhotoDecisionChecks} from "./photoAnchors";
import { actionsEnabled, withSql } from "@/lib/actions/db";
import { readDeals, overlayDealStages } from "@/lib/changes/read";
import { loadMapSites } from "@/lib/api/handlers/data/sites";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import type { Inputs } from "@/lib/selection/screen";
import { opportunityRegister } from "@/lib/selection/opportunityLoad";
import { redisCommand } from "@/lib/redisCommand";
import { assessedLayouts, filedRoutes, layoutAssessment } from "./assessmentLoad";
import { generationSource, draftEvidenceRevision, validatedDraft } from "./generateOptions";
import { mapCatalog } from "./mapCatalogLoad";
import type { Assessment } from "./options";
import { promotedAssessment } from "./spacePromotion";
import { loadGroundObservations } from "./groundObservationStore";
import { inventorySpaceSites, mergeSpaceAssessment, type DealFeature, type SpaceAssessment, type SpaceSite } from "./spacePortfolio";

type Source = NonNullable<ReturnType<typeof generationSource>>;
export type ResolvedSpaceSite = SpaceSite & {
  filed: SpaceAssessment | null; draft: SpaceAssessment | null; assessment: SpaceAssessment | null; generation: Source | null;
};

export async function readSpaceInventory(features?: DealFeature[]) {
  const [deals, sites] = await Promise.all([
    features ? Promise.resolve(features) : readDeals().then(overlayDealStages).then(file => file.features ?? []),
    loadMapSites(null),
  ]);
  const filed = assessedLayouts();
  const selection = readGeneratedOptional("selection-inputs.json") as Record<string,Inputs> | undefined;
  const universe=sites.features ?? [];
  return inventorySpaceSites(deals,universe,filed,selection,effectivePhotoHolds(deals,universe),opportunityRegister()?.sites);
}

export async function readSpaceDrafts(sources: Source[]) {
  const results = new Map<string, SpaceAssessment>();
  let available = true;
  // Each MGET is bounded: registered sources use private URLs, never inline image bytes.
  for (let offset=0; offset<sources.length; offset+=64) {
    const batch = sources.slice(offset,offset+64);
    const values = await redisCommand(["MGET",...batch.map(s => s.key)]).catch(() => undefined);
    if (!Array.isArray(values) || values.length !== batch.length) { available = false; continue; }
    // Revalidate source bytes when the private snapshot changed, including files replaced in place.
    const hits = batch.filter((_,i) => typeof values[i] === "string");
    const revision = hits.length ? await draftEvidenceRevision(hits) : undefined;
    for (let i=0; i<batch.length; i+=8) {
      await Promise.all(batch.slice(i,i+8).map(async (source,j) => {
        try {
          const draft = await validatedDraft(source,values[i+j],revision);
          if (draft) results.set(source.key,draft);
        } catch { available = false; }
      }));
    }
  }
  return {results,available};
}

export function prepareSpaceSource(site: SpaceSite) {
  const original = layoutAssessment(site.id);
  const linked = site.inheritedFrom ? layoutAssessment(site.inheritedFrom) : null;
  const promotion = promotedAssessment(site,original,linked);
  const filed = promotion.assessment;
  const candidate = site.source && !photoReviewDeferred(site) ? generationSource(site.source, filed?.row) : null;
  // Preserve a reviewed cadastral or dimensioned plan. Re-open it only for newly eligible ground evidence.
  const generation = candidate && (!filed || filed.row.status === "needs-image" || candidate.ground.length) ? candidate : null;
  return {...site,linkCheck:promotion.check ?? site.linkCheck,original,filed,generation};
}

export async function resolveSpaceAssessments(features?: DealFeature[], only?: string | ReadonlySet<string>, inventory?: SpaceSite[]) {
  const universe = inventory ?? await readSpaceInventory(features);
  const requested = universe.filter(s => only === undefined || (typeof only === "string" ? s.id === only : only.has(s.id)));
  // Read the promoted parcel's current draft even when only its Pipeline record was requested.
  const needed = new Set(requested.flatMap(s => s.inheritedFrom ? [s.id,s.inheritedFrom] : [s.id]));
  const prepared = universe.filter(s => needed.has(s.id)).map(prepareSpaceSource);
  const [drafts,observations] = await Promise.all([
    readSpaceDrafts(prepared.flatMap(s => s.generation ? [s.generation] : [])),
    prepared.length && actionsEnabled() ? withSql(sql => loadGroundObservations(sql, prepared.map(s => s.id))).catch(() => null) : null,
  ]);
  const initial = new Map(prepared.map(site => {
    const draft = (site.generation && drafts.results.get(site.generation.key)) || null;
    return [site.id,{...site, draft, assessment:mergeSpaceAssessment(site,site.filed,draft,observations?.get(site.id) ?? [])}] as const;
  }));
  const originIds = new Set(requested.flatMap(site => site.inheritedFrom ? [site.inheritedFrom] : []));
  const originRows: [string,Assessment][] = Array.from(originIds).flatMap(id => {
    const row = initial.get(id)?.assessment?.row;
    return row && row.status === "reviewed" && row.image ? [[id,row]] : [];
  });
  const outlines = originRows.length ? await mapCatalog([],originRows) : undefined;
  const current = new Map(outlines?.sites.map(site => [site.id,site.zones]));
  const entries: ResolvedSpaceSite[] = requested.map(request => {
    const site = initial.get(request.id)!;
    if (!site.inheritedFrom) return site;
    if (outlines && !outlines.reviewsAvailable) {
      const assessment = mergeSpaceAssessment(site,site.original,site.draft,observations?.get(site.id) ?? []);
      return {...site,filed:site.original,assessment,linkCheck:"The linked outline edits are unavailable. Recheck before reusing geometry."};
    }
    const origin = initial.get(site.inheritedFrom)?.assessment;
    const registered = current.get(site.inheritedFrom);
    const previous = origin && registered ? {...origin,row:{...origin.row,zones:registered}} : origin;
    const promotion = promotedAssessment(site,site.original,previous ?? null);
    const assessment = mergeSpaceAssessment(site,promotion.assessment,site.draft,observations?.get(site.id) ?? []);
    return {...site,filed:promotion.assessment,assessment,linkCheck:promotion.check ?? site.linkCheck};
  });
  const receipts=await readGroundScreenReceipts(entries);
  const photos=await preparePhotoDecisionChecks(entries,receipts);
  const browserReviews=new Map<string,BrowserGroundSummary>();
  const enriched=entries.map(site=>{
    const review=readBrowserGroundReview(site.id,site);
    const summary=browserGroundSummary(review);
    if (summary) browserReviews.set(site.id,summary);
    const checks=[...(photos.checks.get(site.id) ?? []),...browserDecisionChecks(review)];
    // Only the current image and drawing can identify a vehicle path. A separate
    // study owns its own frame and is checked independently by visitAnalysis.
    const row=site.assessment?.row;
    const blockedMixes=row?.image ? filedRoutes(site.id)?.filter(r=>
      r.status==="conflict" && r.revision===row.revision && r.frameId===row.image?.id && !r.mixId.startsWith("study:")
    ).map(r=>r.mixId) : undefined;
    if (!checks.length && !blockedMixes?.length) return site;
    const source=site.assessment ?? {reviewedOn:"",row:{
      ...(!photos.checks.get(site.id)?.length ? {browserFindingsOnly:true as const} : {}),
      revision:createHash("sha256").update("unregistered:"+site.id).digest("hex").slice(0,12),
      status:"needs-image" as const, summary:"Locate the photo finding on a parcel-matched, scaled image.",
      segment:site.businessType ?? "",cohort:site.cohort,baseline:"unconfirmed" as const,recorded:null,zones:[]}};
    return {...site,assessment:{...source,row:{...source.row,...(blockedMixes?.length ? {blockedMixes} : {}),zones:[...source.row.zones,...(photos.added.get(site.id) ?? [])],photoChecks:checks}}};
  });
  return {entries:enriched,browserReviews,groundReceipts:receipts,
    photoWork:photos,observationsAvailable:observations !== null,draftsAvailable:drafts.available};
}
