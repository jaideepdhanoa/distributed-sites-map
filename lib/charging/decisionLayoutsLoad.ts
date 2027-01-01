import { filedRoutes, filedStudy } from "../spaces/assessmentLoad";
import { readBrowserGroundReview, readInspectionAreas } from "../spaces/browserGroundLoad";
import { currentPhotoChecks } from "../spaces/photoChecks";
import { visitAnalysis } from "../spaces/visitAnalysis";
import type { Assessment } from "../spaces/options";
import type { PipelineFit } from "../spaces/pipelineFit";
import type { SpaceSite } from "../spaces/spacePortfolio";
import type { DealProps } from "../types";
import type { PurchaseAssumptions } from "../purchaseReview";
import { decisionLayoutsFrom } from "./decisionLayouts";

/** Read-only field-test costs for the headline. Missing studies leave the saved working pair in place. */
export function loadDecisionLayouts(
  deal: DealProps,
  row: Assessment | undefined,
  fit: PipelineFit | undefined,
  site: SpaceSite | undefined,
  current: boolean,
  assumptions: PurchaseAssumptions | undefined,
) {
  if (!deal.charging || deal.kind !== "pipeline") return deal.charging?.decisionLayouts;
  try {
    const browser = readBrowserGroundReview(deal.deal_id, site);
    const analysis = visitAnalysis({
      areas: readInspectionAreas(deal.deal_id, browser),
      row,
      current,
      study: filedStudy(deal.deal_id),
      routes: filedRoutes(deal.deal_id),
      fit,
      browser,
      checks: currentPhotoChecks(row, undefined, current),
      finance: assumptions ? { site: deal, assumptions } : undefined,
    });
    return decisionLayoutsFrom(analysis, deal.charging.workingLayout);
  } catch {
    return decisionLayoutsFrom(undefined, deal.charging.workingLayout);
  }
}
