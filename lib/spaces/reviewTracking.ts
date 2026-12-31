import { z } from "zod";
import { isolatedKey } from "@/lib/preview/safety";
import { redisCommand } from "@/lib/redisCommand";

const dayMs = 24 * 60 * 60 * 1000;
const tracking = z.object({
  status: z.enum(["queued", "blocked", "reviewed", "retry"]),
  firstSeenAt: z.string(), queuedAt: z.string(), reviewedAt: z.string().nullable(),
  lastAttemptAt: z.string().nullable(), nextCheckAt: z.string().nullable(), reason: z.string().nullable(),
  reviewSource: z.enum(["Ground photos", "Google Street View"]).nullable(),
  browserReviewAt: z.string().nullable(), browserCompletedVersion: z.string().nullable(),
  browserInputAt: z.string().nullable().optional(), browserInputVersion: z.string().nullable().optional(),
  browserParcelVersion: z.string().optional(), browserImages: z.string().optional(), browserEvidenceChangedAt: z.string().optional(),
  browserPanos:z.string().optional(), browserPanoramaId:z.string().regex(/^[\w-]{1,160}$/).optional(),
  screenedInputs: z.boolean().default(false),
  inputVersion: z.string(), changedAt: z.string(),
});
type Stored = z.infer<typeof tracking>;
export type SiteReviewTracking = Omit<Stored, "inputVersion" | "changedAt" | "browserReviewAt" | "browserCompletedVersion" | "screenedInputs" | "browserInputAt" | "browserInputVersion" | "browserParcelVersion" | "browserImages" | "browserPanos"> & {overdue: boolean; staleBrowserAttemptAt:string|null};

export type ReviewObservation = {
  id: string;
  inputVersion: string;
  browserParcelVersion?: string;
  panorama?: {id:string|null; newer:boolean};
  blocked?: string;
  previousReviewAt?: string;
  browser?: {status: string; reviewedAt: string; note: string; viewCount: number; latestFollowUp?: {checkedAt:string}};
  attemptedAt?: string;
  deferred?: boolean;
  receipt?: {
    status: "reviewed" | "no-source" | "unavailable" | "unconfigured";
    checkedAt?: string;
    nextCheckAt?: string;
    reviewedAt?: string;
    findings?: readonly {alignment?:string; imageDigest?:string}[];
    reason?: string;
  };
};

