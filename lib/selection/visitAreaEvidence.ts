import type { VisitSourceFacts } from "./visitRecommendations";

export function hasAreaEvidence(facts: VisitSourceFacts) {
  if (!facts.serviceAreaPolygon?.trim()) return false;
  if (facts.serviceAreaMethod === "reviewed-frame") {
    const range = facts.serviceAreaDistanceRangeMi;
    if (!facts.serviceAreaFrame || !range || range.length !== 2 || !range.every(Number.isFinite) ||
      range[0] < 0 || range[1] < range[0] || facts.serviceAreaDistanceMi != null) return false;
    return facts.serviceArea === "inside" ? range[1] === 0 :
      facts.serviceArea === "near_0_5" ? range[0] > 0 && range[1] <= 5 :
      facts.serviceArea === "near_5_10" ? range[0] > 5 && range[1] <= 10 :
      facts.serviceArea === "outside" && range[0] > 10;
  }
  if (facts.serviceAreaDistanceRangeMi || facts.serviceAreaFrame) return false;
  const distance = facts.serviceAreaDistanceMi;
  if (distance == null || !Number.isFinite(distance) || distance < 0) return false;
  const band = distance === 0 ? "inside" : distance <= 5 + 1e-9 ? "near_0_5" : distance <= 10 + 1e-9 ? "near_5_10" : "outside";
  return facts.serviceArea === band;
}
