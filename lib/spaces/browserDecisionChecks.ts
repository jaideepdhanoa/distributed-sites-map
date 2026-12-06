import { isHistoricalCapture } from "./angleCoverage";
import { browserViewKey, type BrowserGroundReview } from "./browserGround";
import type { BoundPhotoCheck } from "./photoChecks";

/** Accept only explicitly assessed findings from the location-checked, eligible browser receipt. */
export function browserDecisionChecks(review:BrowserGroundReview|null, now=new Date()):BoundPhotoCheck[] {
  if (review?.status!=="inspected" || !review.decisionFindings?.length) return [];
  const views=new Map<string,typeof review.views>();
  for (const view of review.views) {
    const key=browserViewKey(view);
    const matches=views.get(key);
    if (matches) matches.push(view);
    else views.set(key,[view]);
  }
  return review.decisionFindings.flatMap(finding=>{
    const matches=views.get(finding.viewKey);
    if (!matches?.length) return [];
    const view=matches[0];
    const date=view.captureDate || "";
    const referenceOnly=matches.length!==1 || view.visibility!=="clear" || date>now.toISOString().slice(0,10) || isHistoricalCapture(date,now);
    const binding=finding.binding;
    return [{
      area:finding.area,observedArea:finding.area,observation:finding.observation,nextCheck:finding.nextCheck,
      effect:finding.effect,sourceUrl:view.sourceUrl,date,attribution:"Google Street View",browserViewKey:finding.viewKey,
      anchored:false,...(referenceOnly ? {referenceOnly:true} : {}),
      ...(binding ? {footprint:binding.footprint,bindingRevision:binding.layoutRevision,landmark:binding.landmark} : {}),
    }];
  });
}
