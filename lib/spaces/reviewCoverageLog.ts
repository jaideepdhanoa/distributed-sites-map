import type { PipelineFit } from "./pipelineFit";
import { layoutGroundBasis } from "./groundFitDisplay";

/** Compare identical site inputs with and without its attributed browser observations. */
export function browserLayoutDelta(before:PipelineFit, after:PipelineFit) {
  let newlyConditionalLayouts=0, lowerBoundsReduced=0;
  // Applying photo checks annotates the physical cases without adding cases or changing their order.
  for (const [index,layout] of (after.layouts ?? []).entries()) {
    const prior=before.layouts?.[index];
    if (!prior || prior.stalls!==layout.stalls || prior.mixId!==layout.mixId) continue;
    if (layoutGroundBasis(layout)==="conditional" && layoutGroundBasis(prior)!=="conditional") newlyConditionalLayouts++;
    if (prior.groundFit && layout.groundFit && prior.groundFit.low>layout.groundFit.low) lowerBoundsReduced++;
  }
  return {countChanged:before.count!==after.count,newlyConditionalLayouts,lowerBoundsReduced};
}

type CoverageRow = {
  kind: "pipeline" | "universe";
  cohort: string;
  reviewTracking: {status:"queued"|"reviewed"|"blocked"|"retry";overdue:boolean} | null;
  browserGroundReview: {status:string;viewCount:number;parcelFindingsReviewed?:boolean} | null;
  viewCoverage: {recent:number;required:number} | null;
  photoChecks?:PipelineFit["photoChecks"];
  browserLayoutImpact?:ReturnType<typeof browserLayoutDelta>;
};

/** Keep deployment reporting private and aggregate. URLs and site identifiers belong in the app. */
export function logReviewCoverage(rows:CoverageRow[]) {
  function totals(group:CoverageRow[]) {
    const count = {records:group.length,unregistered:0,queued:0,blocked:0,retry:0,reviewed:0,overdue:0,
      googleInspected:0,googleViews:0,googleNeedsLocation:0,googleNoPano:0,googleUncertain:0,googleUnavailable:0,
      recentViews:0,requiredViews:0,atLeastOneRecent:0,allRequiredRecent:0,unknownCoverage:0,
      parcelReviews:0,browserCandidates:0,browserConstraints:0,boundBrowserChecks:0,browserReferenceOnly:0,
      sitesWithLayoutChanges:0,sitesWithCountChanges:0,newlyConditionalLayouts:0,lowerBoundsReduced:0};
    for (const row of group) {
      const tracking = row.reviewTracking;
      if (tracking) {
        count[tracking.status]++;
        if (tracking.overdue) count.overdue++;
      } else count.unregistered++;
      const browser = row.browserGroundReview;
      if (browser?.parcelFindingsReviewed) count.parcelReviews++;
      for (const check of row.photoChecks ?? []) {
        if (!check.browserViewKey) continue;
        if (check.referenceOnly) { count.browserReferenceOnly++; continue; }
        if (check.effect==="candidate") count.browserCandidates++;
        if (check.effect==="constraint") count.browserConstraints++;
        if (check.anchored) count.boundBrowserChecks++;
      }
      const delta=row.browserLayoutImpact;
      if (delta) {
        if (delta.newlyConditionalLayouts || delta.lowerBoundsReduced || delta.countChanged) count.sitesWithLayoutChanges++;
        if (delta.countChanged) count.sitesWithCountChanges++;
        count.newlyConditionalLayouts+=delta.newlyConditionalLayouts;
        count.lowerBoundsReduced+=delta.lowerBoundsReduced;
      }
      if (browser?.status === "inspected" && browser.viewCount>0) {
        count.googleInspected++; count.googleViews += browser.viewCount;
      } else if (browser?.status === "no-panorama") count.googleNoPano++;
      else if (browser?.status === "needs-location") count.googleNeedsLocation++;
      else if (browser?.status === "identity-uncertain") count.googleUncertain++;
      else if (browser?.status === "viewer-unavailable") count.googleUnavailable++;
      const coverage = row.viewCoverage;
      if (coverage) {
        count.recentViews += coverage.recent;
        count.requiredViews += coverage.required;
        if (coverage.recent>0) count.atLeastOneRecent++;
        if (coverage.required>0 && coverage.recent === coverage.required) count.allRequiredRecent++;
      } else count.unknownCoverage++;
    }
    return count;
  }
  const pipeline=rows.filter(row=>row.kind==="pipeline");
  console.info(JSON.stringify({event:"site_review_coverage",pipeline:totals(pipeline),
    activePipeline:totals(pipeline.filter(row=>row.cohort==="active")),
    universe:totals(rows.filter(row=>row.kind==="universe"))}));
}
