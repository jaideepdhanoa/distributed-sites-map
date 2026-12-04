import type { AcquisitionSite } from "./serverTypes";

type Property = Pick<AcquisitionSite, "id" | "market" | "name" | "address" | "recordKind">;
const abbreviations: Record<string,string> = { street:"st", road:"rd", avenue:"ave", boulevard:"blvd", drive:"dr", lane:"ln" };
const separators = new RegExp("[^\\p{L}\\p{N}]+", "gu");
const marketNames: Record<string,string> = {
  phx: "phoenix", las: "las vegas", mia: "miami", phl: "philadelphia", lhr: "london", lon: "london", msp: "minneapolis",
};
const streetEnds = new Set(["st","rd","ave","blvd","dr","ln"]);
function comparable(value: string | null) {
  const words = (value ?? "").normalize("NFKC").toLowerCase().replace(separators, " ").trim().split(/\s+/);
  return words.map(w => abbreviations[w] ?? w).join(" ");
}
function marketName(value:string) {
  const key = comparable(value);
  return marketNames[key] ?? key;
}
function numberedStreet(address:string) {
  const words = address.split(" ");
  if (!/^\d+[a-z]?$/.test(words[0])) return "";
  const end = words.findIndex((word, index) => index >= 2 && streetEnds.has(word));
  return end >= 2 ? words.slice(0,end + 1).join(" ") : "";
}
export function matchHint(a: Property, b: Property) {
  if (b.id === a.id || b.recordKind === "example" || a.recordKind === "example") return null;
  const market = marketName(a.market);
  if (!market || market === "unassigned" || market !== marketName(b.market)) return null;
  const address = comparable(a.address);
  if (address && address === comparable(b.address)) return "Matching address";
  const street = numberedStreet(address);
  if (street && street === numberedStreet(comparable(b.address))) return "Matching street; check unit or parcel";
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
