import { currentPhotoChecks } from "@/lib/spaces/photoChecks";
import { NextResponse } from "next/server";
import { roleAllows } from "@/lib/actions/roles";
import { canReadFinancials } from "@/lib/agent/access";
import { groundScreenInventory, siteGroundScreen } from "@/lib/spaces/automatedGround";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { mapCatalog } from "@/lib/spaces/mapCatalogLoad";
import { layoutAssessment } from "@/lib/spaces/assessmentLoad";
import { publicFrontageForSite } from "@/lib/spaces/frontageLoad";
import { triage } from "@/lib/spaces/triage";
import { draftModelReady, generateOptions } from "@/lib/spaces/generateOptions";
import { readSpaceInventory, resolveSpaceAssessments } from "@/lib/spaces/portfolioLoad";
import { mergeSpaceAssessment, type SpaceAssessment } from "@/lib/spaces/spacePortfolio";
import { pipelineFit } from "@/lib/spaces/pipelineFit";
import { spaceCoverage } from "@/lib/spaces/groundQueue";
import { spaceIdentity } from "@/lib/spaces/spaceIdentity";
import { groundInventory, screenCoverage } from "@/lib/spaces/screenCoverage";
import { groundImages } from "@/lib/spaces/visualEvidence";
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
  if (view === "photo-screening") {
    return json({automaticScreening: await groundScreenInventory(await readSpaceInventory())});
  }
  if (view === "filed") return json({assessment:spatialOnly(layoutAssessment(id),session.actionRole)});
  if (view === "frontage") return json(await publicFrontageForSite(id));
  if (view === "portfolio" || view === "map") {
    const {entries, observationsAvailable,draftsAvailable} = await resolveSpaceAssessments();
    const rows: [string, Assessment][] = entries.flatMap(site => site.assessment ? [[site.id,site.assessment.row]] : []);
    const features = entries.map(site => ({geometry:site.geometry,properties:{deal_id:site.id, name:site.name,stage:site.stage}}));
    const catalog = await mapCatalog(features,rows,view === "map");
    if (view === "map") return json(catalog);
    const byId = new Map(catalog.sites.map(site => [site.id,site]));
    const eligibleGroundSources = new Map(entries.map(site => [site.id,groundImages(site.source?.photos ?? []).length]));
    const portfolioRows = entries.map(site => {
      const {id,mapped,kind,name,city,stage,cohort,linkedSiteIds} = site;
      const current = byId.get(id), assessment = site.assessment?.row;
      const fit = pipelineFit(current,assessment,catalog.reviewsAvailable && observationsAvailable,site.source?.bays_that_fit);
      const finding = triage(assessment && current ? {...assessment,zones:current.zones} : assessment);
      return {id,mapped,kind,name,city,stage,cohort,linkedSiteIds,physicalSiteId:site.physicalSiteId,linkCheck:site.linkCheck,
        businessType:site.businessType,serviceArea:site.serviceArea,operating:site.operating,...finding,groundFit:fit.groundFit,photoChecks:fit.photoChecks ?? [],
        groundSourceCount:eligibleGroundSources.get(site.id) ?? 0,
        screenCoverage:screenCoverage(assessment,site.businessType || site.source?.business_type,eligibleGroundSources.get(site.id) ?? 0)};
    });
    const coverage = {...spaceCoverage(entries), eligibleSource:entries.filter(site => site.generation).length,
      withEligibleGroundImages:entries.filter(site => eligibleGroundSources.get(site.id)).length};
    return json({rows:portfolioRows, coverage, groundInventory:groundInventory(portfolioRows), observationsAvailable, draftsAvailable});
  }
  if (!spaceIdentity(id)) return json({assessment:null,canDraft:false});
  const {entries,observationsAvailable,draftsAvailable} = await resolveSpaceAssessments(undefined,id);
  const site = entries[0];
  const selected=site?.assessment;
  const edited=selected?.row.image && selected.row.photoChecks?.length
    ? (await mapCatalog([],[[id,selected.row]])).sites.find(s=>s.id===id)?.zones : undefined;
  const photoChecks=currentPhotoChecks(selected?.row,edited);
  const detail=spatialOnly(selected ?? null,session.actionRole);
  return json({assessment:detail ? {...detail,row:{...detail.row,photoChecks:photoChecks.map(c=>{
    const binding=detail.row.photoChecks?.find(b=>b.sourceUrl===c.sourceUrl && b.date===c.date && b.observation===c.observation && b.nextCheck===c.nextCheck);
    return {...c,observedArea:binding?.observedArea ?? c.area,...(c.anchored && binding?.footprint ? {footprint:binding.footprint} : {})};
  })}} : null,photoChecks,
    automatedGroundReview:await siteGroundScreen(site),
    // Keep the alternative visible when a new aerial cannot be registered to an existing, reviewed frame.
    alternative:site?.draft && site.filed?.row.image && site.filed.row.image.id !== site.draft.row.image?.id
      ? spatialOnly(site.draft,session.actionRole) : undefined,
    observationsAvailable,draftsAvailable,linkedSiteIds:site?.linkedSiteIds ?? [],linkCheck:site?.linkCheck,
    inheritedFrom:site?.inheritedFrom,physicalSiteId:site?.physicalSiteId,
    screenCoverage:site && screenCoverage(site.assessment?.row,site.businessType || site.source?.business_type,groundImages(site.source?.photos ?? []).length),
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
