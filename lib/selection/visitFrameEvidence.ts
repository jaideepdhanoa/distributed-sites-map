import { usableOutline, type Assessment, type Bounds } from "../spaces/options";
import { spaceIdentity } from "../spaces/spaceIdentity";
import type { SiteCoverage } from "./opportunity";

type Review = {row: Assessment; reviewedOn: string};
export type VisitFrameProof = {
  frameId: string; layoutRevision: string; reviewedOn: string; countyCheckedOn: string;
  countySource: string; layoutSource: string; imageDate?: string | null; bounds: Bounds;
};

// These are the counties' published hosted GIS tenants. A generic map or parcel
// lookup centered on the same doubtful pin cannot independently identify a site.
const hostedAssessor = new Set([
  "services.arcgis.com/JMAJrTsHNLrSsWf5", "services1.arcgis.com/F1v0ufATbBQScMtY", "www.ocgis.com/arcpub",
]);
const normalized = (s: string) => s.toUpperCase().replace(/[-\s]/g, "");
function parcelRecord(source: URL, county: string, offeredApn?: string) {
  if (source.protocol !== "https:" || source.username || source.password || source.port) return false;
  const authority = source.hostname + "/" + source.pathname.split("/")[1];
  if (!source.hostname.endsWith(".gov") && !hostedAssessor.has(authority)) return false;
  if (!/\/(?:MapServer|FeatureServer)\/\d+\/query\/?$/i.test(source.pathname)) return false;
  const where = source.searchParams.get("where") || "";
  const parcel = /^(?:apn|parcel(?:id|_id|no|_no)?|folio|assessment_no)\s*=\s*'([\w-]+)'$/i.exec(where)?.[1];
  if (!parcel) return false;
  if (offeredApn?.trim() && normalized(offeredApn) !== normalized(parcel)) return false;
  return county.split(/[·,.;]/).some(token => normalized(token) === normalized(parcel));
}

function checkedDate(value?: string) {
  if (!value || !/^\d{4}-\d\d-\d\d$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value;
}

/** Bind the current review to its filed, parcel-identified annotated aerial.
 * The entire frame is the geographic uncertainty envelope, never a parcel pin. */
export function reviewedVisitFrame(siteId: string, city: string, coverage: SiteCoverage | undefined,
  filed: Review | null | undefined, current: Review | null | undefined, offered: {apn?: string; address?: string} = {}): VisitFrameProof | undefined {
  const identity = spaceIdentity(siteId);
  if (identity?.kind !== "pipeline" || identity.market !== city || !coverage ||
    coverage.countyStatus !== "Address matched" || !coverage.countySource || !checkedDate(coverage.reviewedOn) ||
    !filed || !current || !checkedDate(filed.reviewedOn) || !checkedDate(current.reviewedOn)) return;
  // The county may match one item in a larger offering. A single frame only
  // locates that item until the other offered parcels are independently scoped.
  const scope = [coverage.county,coverage.space,current.row.summary].join(" ");
  if (/offer(?:ing)? (?:also (?:names|includes)|covers (?:several|multiple))|(?:second|additional|multiple) (?:offered )?(?:address|parcel)|multi[- ]parcel/i.test(scope)) return;
  const address = offered.address?.trim();
  if (address && /(?:address (?:to come|after nda|(?:is )?(?:withheld|unknown|undisclosed|unconfirmed))|(?:withheld|undisclosed) (?:street )?address)/i.test(address)) return;
  const streetNumber = address?.match(/^(\d+[a-z]?)\b/i)?.[1];
  const countyNumber = coverage.county.split("·")[1]?.trim().match(/^(\d+[a-z]?)\b/i)?.[1];
  if (streetNumber && countyNumber && streetNumber.toUpperCase() !== countyNumber.toUpperCase()) return;
  let county: URL, layout: URL;
  try { county = new URL(coverage.countySource); layout = new URL(coverage.layoutSource); } catch { return; }
  if (!parcelRecord(county, coverage.county, offered.apn) || layout.protocol !== "https:" ||
    !["distributedsites.com","www.distributedsites.com"].includes(layout.hostname) || layout.username || layout.password || layout.port ||
    layout.pathname !== "/space-review" || layout.searchParams.getAll("site").length !== 1 || layout.searchParams.get("site") !== siteId) return;
  const image = filed.row.image, active = current.row.image;
  const countyName = coverage.county.split(".")[0].trim().toLowerCase();
  const overlaySource = image?.source.split(/;\s*parcel:\s*/i)[1]?.trim().toLowerCase();
  // A known cadastral overlay locates the reviewed area even when the imagery
  // publisher leaves its exposure date unspecified. It dates no operating fact.
  const datedOrCadastral = image && (image.date ? checkedDate(image.date) && image.date <= filed.reviewedOn :
    countyName.length > 3 && (overlaySource === countyName || overlaySource === countyName + " assessor"));
  if (filed.row.status !== "reviewed" || current.row.status !== "reviewed" || filed.row.cohort !== "active" || current.row.cohort !== "active" ||
    !image || !active || image.kind || active.kind || !image.source.trim() || !datedOrCadastral ||
    !image.bounds || !active.bounds || image.id !== active.id || image.src !== active.src || image.date !== active.date ||
    image.source !== active.source || active.width !== image.width || active.height !== image.height ||
    !image.bounds.every((v,i) => Number.isFinite(v) && v === active.bounds![i])) return;
  if (![filed.row,current.row].every(row => row.zones.some(zone => zone.kind !== "clear" && usableOutline(zone.points)))) return;
  return {frameId:image.id, layoutRevision:current.row.revision, reviewedOn:current.reviewedOn, countyCheckedOn:coverage.reviewedOn,
    countySource:coverage.countySource, layoutSource:coverage.layoutSource, imageDate:image.date || null, bounds:image.bounds};
}
