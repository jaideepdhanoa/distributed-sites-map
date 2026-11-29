import type { DealFeature, DealProps } from "./types";
import type { PipelineTrack } from "./selection/pipelineTrack";
import { resolveSiteLink } from "./siteLink";

/** Record identity uses the authorized dataset. Track and stage change the view only. */
export function explorerDeals(all: DealFeature[], pipeline: boolean, track: PipelineTrack, showHistory: boolean) {
  const allDeals = all.map(({ properties }) => properties);
  const allById = new Map(allDeals.map(deal => [deal.deal_id, deal]));
  const features: DealFeature[] = [];
  const history: DealProps[] = [];
  const byId = new Map<string, DealProps>();
  const byUniverse = new Map<string, DealProps>();
  for (const feature of all) {
    const deal = feature.properties;
    const dealTrack = deal.pipelineTrack ?? "charging";
    const filedDrop = pipeline && track === "charging" && dealTrack === "filed" && deal.stage_group === "dropped";
    if (pipeline && track !== dealTrack && !filedDrop) continue;
    if (deal.stage_group === "dropped") history.push(deal);
    if (filedDrop && !showHistory) continue;
    features.push(feature);
    byId.set(deal.deal_id, deal);
    if (deal.universe_id && !byUniverse.has(deal.universe_id)) byUniverse.set(deal.universe_id, deal);
  }
  return { features, history, byId, byUniverse, allById, allDeals };
}

/** The site-detail endpoint accepts Universe ids. A standalone deal has no related site request. */
export function detailSiteId(selected: string, deal?: Pick<DealProps, "universe_id"> | null, knownSite = false) {
  if (deal) return deal.universe_id || "";
  return knownSite || resolveSiteLink(selected, []).kind === "universe" ? selected : "";
}
