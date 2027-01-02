import { assessedCases } from "@/lib/spaces/assessedMix";
import { sketchCase } from "@/lib/spaces/parcelLayout";
import { currentPhotoChecks } from "@/lib/spaces/photoChecks";
import { NextResponse } from "next/server";
import { roleAllows } from "@/lib/actions/roles";
import { canReadFinancials } from "@/lib/agent/access";
import { groundScreenInventory, readGroundScreenReceipts } from "@/lib/spaces/automatedGround";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { mapCatalog } from "@/lib/spaces/mapCatalogLoad";
import { visitAnalysis } from "@/lib/spaces/visitAnalysis";
import { withMapStudies } from "@/lib/spaces/mapStudies";
import { purchaseFile } from "@/lib/purchaseReviewLoad";
import { opportunityRegister } from "@/lib/selection/opportunityLoad";
import { reviewAtStage } from "@/lib/selection/opportunity";
import type { DealProps } from "@/lib/types";
import { filedRoutes, filedStudy, layoutAssessment } from "@/lib/spaces/assessmentLoad";
import { publicFrontageForSite } from "@/lib/spaces/frontageLoad";
import { triage } from "@/lib/spaces/triage";
import { draftModelReady, generateOptions } from "@/lib/spaces/generateOptions";
import { readSpaceInventory, resolveSpaceAssessments } from "@/lib/spaces/portfolioLoad";
import { mergeSpaceAssessment, type SpaceAssessment, type SpaceSite } from "@/lib/spaces/spacePortfolio";
import { pipelineFit, type PipelineFit } from "@/lib/spaces/pipelineFit";
import { spaceCoverage } from "@/lib/spaces/groundQueue";
import { eligibleInspectionSite } from "@/lib/spaces/inspectionScope";
import { spaceIdentity } from "@/lib/spaces/spaceIdentity";
import { groundInventory, screenCoverage } from "@/lib/spaces/screenCoverage";
import { groundImages } from "@/lib/spaces/visualEvidence";
import { readReviewTracking } from "@/lib/spaces/reviewTracking";
import { summarizeAngleCoverage } from "@/lib/spaces/angleCoverage";
import { siteFrontageOrientation } from "@/lib/spaces/frontage";
import { browserAngleChecks, browserAngleFindings, browserGroundSummary } from "@/lib/spaces/browserGround";
import { readInspectionAreas, browserGroundReadback, readBrowserQueueAttempt, readBrowserGroundReview } from "@/lib/spaces/browserGroundLoad";
import { browserQueueOptions, browserQueuePage, browserQueueSites, browserWorkRow, browserQueueState } from "@/lib/spaces/browserQueue";
import { browserLayoutDelta, logReviewCoverage } from "@/lib/spaces/reviewCoverageLog";
import type { Assessment } from "@/lib/spaces/options";

