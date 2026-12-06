type CoverageRow = {
  kind: "pipeline" | "universe";
  cohort: string;
  reviewTracking: {status:"queued"|"reviewed"|"blocked"|"retry";overdue:boolean} | null;
  browserGroundReview: {status:string;viewCount:number} | null;
  viewCoverage: {recent:number;required:number} | null;
};

/** Keep deployment reporting private and aggregate. URLs and site identifiers belong in the app. */
export function logReviewCoverage(rows:CoverageRow[]) {
  function totals(group:CoverageRow[]) {
    const count = {records:group.length,unregistered:0,queued:0,blocked:0,retry:0,reviewed:0,overdue:0,
      googleInspected:0,googleViews:0,googleNeedsLocation:0,googleNoPano:0,googleUncertain:0,googleUnavailable:0,
      recentViews:0,requiredViews:0,atLeastOneRecent:0,allRequiredRecent:0,unknownCoverage:0};
    for (const row of group) {
      const tracking = row.reviewTracking;
      if (tracking) {
        count[tracking.status]++;
        if (tracking.overdue) count.overdue++;
      } else count.unregistered++;
      const browser = row.browserGroundReview;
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
