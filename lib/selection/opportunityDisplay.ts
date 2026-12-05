import type { Opportunity, OpportunitySite } from "./opportunity";
import { hasVisitPlan } from "./visitShortlist";

const labels: Record<Opportunity["disposition"], string> = {
  Shortlist: "Acquisition shortlist",
  Investigate: "Investigate charging opportunity",
  "Service diligence": "Service diligence · parked",
  Reserve: "Keep as a backup",
  "Suggest drop": "Proposed removal",
  Hold: "Pause work",
  "Watch availability": "Wait for availability",
  "Archive listing": "Set this listing aside",
  "Outside mandate": "Outside buying criteria",
  Conditional: "Proceed if conditions are met",
  "Off-market prospect": "No active listing",
  Dropped: "Closed opportunity",
};

export function recommendation(option: Opportunity) {
  const rank = option.rank;
  if (rank != null && option.disposition === "Shortlist") return "Acquisition priority #" + rank;
  if (rank != null && option.disposition === "Service diligence") return "Service diligence · parked";
  return labels[option.disposition];
}

export function offeredTransaction(option: Opportunity, scope?: string) {
  return scope && option.route.toLowerCase().includes("acquisition") && scope !== option.route
    ? option.route + " · " + scope : option.route;
}

export function nextDecision(review: OpportunitySite, option = review.primary) {
  if (option.route === review.primary.route && hasVisitPlan(review) && review.visitPlan) {
    return review.visitPlan.decision;
  }
  return option.next;
}
