import { isOperatingMarket } from "./screen";

export type PipelineTrack = "charging" | "service" | "filed";

export function pipelineTrack(disposition?:string):PipelineTrack {
  if(disposition==="Service diligence") return "service";
  if(["Dropped","Archive listing","Outside mandate","Off-market prospect"].includes(disposition??"")) return "filed";
  return "charging";
}


/** Eligibility for charging-layout review on the site's ordinary record or ledger. */
export function showsExpansionReview(deal:import("../types").DealProps) {
  return deal.kind==="pipeline" && isOperatingMarket(deal.city) && deal.stage_group!=="dropped" &&
    !/dropped|off[ -]?market/i.test(deal.stage || "") && (deal.pipelineTrack ?? pipelineTrack(deal.opportunityReview?.primary.disposition))==="charging";
}
