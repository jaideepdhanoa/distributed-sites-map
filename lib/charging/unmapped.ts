import { resolveSpaceAssessments } from "../spaces/portfolioLoad";
import type { Assessment } from "../spaces/options";
import { mapCatalog } from "../spaces/mapCatalogLoad";
import { pipelineFit } from "../spaces/pipelineFit";
import type { SpaceCatalog } from "../spaces/mapCatalog";
import type { DealProps } from "../types";
import { chargingHold,type Inputs } from "../selection/screen";
import { readGeneratedOptional } from "../snapshot/read";
import { opportunityRegister } from "../selection/opportunityLoad";
import { selectionResearch } from "../selection/researchLoad";
import { purchaseFile } from "../purchaseReviewLoad";
import { isExcludedSite } from "../alerts/excluded";
export async function unmappedChargingSite(id:string,stage?:string,catalog?:SpaceCatalog,resolved?:{row?:Assessment;current:boolean;browserReview?:import("../spaces/browserGround").BrowserGroundSummary}):Promise<DealProps|null> {
  if(!/^PIPE-(LAS|MIA|PHX)-\d{4}$/.test(id) || isExcludedSite(id))return null;
  const input=(readGeneratedOptional("selection-inputs.json") as Record<string,Inputs>|undefined)?.[id];
  if(!input || input.land || /dropped|off[ -]?market/i.test(stage??input.stage))return null;
  const data=purchaseFile(),inputs=data?.sites[id],research=selectionResearch().get(id);
  const result=resolved ? undefined : await resolveSpaceAssessments(undefined,id);
  const assessment=resolved?.row ?? result?.entries[0]?.assessment?.row;
  const outlines=catalog ?? await mapCatalog([],assessment ? [[id,assessment]] : []);
  const drawing=outlines.sites.find(s=>s.id===id);
  const fit=pipelineFit(drawing,assessment,outlines.reviewsAvailable && (resolved?.current ?? result?.observationsAvailable ?? false),inputs?.fit??input.recorded);
  fit.revision=assessment?.browserFindingsOnly ? undefined : drawing?.layoutRevision ?? assessment?.revision;
  fit.browserReview=resolved?.browserReview ?? result?.browserReviews.get(id);
  return {chargingSpace:fit,opportunityReview:opportunityRegister()?.sites[id],chargingHold:chargingHold(input),deal_id:id,kind:"pipeline",name:id,city:id.split("-")[1],stage:stage??input.stage,stage_group:"desk",
    asking_price:inputs?.ask??null,bays_that_fit:input.recorded,selectionResearch:research,
    purchase:data && inputs?{inputs,assumptions:data.assumptions}:undefined} as DealProps;
}
