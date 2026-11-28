import { acquisitionPrice } from "./acquisitionPrice";
import type { DealProps } from "../types";
import { headlineLayout } from "../charging/headlineLayout";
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
  if (purchaseRoutes.has(review.primary.route) && site.charging?.fitReview?.status === "insufficient") {
    return {...review, primary:{...review.primary, disposition:"Suggest drop", rank:null, dropReason:"Lot too small",
      next:site.charging.fitReview.next, rationale:site.charging.fitReview.next}};
  }
  if (purchaseRoutes.has(review.primary.route) && site.charging?.fitReview?.status === "unmeasured" &&
      ["Shortlist","Investigate"].includes(review.primary.disposition)) {
    return {...review, primary:{...review.primary, disposition:"Investigate", rank:null, next:site.charging.fitReview.next}};
  }
  const prices = acquisitionPrice({...site, opportunityReview:review});
  const availabilityBlocked = prices.conflict || prices.primary?.kind === "historical" || prices.primary?.kind === "withdrawn";
  const available = !availabilityBlocked && !site.listing_removed && !site.pendingDrop && !site.suggested_drop &&
    !/seller availability/i.test(site.chargingHold ?? "") &&
    site.stage_group !== "dropped" && !/dropped|off[ -]?market/i.test(site.stage ?? "");
  const screened=site.charging?.utility;
  const offer = site.charging?.offerCase;
  const preliminary = site.charging?.preliminary;
  const priorLayout = screened
    ? screened.terms === "purchase" && screened.qualifying >= 4 && headlineLayout(preliminary, screened.key)
    : diligenceLayout(preliminary, true);
  // Older records can still qualify at their filed price, without a seller discount.
  const priorScreen = priorLayout && (prices.comparable == null || priorLayout.ledger.inputs?.price === prices.comparable);
  const qualifies = available && purchaseRoutes.has(review.primary.route) &&
    ((offer && offer.ask === prices.comparable) || priorScreen);
  if (!qualifies && review.primary.disposition !== "Shortlist") return review;
  return {...review, primary:{...review.primary, disposition:qualifies ? "Shortlist" : "Investigate", rank:null}};
}