function iso(value?: string | null) {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function retryReason(code?: string) {
  switch (code) {
    case "file-read": return "Filed image could not be read.";
    case "image-decode": return "Image could not be decoded.";
    case "street-image": return "Street photograph could not be loaded.";
    case "street-coverage": return "The street-photo catalog could not complete the coverage search.";
    case "time-budget": return "The review reached its time limit.";
    case "model-unconfigured": return "The image-review model is not configured.";
    case "model-authentication": return "The image-review service rejected its credentials.";
    case "model-billing": case "model-budget-denied": return "The image-review budget is unavailable.";
    case "model-policy-denied": case "model-forbidden": case "model-access-denied": return "The image-review service denied access.";
    case "model-rate-limit": return "The image-review service reached its rate limit.";
    case "model-validation": case "model-incomplete": return "The image review returned incomplete evidence.";
    case "storage": return "The review result could not be stored.";
    default: return "The image-review service could not finish this attempt.";
  }
}

/** The sweep first observes a site when it enters the inventory. Never backdate intake or a model review. */
export function reconcileReview(previous: Stored | null, observation: ReviewObservation, observedAt: string): Stored | null {
  const {inputVersion, receipt} = observation;
  if (previous && previous.changedAt > observedAt) return previous;
  // A late-running attempt on an old address or photo set must not replace the newer queue entry.
  if (observation.attemptedAt && previous?.inputVersion !== inputVersion) return previous;
  const changedInputs = inputVersion !== previous?.inputVersion;
  const browser = observation.browser;
  const browserReviewedAt = browser?.status === "inspected" && browser.viewCount > 0 ? iso(browser.reviewedAt) : null;
  const browserCoversInputs = Boolean(browserReviewedAt && (
    browserReviewedAt !== previous?.browserReviewAt || previous?.browserCompletedVersion === inputVersion));
  const reopened = !browserCoversInputs && !receipt && !observation.blocked &&
    (previous?.status === "reviewed" || previous?.status === "blocked");
  const checkedAt = observation.attemptedAt || receipt?.checkedAt;
  const observedBrowserAt=iso(browser?.latestFollowUp?.checkedAt ?? browser?.reviewedAt);
  const lastAttemptAt = [previous?.lastAttemptAt, iso(checkedAt), observedBrowserAt]
    .filter((d): d is string => Boolean(d)).sort().at(-1) ?? null;
  const reviews = [
    {at:previous?.reviewedAt, source:previous?.reviewSource},
    {at:iso(observation.previousReviewAt), source:"Ground photos" as const}, {at:iso(receipt?.reviewedAt), source:"Ground photos" as const},
    {at:browserReviewedAt, source:"Google Street View" as const},
  ].filter(review => review.at).sort((a,b)=>a.at!.localeCompare(b.at!));
  const latestReview = reviews.at(-1);
  let status: Stored["status"] = "queued", reason: string | null = null;
  if ((receipt?.status === "reviewed" && !receipt.reason) || browserCoversInputs) {
    status = "reviewed";
  } else if (observation.blocked || receipt?.status === "no-source") {
    status = "blocked";
    const hold = observation.blocked || "No dated, usable ground photo was found at the identified site.";
    reason = browser?.note && browser.status !== "inspected" ? hold + " " + browser.note : hold;
  } else if (receipt || observation.deferred) {
    status = "retry";
    reason = observation.deferred ? "The photo review will resume in a later pass." : retryReason(receipt?.reason);
    if (receipt?.status === "reviewed") reason = "Some imagery was reviewed. " + reason;
  } else if (!changedInputs && previous?.status === "retry") {
    status = "retry";
    reason = previous.reason;
  }
  // Remember the input version of *each actual browser attempt*, including a partial or failed lookup.
  // A scheduled catalog refresh on the same receipt cannot silently mark changed inputs as inspected.
  let browserInputAt=previous?.browserInputAt ?? previous?.browserReviewAt ?? null;
  let browserInputVersion=previous?.browserInputVersion ?? previous?.browserCompletedVersion ?? null;
  // Seed older receipts on first observation. Keep the set through source outages and partial
  // refreshes so a returning photo, changed text or a renewed cache entry cannot wake the queue.
  let browserParcelVersion=previous?.browserParcelVersion;
  let browserImages=previous?.browserImages;
  let browserEvidenceChangedAt=previous?.browserEvidenceChangedAt;
  let browserPanos=previous?.browserPanos;
  let browserPanoramaId=previous?.browserPanoramaId;
  if(observation.browserParcelVersion && observedBrowserAt && (!browserInputAt || observedBrowserAt>=browserInputAt)) {
    const images=new Set(browserImages?.split(",").filter(Boolean));
    const before=images.size;
    if(receipt?.status==="reviewed") for(const item of receipt.findings ?? []) {
      if(item.alignment==="matched" && item.imageDigest && /^[a-f0-9]{64}$/.test(item.imageDigest)) images.add(item.imageDigest);
    }
    const reviewedAt=iso(browser?.reviewedAt);
    const photoAt=iso(receipt?.reviewedAt);
    const newReview=browserInputAt && reviewedAt && reviewedAt>browserInputAt;
    if(newReview) {
      browserEvidenceChangedAt=undefined;
      browserPanoramaId=undefined;
    } else if(browserParcelVersion && (browserParcelVersion!==observation.browserParcelVersion ||
      (images.size>before && photoAt && photoAt>observedBrowserAt))) {
      browserEvidenceChangedAt=observedAt;
      if(browserParcelVersion!==observation.browserParcelVersion) browserPanoramaId=undefined;
    }
    // Store only permitted panorama IDs. Absence seeds an empty baseline but never erases
    // a prior ID. Repeated or rotating IDs do not count as newly discovered coverage.
    if(observation.panorama) {
      const {id,newer}=observation.panorama;
      const seen=new Set(browserPanos?.split(",").filter(Boolean));
      if(id && !seen.has(id)) {
        if(!newReview && browserPanos!==undefined && (!seen.size || newer)) {
          browserEvidenceChangedAt=observedAt;
          browserPanoramaId=id;
        }
        seen.add(id);
      }
      browserPanos=[...seen].join(",");
    }
    browserParcelVersion=observation.browserParcelVersion;
    browserImages=[...images].sort().join(",");
  }
  if(observedBrowserAt && (!browserInputAt || observedBrowserAt>browserInputAt)) {
    browserInputAt=observedBrowserAt;
    browserInputVersion=inputVersion;
  }
  const next: Stored = {
    inputVersion, status, reason, firstSeenAt: previous?.firstSeenAt ?? observedAt,
    queuedAt: changedInputs || reopened ? observedAt : previous!.queuedAt,
    lastAttemptAt, reviewedAt: latestReview?.at ?? null, reviewSource: latestReview?.source ?? null,
    browserReviewAt: browserReviewedAt ?? previous?.browserReviewAt ?? null,
    browserInputAt,browserInputVersion,browserParcelVersion,browserImages,browserEvidenceChangedAt,browserPanos,browserPanoramaId,
    browserCompletedVersion: browserCoversInputs ? inputVersion : null,
    screenedInputs: receipt?.status === "no-source" || (receipt?.status === "reviewed" && !receipt.reason) ||
      (!changedInputs && previous?.screenedInputs === true),
    nextCheckAt: receipt?.nextCheckAt ?? null,
    changedAt: previous?.changedAt ?? observedAt,
  };
  if (previous && Object.entries(next).every(([k,v]) => previous[k as keyof Stored] === v)) return previous;
  return {...next, changedAt: observedAt};
}

export function displayReviewTracking(stored: Stored, now = Date.now(), includePanorama=false): SiteReviewTracking {
  const {inputVersion: _version, changedAt: _changed, browserReviewAt: _browser,
    browserCompletedVersion: _browserVersion, screenedInputs: _screened, browserInputAt, browserInputVersion,
    browserParcelVersion: _parcel, browserImages: _images, browserPanos: _panos, browserPanoramaId, ...record} = stored;
  const attemptAt=browserInputAt ?? _browser;
  const baseline=browserInputVersion ?? _browserVersion;
  return {...record,...(includePanorama && browserPanoramaId ? {browserPanoramaId} : {}),
    staleBrowserAttemptAt:attemptAt && baseline!==_version ? attemptAt : null, overdue: (record.status === "queued" || record.status === "retry") &&
    now - Date.parse(record.queuedAt) >= dayMs};
}

const storeKey = () => isolatedKey("space-review-tracking:v1");
const batchSize = 128;

async function readBatch(ids: string[]) {
  const raw = await redisCommand(["HMGET", storeKey(), ...ids]);
  if (!Array.isArray(raw) || raw.length !== ids.length) throw Error("Site review tracking is unavailable.");
  return raw.map((value: unknown) => {
    if (value === null) return {raw: "", record: null};
    if (typeof value !== "string") throw Error("Site review tracking is unreadable.");
    return {raw: value, record: tracking.parse(JSON.parse(value))};
  });
}

export async function readReviewTracking(ids: string[],includePanorama=false) {
  const tracked = new Map<string, SiteReviewTracking>();
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const batch = ids.slice(offset, offset + batchSize);
    const records = await readBatch(batch);
    records.forEach(({record}, i) => { if (record) tracked.set(batch[i], displayReviewTracking(record,Date.now(),includePanorama)); });
  }
  return tracked;
}

