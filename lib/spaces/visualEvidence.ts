import { z } from "zod";
import type { SitePhoto } from "../types";
import type { Zone } from "./options";

export const privatePhotoPath = /^\/api\/data\/photos\/([a-f0-9]{20}\.(?:jpe?g|webp|png))$/;
const googleImagery = /google[\s_-]*(?:maps|earth|street)|street[\s_-]*view|streetviewpixels|ggpht\.com|maps\.google|maps\.googleapis\.com/i;
const groundRoles = ["access_spare", "street_level", "building", "electrical", "listing"] as const;
const groundSources = new Set(["site_visit", "broker_listing", "broker_email", "mapillary", "other"]);
export type FiledPhoto = { name: string; photo: SitePhoto };

export const groundReviewSchema = z.object({
  photos: z.array(z.object({
    src: z.string().regex(privatePhotoPath),
    role: z.enum(groundRoles),
    source: z.enum(["site_visit", "broker_listing", "broker_email", "mapillary", "other"]),
    permission: z.enum(["team_owned", "licensed"]),
    date: z.string().regex(/^(?:\d{4}-\d{2}-\d{2})?$/),
  })).min(1).max(6),
  findings: z.array(z.object({
    area: z.string().trim().min(1).max(100),
    observation: z.string().trim().min(1).max(440),
    effect: z.enum(["candidate", "obstruction", "unlocated"]),
    photo: z.string().regex(privatePhotoPath),
  })).max(24),
}).refine(review => {
  const sources = new Set(review.photos.map(photo => photo.src));
  return sources.size === review.photos.length && review.findings.every(finding => sources.has(finding.photo));
}, "Each observation must reference a supplied ground photo.");
export type GroundReview = z.infer<typeof groundReviewSchema>;

/** Reconstruct the original CC-licensed asset from independently agreeing fields, including older workbook imports normalized as "other". */
export function mapillaryEvidence(photo: SitePhoto) {
  if (!["mapillary","other"].includes(photo.source || "") || photo.role !== "street_level" || photo.visibility !== "map") return null;
  const caption = photo.caption || "", credit = photo.attribution || "";
  const author = /^©\s*(.+?)\s*\/\s*Mapillary\s*\(CC BY-SA(?: 4\.0)?\)\s*$/iu.exec(credit)?.[1]?.trim();
  const id = /\bMapillary\s+(\d{1,24})(?=[\s;,])/i.exec(caption)?.[1];
  const original = /https:\/\/www\.mapillary\.com\/app\/\?pKey=(\d{1,24})(?=$|[\s.,;])/i.exec(caption)?.[1];
  const captured = /\bcaptured\s+(\d{4}-\d\d-\d\d)\s+by\s+/i.exec(caption);
  if (!author || !id || id !== original || !captured || captured[1] !== photo.as_of ||
      !Number.isFinite(Date.parse(captured[1])) || new Date(captured[1]).toISOString().slice(0,10) !== captured[1] ||
      !privatePhotoPath.test(photo.view_url || "") || /\bgoogle\b/i.test(credit+" "+caption)) return null;
  const after = caption.slice(captured.index+captured[0].length);
  if (!after.startsWith(author) || !/^[.;,\s]/.test(after.slice(author.length))) return null;
  return {credit, sourceUrl:"https://www.mapillary.com/app/?pKey="+id,licenseUrl:"https://creativecommons.org/licenses/by-sa/4.0/"};
}

export function authorizedPhoto(photo: SitePhoto): FiledPhoto | null {
  const mapillary = mapillaryEvidence(photo);
  if (mapillary) photo = {...photo,source:"mapillary",analysis_permission:"licensed",analysis_permission_ref:mapillary.sourceUrl};
  else if (photo.source === "mapillary" || /mapillary/i.test([photo.attribution,photo.caption,photo.analysis_permission_ref].join(" "))) return null;
  // Visibility is permission to display to the team. Analysis rights are independently recorded.
  if (!photo.source?.trim() || photo.visibility !== "map" || !photo.analysis_permission_ref?.trim()) return null;
  if (photo.analysis_permission !== "team_owned" && photo.analysis_permission !== "licensed") return null;
  if (photo.source === "google_street_view" || photo.role === "street_frontage" || /\bgoogle\b/i.test(photo.attribution || "") ||
      googleImagery.test([photo.source, photo.attribution, photo.caption, photo.view_url].join(" "))) return null;
  if (photo.analysis_permission === "team_owned" && photo.source !== "site_visit") return null;
  const name = privatePhotoPath.exec(photo.view_url || "")?.[1];
  return name ? { name, photo } : null;
}

export function groundImages(photos: SitePhoto[] = [], selection: "batch" | "all" = "batch"): FiledPhoto[] {
  const eligible = photos.flatMap(photo => {
    const allowed = authorizedPhoto(photo);
    if (!allowed || !groundSources.has(allowed.photo.source || "") ||
        !groundRoles.some(role => role === photo.role)) return [];
    return [allowed];
  }).sort((a, b) => (b.photo.as_of || "").localeCompare(a.photo.as_of || "") || a.name.localeCompare(b.name));
  // Take at least one view of each available role before adding another view of the same kind.
  const first = groundRoles.flatMap(role => eligible.filter(f => f.photo.role === role).slice(0, 1));
  const unique = new Map<string, FiledPhoto>();
  for (const file of [...first, ...eligible]) if (!unique.has(file.name)) unique.set(file.name, file);
  return selection === "all" ? [...unique.values()] : [...unique.values()].slice(0, 6);
}

export const visualFinding = z.object({
  area: z.string().trim().min(1).max(100),
  observation: z.string().trim().min(1).max(440),
  effect: z.enum(["candidate", "obstruction", "unlocated"]),
  image: z.number().int().min(1).max(6),
});

export function groundReport(files: FiledPhoto[], findings: z.infer<typeof visualFinding>[], zones: Zone[]): GroundReview | undefined {
  if (!files.length && !findings.length) return undefined;
  const labels = new Set(zones.map(zone => zone.label));
  const photos = files.map(({ photo }) => ({
    src: photo.view_url,
    role: photo.role,
    source: photo.source,
    permission: photo.analysis_permission,
    date: /^\d{4}-\d{2}-\d{2}$/.test(photo.as_of || "") ? photo.as_of : "",
  }));
  return groundReviewSchema.parse({ photos, findings: findings.map(finding => ({
    area: finding.area,
    observation: finding.observation,
    // An obstruction or opportunity with no aerial anchor cannot establish parcel geometry.
    effect: labels.has(finding.area) ? finding.effect : "unlocated",
    photo: photos[finding.image - 1]?.src,
  })) });
}

/** Preserve the conversion alternative. The operating projection holds the verified count until the obstruction is resolved. */
export function applyGroundObstructions(zones: Zone[], review?: GroundReview): Zone[] {
  return zones.map(zone => {
    const finding = review?.findings.find(item => item.effect === "obstruction" && item.area === zone.label);
    if (!finding || zone.kind === "clear") return zone;
    const check = [zone.check, "Verify the observed conflict before conversion. " + finding.observation].filter(Boolean).join(" ");
    return { ...zone, check: check.slice(0, 600) };
  });
}
