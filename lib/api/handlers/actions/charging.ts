import { utilityHistory,utilityRevision,utilitySaveSchema,saveUtility } from "@/lib/charging/utilityStore";
import { utilityEvidence,utilityLayouts } from "@/lib/charging/utility";
import { acquisitionReview } from "@/lib/selection/acquisitionShortlist";
import { openActions,isResponse,jsonOk,jsonError,runWrite } from "@/lib/actions/http";
import { isSession,requireUser } from "@/lib/guard";
import { canReadFinancials } from "@/lib/agent/access";
import { actionsEnabled,withSql } from "@/lib/actions/db";
import { isProtectedId } from "@/lib/protectedSite";
import type { ActionRole } from "@/lib/actions/roles";
import type { DealProps } from "@/lib/types";
import { loadMapDeals } from "../data/deals";
import { caseHistory,saveCase } from "@/lib/charging/store";
import { purchaseFile } from "@/lib/purchaseReviewLoad";
import { summarize } from "@/lib/charging/summary";
import { selectedCases, sourceRevision } from "@/lib/charging/source";
import { unmappedChargingSite } from "@/lib/charging/unmapped";
import { initialCase } from "@/lib/charging/model";
import {listScreen} from "@/lib/charging/listScreen";
import { headlineFootprint } from "@/lib/charging/calibration";
import { headlineLedger } from "@/lib/charging/ledgerScenario";
import { screenHistory, screenSaveSchema, saveScreen } from "@/lib/charging/screenStore";
import { saveSchema } from "@/lib/charging/schema";
import { overlayStageFile } from "@/lib/stageOverlayLoad";
import { overlayHeldStages } from "@/lib/changes/heldStage";
import { overlayDealStages } from "@/lib/changes/read";

export async function chargingSiteFor(id:string,role:ActionRole) {
  if(!/^PIPE-(LAS|MIA|PHX)-\d{4}$/.test(id)||isProtectedId(id))return null;
  const data=await loadMapDeals(role);
  const mapped=data.features.find(f=>f.properties?.deal_id===id)?.properties as DealProps|undefined;
  if(mapped)return mapped.charging?mapped:null;
  const site=await unmappedChargingSite(id);
  if(!site)return null;
  const staged=await overlayHeldStages(await overlayDealStages(await overlayStageFile({features:[{properties:{deal_id:id,stage:site.stage,stage_group:""}}]},"deal")),"deal");
  const stage=String(staged.features[0]?.properties?.stage??site.stage);
  if(/dropped|off[ -]?market/i.test(stage)) return null;
  site.stage=stage;
  const a=purchaseFile()?.assumptions;
  site.charging=summarize(site,sourceRevision(site,a),(await selectedCases()).get(id),a);
  const { loadDecisionLayouts } = await import("@/lib/charging/decisionLayoutsLoad");
  const { layoutAssessment } = await import("@/lib/spaces/assessmentLoad");
  site.charging.decisionLayouts = loadDecisionLayouts(site, layoutAssessment(id)?.row, site.chargingSpace, undefined, true, a);
  site.opportunityReview = acquisitionReview(site.opportunityReview, site);
  return site;
}
export async function GET(request:Request) {
  const session=await requireUser();
  if(!isSession(session))return session;
  if(!canReadFinancials(session.actionRole))return jsonError("Financial access required.",403);
  const site=await chargingSiteFor(new URL(request.url).searchParams.get("site")||"",session.actionRole);
  if(!site)return jsonError("Site unavailable.",404);
  const snapshot=utilitySnapshot(site);
  let utilities:Awaited<ReturnType<typeof utilityHistory>>={history:[],saved:undefined};
  let history=null;
  let screens:Awaited<ReturnType<typeof screenHistory>>=[];
  if(actionsEnabled()){
    try {[history,screens,utilities]=await withSql(async sql=>[await caseHistory(sql,site.deal_id),await screenHistory(sql,site.deal_id),await utilityHistory(sql,site.deal_id,new URL(request.url).searchParams.get("utilityCase"))] as const);}catch { /* A draft stays available when shared storage is offline. */ }
  }
  return jsonOk({site,utilities,utilitySource:utilityRevision(snapshot),reviewer:session.u,source:site.charging?.sourceRevision??sourceRevision(site),history,screens,canWrite:session.actionRole!=="viewer" && history!==null});
}
function utilitySnapshot(site:DealProps) {
  return {layouts:utilityLayouts(site.charging?.preliminary),evidence:site.charging?.grid??utilityEvidence(site)};
}
export async function POST(request:Request) {
  const session=await openActions("contributor");
  if(isResponse(session))return session;
  if(!canReadFinancials(session.actionRole))return jsonError("Financial access required.",403);
  const body=await request.json().catch(()=>null);
  if(body?.kind==="utility"){
    const parsed=utilitySaveSchema.safeParse(body);
    if(!parsed.success)return jsonError("Review the utility trial inputs.",400);
    const site=await chargingSiteFor(new URL(request.url).searchParams.get("site")||"",session.actionRole);
    if(!site?.charging?.grid)return jsonError("Site unavailable.",404);
    const saved=await runWrite(session,{action:"charging.screen",targetId:site.deal_id},sql=>saveUtility(sql,site.deal_id,session.u,parsed.data,utilitySnapshot(site)));
    return isResponse(saved)?saved:jsonOk({saved});
  }
  const parsed=body?.kind==="screen" ? screenSaveSchema.safeParse(body) : saveSchema.safeParse(body);
  if(!parsed.success)return jsonError(parsed.error.issues[0]?.message||"Invalid scenario.",400);
  const site=await chargingSiteFor(new URL(request.url).searchParams.get("site")||"",session.actionRole);
  if(!site)return jsonError("Site unavailable.",404);
  if(parsed.data.sourceRevision!==(site.charging?.sourceRevision??sourceRevision(site)))return jsonError("The site evidence changed. Reload and review the new inputs.",409);
  const d=parsed.data;
  if("kind" in d){
    const head=headlineFootprint(site.charging),headline=head && headlineLedger(head);
    const saved=await runWrite(session,{action:"charging.screen",targetId:site.deal_id},sql=>saveScreen(sql,site.deal_id,session.u,d,d.listTrial?listScreen(site,d.listTrial).estimate:site.charging?.preliminary,d.listTrial?undefined:headline));
    return isResponse(saved)?saved:jsonOk({saved});
  }
  if(d.inputs.comparator==="workbook" && d.inputs.values.depot!==initialCase(site).values.depot)return jsonError("Refresh the filed depot proxy or select a local benchmark.",409);
  const history=await runWrite(session,{action:"charging.case",targetId:site.deal_id},sql=>saveCase(sql,site.deal_id,session.u,d,site));
  return isResponse(history)?history:jsonOk({history});
}
