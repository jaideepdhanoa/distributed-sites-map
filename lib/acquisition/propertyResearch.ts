import type {DeskAssessmentView} from "./depotDeskTypes";
export type ResearchCategory = "parcel" | "imagery" | "access" | "power";
export type ResearchBasis = "reported" | "mapped" | "verified" | "disputed" | "open";

export type PropertyResearchFinding = {
  label: string;
  value: string;
  basis: ResearchBasis;
  source: string;
  date: string | null;
  href: string | null;
  premises: string;
  thumbnail?: string;
  revision?: string;
  kind?: "county-parcel-candidate";
  parcelRef?: {apn:string;county:string};
};

export type ResearchGroup = { key: ResearchCategory; findings: PropertyResearchFinding[] };
export type ResearchSourceDocument = {
  field: string;
  text: string;
  documentHref: string | null;
  source: string;
  sourceHref: string | null;
  date: string | null;
  revision: string;
  premises: string;
};
export type PropertyResearchResult = { categories: ResearchGroup[]; sourceDocuments?: ResearchSourceDocument[] };
export type LinkedCharging = { stalls: number | null; costPerCharge: number | null; basis: string; href: string };
export type PropertyResearchView = PropertyResearchResult & {
  deskAssessments?: DeskAssessmentView[];
  offerComparison?: import("./propertyOffers").PropertyOffer[];
  siteId: string;
  schemaReady?: boolean;
  status: "pending" | "ready" | "failed";
  checkedAt: string | null;
  linkedCharging: LinkedCharging | null;
  outline?: import("./parcelOutline").ParcelOutline | null;
};

export function emptyPropertyResearch(): PropertyResearchResult {
  return { categories: (["parcel", "imagery", "access", "power"] as const).map(key => ({ key, findings: [] })) };
}

export function addResearchFinding(report: PropertyResearchResult, key: ResearchCategory, finding: PropertyResearchFinding) {
  const group = report.categories.find(row => row.key === key)!;
  group.findings.push(finding);
}

// Click-through links are evidence, never automatic image or listing requests.
export function researchSourceUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
