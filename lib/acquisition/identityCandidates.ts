import type { AcquisitionSite } from "./serverTypes";

type Property = Pick<AcquisitionSite, "id" | "market" | "name" | "address" | "recordKind">;
const abbreviations: Record<string,string> = { street:"st", road:"rd", avenue:"ave", boulevard:"blvd", drive:"dr", lane:"ln" };
const separators = new RegExp("[^\\p{L}\\p{N}]+", "gu");
function comparable(value: string | null) {
  const words = (value ?? "").normalize("NFKC").toLowerCase().replace(separators, " ").trim().split(/\s+/);
  return words.map(w => abbreviations[w] ?? w).join(" ");
}
export function matchHint(a: Property, b: Property) {
  if (b.id === a.id || b.recordKind === "example" || a.recordKind === "example") return null;
  const market = comparable(a.market);
  if (!market || market === "unassigned" || market !== comparable(b.market)) return null;
  const address = comparable(a.address);
  if (address && address === comparable(b.address)) return "Matching address";
  const name = comparable(a.name);
  if (name.length >= 5 && name !== "review source item" && name === comparable(b.name)) return "Matching property name";
  return null;
}

export function propertyCandidates<T extends Property>(site:T, sites:T[], query:string, reviewed:Set<string>) {
  const search = comparable(query);
  return sites.flatMap(other => {
    if (other.id === site.id) return [];
    const hint = matchHint(site, other);
    const hasReview = reviewed.has(other.id);
    const text = comparable([other.name, other.address, other.market].join(" "));
    const matched = search ? text.includes(search) : hint || hasReview;
    if (!matched || (other.recordKind === "example" && !hasReview)) return [];
    return [{ site:other, hint: hint || (hasReview ? "Reviewed relationship" : null), rank: hasReview ? 0 : hint === "Matching address" ? 1 : hint ? 2 : 3 }];
  }).sort((a,b) => a.rank - b.rank || a.site.name.localeCompare(b.site.name) || a.site.id.localeCompare(b.site.id));
}
