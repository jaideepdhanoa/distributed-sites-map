import { acquisitionPrice } from "./acquisitionPrice";
import type { DealProps } from "../types";
import { decisionEstimate, headlineLayout } from "../charging/headlineLayout";
import { diligenceLayout } from "../charging/diligenceLayout";
import type { ChargingSummary } from "../charging/summary";
import type { OpportunitySite } from "./opportunity";

type Site = Partial<Pick<DealProps,"asking_price" | "selectionResearch" | "purchase">> & {
  charging?: ChargingSummary;
  stage?: string | null;
  stage_group?: string | null;
  pendingDrop?: boolean;
  pendingDropReason?: string;
  suggested_drop?: string | null;
  listing_removed?: boolean;
  chargingHold?: string;
};

const purchaseRoutes = new Set(["Operating acquisition", "Offered acquisition", "Property only", "Site lead"]);
const openDecisions = new Set(["Investigate", "Shortlist", "Reserve", "Hold", "Suggest drop"]);

/** Derive current diligence membership while retaining the register's evidence and visit plan. */
export function acquisitionReview(review: OpportunitySite | undefined, site: Site): OpportunitySite | undefined {
  if (!review || !openDecisions.has(review.primary.disposition)) return review;
  if (purchaseRoutes.has(review.primary.route) && site.charging?.fitReview?.status === "insufficient") {
    return {...review, primary:{...review.primary, disposition:"Suggest drop", rank:null, dropReason:"Lot too small",
      next:site.charging.fitReview.next, rationale:site.charging.fitReview.next}};
  }
  if (purchaseRoutes.has(review.primary.route) && site.charging?.fitReview?.status === "unmeasured") {
    if (!["Shortlist","Investigate"].includes(review.primary.disposition)) return review;
    return {...review, primary:{...review.primary, disposition:"Investigate", rank:null, next:site.charging.fitReview.next}};
  }
  const prices = acquisitionPrice({...site, opportunityReview:review});
  const availabilityBlocked = prices.conflict || prices.primary?.kind === "historical" || prices.primary?.kind === "withdrawn";
  const available = !availabilityBlocked && !site.listing_removed &&
    !/seller availability/i.test(site.chargingHold ?? "") &&
    site.stage_group !== "dropped" && !/dropped|off[ -]?market/i.test(site.stage ?? "");
  const screened=site.charging?.utility;
  const offer = site.charging?.offerCase;
  const preliminary = site.charging?.preliminary;
  const priorLayout = screened
    ? screened.terms === "purchase" && screened.qualifying >= 4 && headlineLayout(preliminary, screened.key)
    : diligenceLayout(decisionEstimate(preliminary,site.charging?.decisionFootprint), true);
  // Older records can still qualify at their filed price, without a seller discount.
  const priorScreen = priorLayout && (prices.comparable == null || priorLayout.ledger.inputs?.price === prices.comparable);
  const working=site.charging?.workingLayout;
  // An approved drawing cannot qualify on another layout's estimate or offer.
  const shared = working && working.status==="priced" && working.stalls>=4 &&
    working.support!=="conditional" && working.baseCost!=null && working.higherCost!=null &&
    working.benchmark!=null && working.price===prices.comparable &&
    (working.baseCost<=working.benchmark ||
      (offer?.key==="working/"+working.mixId && offer.ask===prices.comparable));
  const qualifies = available && purchaseRoutes.has(review.primary.route) &&
    (working || review.workingLayout ? shared : (offer && offer.ask === prices.comparable) || priorScreen);
  if (!qualifies && review.primary.disposition !== "Shortlist") return review;
  const {dropReason, ...primary} = review.primary;
  const concern = site.pendingDropReason || (primary.disposition === "Suggest drop" && (dropReason || primary.rationale))
    || site.suggested_drop || (site.pendingDrop && "Drop proposal awaiting review");
  const {shortlistConcern: _previousConcern, ...source} = review;
  return {...source, ...(qualifies && concern ? {shortlistConcern:concern} : {}),
    primary:{...primary, disposition:qualifies ? "Shortlist" : "Investigate", rank:null}};
}
