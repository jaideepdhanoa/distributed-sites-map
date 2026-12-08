import { overlayHeldStages } from "../changes/heldStage";
import { overlayDealStages } from "../changes/read";
import { assessedSiteIds, layoutAssessment } from "../spaces/assessmentLoad";
import { spaceIdentity } from "../spaces/spaceIdentity";
import { overlayStageFile } from "../stageOverlayLoad";
import type { Inputs } from "./screen";

/** Include current acquisition records that have no map point, using the same stage overlays as mapped sites. */
export async function offMapSelectionRows(mapped:ReadonlySet<string>, raw?:Record<string,Inputs>) {
  const ids=(raw ? Object.keys(raw) : assessedSiteIds()).filter(id=>!mapped.has(id) && spaceIdentity(id)?.kind==="pipeline");
  const features=ids.map(id=>{
    const cohort=raw ? undefined : layoutAssessment(id)?.row.cohort;
    const stage=raw?.[id]?.stage || (cohort==="active" ? "Active assessment cohort" : cohort || "");
    return {properties:{deal_id:id,stage,stage_group:""}};
  });
  const staged=await overlayHeldStages(await overlayDealStages(await overlayStageFile({features},"deal")),"deal");
  return {ids,features:staged.features};
}
