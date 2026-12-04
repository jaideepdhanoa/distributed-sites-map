import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";

export const decisions = { pursue: "Pursue", hold: "Hold", pass: "Pass" } as const;
export const systemNames: Record<string, string> = {
  sheets: "Spreadsheet", asana: "Asana", gmail: "Email", manual: "Team entry",
};
export function displayDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? value + "T12:00:00Z" : value);
  return Number.isNaN(date.valueOf()) ? "—" : date.toLocaleDateString("en-US", {
    month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
  });
}
export function isFirstPass(site: AcquisitionSite) {
  return site.recordKind === "lead" && !site.decision && !site.sourceStatus &&
    site.sources.some(s => s.isCurrent && (s.sourceSystem === "asana" || s.sourceSystem === "manual" || s.sourceSystem === "gmail"));
}
export function siteStatus(site: AcquisitionSite) {
  if (site.recordKind === "example") return "Example";
  if (site.recordKind === "unresolved") return "Needs identification";
  return site.decision ? decisions[site.decision] : site.sourceStatus || (isFirstPass(site) ? "Awaiting review" : "Imported lead");
}
export type WriteResult = { siteId?: string; version?: number };
export type Mutate = (endpoint: string, body: object, key: string) => Promise<WriteResult>;
export function externalSource(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
