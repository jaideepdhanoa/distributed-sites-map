type ReviewSite = {
  id: string; cohort?: string; serviceArea?: string; operating?: string; businessType?: string;
  physicalSiteId?: string; linkedSiteIds?: readonly string[];
};
export type ReviewJob = ReviewSite & { ground: boolean };

/** The acquisition cohort and evidence of a trading wash are separate fields. */
export function priorityWash(site: ReviewSite): boolean {
  if (site.cohort !== "active" || site.serviceArea !== "inside") return false;
  const business = (site.businessType || "").toLowerCase().replace(/[_-]/g, " ");
  if (!/\b(?:car\s?wash(?:es)?|wash|self serv(?:e|ice))\b/.test(business) ||
      /\b(?:truck|laundry|vacant|former|closed|proposed|mobile)\b/.test(business)) return false;
  const evidence = (site.operating || "").trim().toLowerCase();
  if (/\?|\b(?:closed|vacant|former|unknown|unclear|unconfirmed|unverified|planned|proposed|possibly|appears|verify|assumed|unproven)\b|\b(?:not|no longer)\s+(?:currently\s+)?(?:open|active|operating|a wash)|\bno\s+(?:operating|evidence)\b/.test(evidence)) return false;
  return /^(?:yes|open|active|operating)\b|\b(?:currently (?:open|operating)|operating (?:car )?wash|(?:wash|business) (?:is )?(?:open|operating)|open for business|confirmed (?:open|operating))\b/.test(evidence);
}

function orderKey(job: ReviewJob) {
  // Keep the legacy 0:/1: cursor order for ordinary jobs, including persisted cursors before this priority existed.
  return (priorityWash(job) ? "!" : "") + (job.ground ? "0:" : "1:") + job.id;
}

/** Rows without verified parcel identity remain records; they cannot establish a distinct physical-site count. */
export function spaceCoverage(rows: readonly ReviewSite[]) {
  const groups = new Set<string>();
  let recordsOnVerifiedSites = 0, unresolvedLinkedRecords = 0, unlinkedRecords = 0;
  for (const row of rows) {
    if (row.physicalSiteId) {
      groups.add(row.physicalSiteId);
      recordsOnVerifiedSites++;
    } else if (row.linkedSiteIds?.length) {
      unresolvedLinkedRecords++;
    } else {
      unlinkedRecords++;
    }
  }
  return { records: rows.length, verifiedPhysicalSites: groups.size, recordsOnVerifiedSites, unresolvedLinkedRecords, unlinkedRecords };
}

/** The cursor is a stable key, so removal or insertion never pins retries to the first site. */
export function nextGroundJobs<T extends ReviewJob>(jobs: T[], cursor: string | null, limit: number) {
  const sorted = [...jobs].sort((a,b) => orderKey(a) < orderKey(b) ? -1 : orderKey(a) > orderKey(b) ? 1 : 0);
  const next = cursor ? sorted.findIndex(job => orderKey(job) > cursor) : 0;
  const start = next < 0 ? 0 : next;
  return [...sorted.slice(start),...sorted.slice(0,start)].slice(0,limit).map(job => ({job,cursor:orderKey(job)}));
}