function spatialOnly(data: SpaceAssessment | null,role:string) {
  if (canReadFinancials(role) || !data?.row.parcelCases) return data;
  return {...data,row:{...data.row,parcelCases:data.row.parcelCases.map(({name,condition,rows,approach})=>({name,condition,rows,approach}))}};
}

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: privateHeaders });
}
export async function GET(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  const params = new URL(request.url).searchParams;
  const view = params.get("view"), id = params.get("site") || "";
  const verifyCoverage=params.get("verifyReviewCoverage")==="1";
  // Verify the resolved portfolio against the raw queue using the same predicate as the scheduled sweep.
  const intakeScope=(site:SpaceSite)=>verifyCoverage ? {inspectionEligible:eligibleInspectionSite(site)} : {};
  if (view === "photo-screening") {
    return json({automaticScreening: await groundScreenInventory(await readSpaceInventory())});
  }
  if (view === "filed") {
    const assessment=spatialOnly(layoutAssessment(id),session.actionRole);
    const study=assessment && canReadFinancials(session.actionRole) && filedStudy(id);
    return json({routeTrials:assessment && canReadFinancials(session.actionRole) ? filedRoutes(id) : undefined,assessment:study && assessment ? {...assessment,row:{...assessment.row,visitStudy:study}} : assessment});
  }
  if (view === "frontage") return json(await publicFrontageForSite(id));
  if (view === "browser-queue") {
    const options=browserQueueOptions(params);
    if (!options) return json({error:"Invalid queue page, scope or cursor."},400);
    const now=new Date();
    const sites=browserQueueSites(await readSpaceInventory(),options.scope);
    const attempts=new Map(sites.map(site=>[site.id,readBrowserQueueAttempt(site)]));
    const reviewedIds=sites.filter(site=>attempts.get(site.id)?.review).map(site=>site.id);
    const history=await readReviewTracking(reviewedIds,true).catch(()=>null);
    const {page,...summary}=browserQueuePage(sites,site=>({...attempts.get(site.id)!,
      staleBrowserAttemptAt:history?.get(site.id)?.staleBrowserAttemptAt,
      browserEvidenceChangedAt:history?.get(site.id)?.browserEvidenceChangedAt,
      browserPanoramaId:history?.get(site.id)?.browserPanoramaId}),options,now);
    const receipts=await readGroundScreenReceipts(page.filter(c=>c.work.state!=="held").map(c=>c.site));
    return json({...summary,legacyInputHistoryAvailable:history!==null,rows:page.map(c=>({
      ...browserWorkRow(c,receipts.get(c.site.id)?.findings ?? [],receipts.available,now),...intakeScope(c.site)}))});
  }
  if (view === "browser-ground-coverage") return json({rows:browserGroundReadback(await readSpaceInventory())});
  if (view === "browser-ground") {
    if (!spaceIdentity(id)) return json({browserGroundReview:null});
    const site = (await readSpaceInventory()).find(entry => entry.id === id);
    return json({browserGroundReview:site ? readBrowserGroundReview(id,site) : null});
  }
  if (view === "portfolio" || view === "map") {
    const {entries, groundReceipts,browserReviews,observationsAvailable,draftsAvailable} = await resolveSpaceAssessments();
    const rows: [string, Assessment][] = entries.flatMap(site => site.assessment ? [[site.id,site.assessment.row]] : []);
    const features = entries.map(site => ({geometry:site.geometry,properties:{deal_id:site.id, name:site.name,stage:site.stage}}));
    const catalog = await mapCatalog(features,rows,view === "map",observationsAvailable);
    if (view === "map") {
      const map = withMapStudies(catalog, entries, {
        current: observationsAvailable, studyFor: filedStudy, routesFor: filedRoutes,
      });
      return json({...map,sites:map.sites.map(site => ({...site,browserReview:browserReviews.get(site.id)}))});
    }
    const tracking = await readReviewTracking(entries.map(site => site.id)).catch(() => null);
    const byId = new Map(catalog.sites.map(site => [site.id,site]));
    const eligibleGroundSources = new Map(entries.map(site => [site.id,groundImages(site.source?.photos ?? []).length]));
    const portfolioRows = entries.map(site => {
      const {id,mapped,kind,name,city,stage,cohort,linkedSiteIds} = site;
      const current = byId.get(id), assessment = site.assessment?.row;
      let baseline:PipelineFit|undefined;
      const fit = pipelineFit(current,assessment,catalog.reviewsAvailable && observationsAvailable,site.source?.bays_that_fit,
        undefined,verifyCoverage ? value=>{baseline=value;} : undefined);
      const finding = triage(assessment && current ? {...assessment,zones:current.zones} : assessment);
      const browser = readBrowserGroundReview(id,site);
      const angles = summarizeAngleCoverage(site,[...(groundReceipts.get(id)?.findings ?? []),...browserAngleFindings(browser)]);
      return {id,mapped,kind,name,city,stage,cohort,linkedSiteIds,browserQueueState:browserQueueState(site,{...readBrowserQueueAttempt(site),
        staleBrowserAttemptAt:tracking?.get(id)?.staleBrowserAttemptAt,browserEvidenceChangedAt:tracking?.get(id)?.browserEvidenceChangedAt}).state,
        physicalSiteId:site.physicalSiteId,linkCheck:site.linkCheck,
        ...intakeScope(site),reviewTracking:tracking?.get(id) ?? null,
        browserGroundReview:browserGroundSummary(browser),viewCoverage:groundReceipts.available || browser?.views.length ? {
          partial:!groundReceipts.available,
          recent:angles.views.filter(view => view.status === "recent").length,required:angles.views.length,
          nextView:angles.nextView ? {label:angles.nextView.label,status:angles.nextView.status} : null} : null,
        businessType:site.businessType,serviceArea:site.serviceArea,operating:site.operating,...finding,groundFit:fit.groundFit,photoChecks:fit.photoChecks ?? [],
        ...(baseline ? {browserLayoutImpact:browserLayoutDelta(baseline,fit)} : {}),
        groundSourceCount:eligibleGroundSources.get(site.id) ?? 0,
        screenCoverage:screenCoverage(assessment,site.businessType || site.source?.business_type,eligibleGroundSources.get(site.id) ?? 0,current?.zones,catalog.reviewsAvailable && observationsAvailable)};
    });
    const coverage = {...spaceCoverage(entries), eligibleSource:entries.filter(site => site.generation).length,
      withEligibleGroundImages:entries.filter(site => eligibleGroundSources.get(site.id)).length};
    if (tracking && verifyCoverage) logReviewCoverage(portfolioRows);
    return json({rows:portfolioRows, coverage, groundInventory:groundInventory(portfolioRows), observationsAvailable, draftsAvailable,
      reviewTrackingAvailable:tracking !== null,groundReviewsAvailable:groundReceipts.available});
  }
  if (!spaceIdentity(id)) return json({assessment:null,canDraft:false});
  const {entries,groundReceipts,observationsAvailable,draftsAvailable} = await resolveSpaceAssessments(undefined,id);
  const site = entries[0];
  const selected=site?.assessment;
  const outlines=selected?.row.image ? await mapCatalog([],[[id,selected.row]]) : undefined;
  const mapped=outlines?.sites.find(s=>s.id===id), edited=mapped?.zones;
  const outlinesCurrent=observationsAvailable && (outlines?.reviewsAvailable ?? true);
  if (view === "drawing") {
    const requested = params.get("mix");
    if (!selected?.row.image || !mapped || !outlinesCurrent || !requested) return json({drawing:null});
    const layouts = assessedCases(mapped.zones, mapped.frame, selected.row);
    const layout = layouts.find(candidate => candidate.mixId === requested);
    const sketch = layout && sketchCase(layout, mapped.zones, mapped.frame);
    if (!layout || !sketch) return json({drawing:null});
    const areas = new Set(layout.rows.map(row => row.area));
    return json({drawing:{mixId:layout.mixId, image:selected.row.image, sketch, zones:mapped.zones.filter(zone => areas.has(zone.label))}});
  }
  const photoChecks=currentPhotoChecks(selected?.row,edited,outlinesCurrent);
  const browserFit=photoChecks.some(c=>c.browserViewKey && c.anchored && !c.referenceOnly && c.effect==="constraint")
    ? pipelineFit(mapped,selected?.row,outlinesCurrent,site?.source?.bays_that_fit) : undefined;
  const detail=spatialOnly(selected ?? null,session.actionRole);
  const review=groundReceipts.detail ?? {status:"no-source",findings:[]};
  const tracking=site ? await readReviewTracking([id]).catch(() => null) : null;
  const viewer = siteFrontageOrientation(site);
  const browserReview = site ? readBrowserGroundReview(id,site) : null;
  const fit=browserFit ?? (site ? pipelineFit(mapped,selected?.row,outlinesCurrent,site.source?.bays_that_fit) : undefined);
  const book=canReadFinancials(session.actionRole) && site?.kind==="pipeline" && site.cohort==="active" ? purchaseFile() : null;
  const raw=site?.source as DealProps | undefined, inputs=book?.sites[id];
  const finance=book && raw && site ? {site:{...raw,chargingSpace:fit,
    opportunityReview:reviewAtStage(opportunityRegister()?.sites[id],site.stage),
    ...(inputs ? {purchase:{inputs,assumptions:book.assumptions}} : {})},assumptions:book.assumptions} : undefined;
  const analysis=site ? visitAnalysis({areas:readInspectionAreas(id,browserReview),row:detail?.row,edited,current:outlinesCurrent,
    study:filedStudy(id),routes:filedRoutes(id),fit,browser:browserReview,checks:photoChecks,finance}) : undefined;
  return json({visitAnalysis:analysis,assessment:detail ? {...detail,row:{...detail.row,photoChecks:photoChecks.map(c=>{
    const binding=detail.row.photoChecks?.find(b=>b.sourceUrl===c.sourceUrl && b.date===c.date && b.observation===c.observation && b.nextCheck===c.nextCheck &&
      b.effect===c.effect && b.browserViewKey===c.browserViewKey && (!c.landmark || c.landmark===b.landmark));
    return {...c,observedArea:binding?.observedArea ?? c.area,...(c.anchored && binding?.footprint ? {footprint:binding.footprint,bindingRevision:binding.bindingRevision} : {})};
  })}} : null,photoChecks,...(browserFit ? {browserFit:{value:browserFit.value,count:browserFit.count}} : {}),
    browserGroundReview:browserReview,
    automatedGroundReview:site ? {...review,tracking:{available:tracking !== null,record:tracking?.get(id) ?? null},
      angles:groundReceipts.available || review.findings.length || browserReview?.views.length ? summarizeAngleCoverage(site,[...review.findings,...browserAngleFindings(browserReview)]) : undefined,
      angleCoverageAvailable:groundReceipts.available,
      browserAngleChecks:browserAngleChecks(site,browserReview),
      viewerUrl:viewer?.url ?? null} : review,
    // Keep the alternative visible when a new aerial cannot be registered to an existing, reviewed frame.
    alternative:site?.draft && site.filed?.row.image && site.filed.row.image.id !== site.draft.row.image?.id
      ? spatialOnly(site.draft,session.actionRole) : undefined,
    observationsAvailable,draftsAvailable,linkedSiteIds:site?.linkedSiteIds ?? [],linkCheck:site?.linkCheck,
    inheritedFrom:site?.inheritedFrom,physicalSiteId:site?.physicalSiteId,
    screenCoverage:site && screenCoverage(site.assessment?.row,site.businessType || site.source?.business_type,groundImages(site.source?.photos ?? []).length,edited,observationsAvailable && (outlines?.reviewsAvailable ?? true)),
    canDraft:Boolean(site?.generation && !site.draft && draftModelReady(site.generation) && roleAllows(session.actionRole,"contributor"))});
}
export async function POST(request: Request) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  if (!roleAllows(session.actionRole,"contributor")) return json({error:"Contributor access required."},403);
  const id = new URL(request.url).searchParams.get("site") || "";
  if (!spaceIdentity(id)) return json({error:"Unknown site."},404);
  const {entries} = await resolveSpaceAssessments(undefined,id);
  const site = entries[0];
  if (!site) return json({error:"Unknown site."},404);
  if (site.draft || !site.generation) {
    if (site.assessment) return json({assessment:spatialOnly(site.assessment,session.actionRole)});
    return json({error:"A parcel-matched aerial with analysis permission is required."},422);
  }
  try {
    const draft = await generateOptions(site.generation,session.u,request.signal);
    const current = mergeSpaceAssessment(site,site.filed,draft,site.assessment?.row.groundEvidence?.observations ?? []);
    return json({assessment:spatialOnly(current,session.actionRole),alternative:spatialOnly(draft,session.actionRole)});
  } catch { return json({error:"The draft could not be confirmed. Check the source image or retry when drafting is available."},503); }
}
