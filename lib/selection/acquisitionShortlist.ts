import { acquisitionPrice } from "./acquisitionPrice";
import type { DealProps } from "../types";
import { diligenceLayout } from "../charging/diligenceLayout";
import type { ChargingSummary } from "../charging/summary";
import type { OpportunitySite } from "./opportunity";

type Site = Partial<Pick<DealProps,"asking_price" | "selectionResearch" | "purchase">> & {
  charging?: ChargingSummary;
  stage?: string | null;
  stage_group?: string | null;
  pendingDrop?: boolean;
  suggested_drop?: string | null;
  listing_removed?: boolean;
  chargingHold?: string;
};

const purchaseRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);
const openDecisions = new Set(["Investigate", "Shortlist", "Reserve", "Hold"]);

/** Derive current diligence membership while retaining the register's evidence and visit plan. */
export function acquisitionReview(review: OpportunitySite | undefined, site: Site): OpportunitySite | undefined {
  if (!review || !openDecisions.has(review.primary.disposition)) return review;
  const prices = acquisitionPrice({...site, opportunityReview:review});
  const availabilityBlocked = prices.conflict || prices.primary?.kind === "historical" || prices.primary?.kind === "withdrawn";
  const available = !availabilityBlocked && !site.listing_removed && !site.pendingDrop && !site.suggested_drop &&
    !/seller availability/i.test(site.chargingHold ?? "") &&
    site.stage_group !== "dropped" && !/dropped|off[ -]?market/i.test(site.stage ?? "");
  const screened=site.charging?.utility;
  const qualifies = available && purchaseRoutes.has(review.primary.route) && (screened ? screened.terms==="purchase" && screened.qualifying>=4 : diligenceLayout(site.charging?.preliminary, true));
  if (!qualifies && review.primary.disposition !== "Shortlist") return review;
  return {...review, primary:{...review.primary, disposition:qualifies ? "Shortlist" : "Investigate", rank:null}};
}