// None of these small, per-site records expire with the imagery cache.
// Compare before writing each field so overlapping workers cannot overwrite a newer observation.
const compareAndSet = `
local changed = 0
for i = 1, #ARGV, 3 do
  local old = redis.call('HGET', KEYS[1], ARGV[i])
  if (old or '') == ARGV[i+1] then
    redis.call('HSET', KEYS[1], ARGV[i], ARGV[i+2])
    changed = changed + 1
  end
end
return changed`;

export async function saveReviewTracking(observations: ReviewObservation[], observedAt: string) {
  const schedule = new Map<string,Pick<Stored,"screenedInputs"|"queuedAt"|"lastAttemptAt">>();
  for (let offset = 0; offset < observations.length; offset += batchSize) {
    let batch = observations.slice(offset, offset + batchSize);
    // Re-read contested writes before resolving them against the winner.
    for (let attempt = 0; attempt < 3; attempt++) {
      const records = await readBatch(batch.map(item => item.id));
      const fields: string[] = [];
      const updates = batch.filter((item, i) => {
        const {record, raw} = records[i];
        const next = reconcileReview(record, item, observedAt);
        if (next) schedule.set(item.id,{screenedInputs:next.screenedInputs,queuedAt:next.queuedAt,lastAttemptAt:next.lastAttemptAt});
        if (!next || record === next) return false;
        fields.push(item.id, raw, JSON.stringify(next));
        return true;
      });
      if (!fields.length) break;
      const written = await redisCommand(["EVAL", compareAndSet, 1, storeKey(), ...fields]);
      if (typeof written !== "number") throw Error("Site review tracking could not be saved.");
      if (written === updates.length) break;
      if (attempt === 2) throw Error("Site review tracking changed concurrently. Retry the sweep.");
      batch = updates;
    }
  }
  return schedule;
}
