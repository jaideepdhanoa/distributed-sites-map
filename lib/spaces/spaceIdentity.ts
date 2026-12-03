import { isExcludedSite } from "@/lib/alerts/excluded";

export function spaceIdentity(id: string) {
  if (isExcludedSite(id)) return null;
  const deal = /^PIPE-(PHX|LAS|MIA|SNA)-\d{4,}$/.exec(id);
  if (deal) return { kind: "pipeline" as const, market: deal[1] };
  const site = /^WB-(PHX|LAS|MIA|SNA)-\d+$/.exec(id) ?? /^(PHX|LAS|MIA|SNA)-U\d{1,6}$/.exec(id);
  return site ? { kind: "universe" as const, market: site[1] } : null;
}
