import { z } from "zod";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { type Assessment } from "./options";
import { groundEvidenceSchema } from "./groundEvidence";
import { groundReviewSchema } from "./visualEvidence";
import { spaceIdentity } from "./spaceIdentity";

const sourceDocument = z.string().regex(/^https:\/\/drive\.google\.com\/file\/d\/[A-Za-z0-9_-]+\/view$/);
const percent = z.number().min(0).max(100);
const filedRowSchema = z.object({
  area:z.string().min(1).max(100), edge:z.number().int().min(0).max(39),
  angle:z.union([z.literal(45),z.literal(60),z.literal(90)]), count:z.number().int().min(1).max(100),
  sharedAisle:z.boolean().optional(), offset:z.number().int().min(0).max(99).optional(),
});
export const assessmentSchema = z.object({
  reviewedOn:z.string().regex(/^\d{4}-\d\d-\d\d$/).optional(),
  groundEvidence: groundEvidenceSchema.optional(),
  groundReview: groundReviewSchema.optional(),
  inventory: z.object({parking:z.string().min(1).max(600),ground:z.string().min(1).max(600),operations:z.string().min(1).max(600),bays:z.string().min(1).max(600)}).optional(),
  parcelCases: z.array(z.object({name:z.string().min(1).max(100),condition:z.string().min(1).max(450),period:z.string().trim().min(1).max(160).optional(),approach:z.array(z.tuple([percent,percent])).min(2).max(40).optional(),conversionCost:z.number().nonnegative().optional(),lostAnnualCash:z.number().nonnegative().optional(),rows:z.array(filedRowSchema).min(1).max(12)})).max(8).optional(),
  summary: z.string().min(1).max(1200), status: z.enum(["reviewed", "hold", "needs-image"]),
  recorded: z.number().int().nonnegative().nullable(), baseline: z.enum(["recorded", "unconfirmed", "conflict"]),
  zones: z.array(z.object({
    id: z.string().min(1).max(160).optional(),
    kind: z.enum(["ground", "pad", "parking", "vacuum", "apron", "storage", "bay", "clear"]), label: z.string().max(100),
    points: z.array(z.tuple([percent, percent])).min(3).max(40), check: z.string().max(600).optional(),
    approaches:z.array(z.object({edge:z.number().int().min(0).max(39),id:z.string().trim().min(1).max(200)})).max(40).optional(),
    driveAisle: z.array(z.tuple([percent,percent])).min(3).max(40).optional(),
    useRight: z.object({status:z.enum(["documented","unconfirmed","unavailable"]),detail:z.string().trim().min(1).max(600)}).optional(),
    fitHold: z.enum(["footprint", "aisle"]).optional(),
  })).max(30),
  segment: z.string().max(120), cohort: z.enum(["active", "off-market", "dropped"]), revision: z.string().regex(/^[a-f0-9]{12}$/),
  evidence: z.array(z.object({label:z.string().max(120),url:sourceDocument,option:z.enum(["retain","outdoor","bays"])})).max(8).optional(),
  image: z.object({
    kind: z.enum(["site-plan","site-photo"]).optional(), metersPerPixel: z.number().min(.01).max(4).optional(), documentUrl: sourceDocument.optional(),
    id: z.string().regex(/^[a-f0-9]{16}$/), width: z.number().int().positive(), height: z.number().int().positive(),
    src: z.string().max(220000).regex(/^(?:\/api\/data\/photos\/[a-f0-9]{20}\.(?:jpg|jpeg|png|webp)|data:image\/webp;base64,[A-Za-z0-9+/]+=*)$/),
    source: z.string().max(300), date: z.string().regex(/^(?:\d{4}-\d\d-\d\d)?$/),
    bounds: z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90),z.number().min(-180).max(180),z.number().min(-90).max(90)]).optional(),
  }).optional(),
});

function assessmentFile() {
  const file = readGeneratedOptional("space-layouts.json") as { version?: number; sites?: Record<string, unknown>; routeTrials?: Record<string, unknown>; reviewedOn?: string } | undefined;
  if (file?.version !== 1 || !file.reviewedOn || !/^\d{4}-\d\d-\d\d$/.test(file.reviewedOn)) return null;
  return file;
}

type SiteLinks = {site_id?:string; linked_deal_id?:string; linked_deal_ids?:string[]; quarantine?:boolean; land_only?:boolean};
type CatalogFile<T> = {features?:{properties?:T}[]};
let protectedCache: {sites?:CatalogFile<SiteLinks>; deals?:CatalogFile<{deal_id?:string;universe_id?:string}>; ids:Set<string>} | undefined;
function safeSiteId(id:string) {
  const identity = spaceIdentity(id);
  if (!identity || identity.kind === "pipeline") return identity !== null;
  const sites = readGeneratedOptional("sites.geojson") as CatalogFile<SiteLinks> | undefined;
  const deals = readGeneratedOptional("deals.geojson") as CatalogFile<{deal_id?:string;universe_id?:string}> | undefined;
  if (!protectedCache || sites !== protectedCache.sites || deals !== protectedCache.deals) {
    const ids = new Set<string>();
    for (const {properties:s} of sites?.features ?? []) {
      if (s?.site_id && (s.quarantine || s.land_only || isExcludedSite(s.linked_deal_id) || s.linked_deal_ids?.some(isExcludedSite))) ids.add(s.site_id);
    }
    for (const {properties:d} of deals?.features ?? []) if (d?.universe_id && isExcludedSite(d.deal_id)) ids.add(d.universe_id);
    protectedCache = {sites,deals,ids};
  }
  return !protectedCache.ids.has(id);
}

export function assessedSiteIds() {
  return Object.keys(assessmentFile()?.sites || {}).filter(safeSiteId);
}
export function assessedLayouts(): [string, Assessment][] {
  const rows = Object.entries(assessmentFile()?.sites || {});
  return rows.flatMap(([site,value]) => {
    if (!safeSiteId(site)) return [];
    const result = assessmentSchema.safeParse(value);
    return result.success ? [[site,result.data] as [string,Assessment]] : [];
  });
}

export function layoutAssessment(site: string): { row: Assessment; reviewedOn: string } | null {
  if (!safeSiteId(site)) return null;
  const file = assessmentFile();
  if (!file?.reviewedOn) return null;
  const checked = assessmentSchema.safeParse(file.sites?.[site]);
  return checked.success ? { row: checked.data, reviewedOn: checked.data.reviewedOn ?? file.reviewedOn } : null;
}

// An isolated drawing must not become another area of the shared layout. In
// particular, do not hydrate financial trial inputs on the portfolio/map paths.
const text = z.string().trim().min(1).max(1200);
const amount = z.number().nonnegative().max(1e11);
export const studySchema = z.object({
  version:z.literal(1), asOf:z.string().regex(/^\d{4}-\d\d-\d\d$/),
  baseRevision:assessmentSchema.shape.revision,
  baseImageId:z.string().regex(/^[a-f0-9]{16}$/).nullable(),
  image:assessmentSchema.shape.image.unwrap(),
  outline:z.array(z.tuple([percent,percent])).min(3).max(100),
  alternatives:z.array(z.object({
    id:z.string().trim().min(1).max(100), title:text, test:text,
    assessment:assessmentSchema.omit({image:true}).strict(),
    links:z.record(z.string().min(1),z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(500)),
  }).strict()).min(1).max(32),
  pricing:z.object({
    purchaseUSD:amount.positive(),annualCashUSD:z.number().min(-1e11).max(1e11),
    conversionUSD:amount,lowUtilityUSD:amount,highUtilityUSD:amount,
    sourceUrl:z.string().url().regex(/^https:\/\//),notes:text,
  }).strict().refine(x=>x.highUtilityUSD>=x.lowUtilityUSD).optional(),
}).strict().refine(s=>new Set(s.alternatives.map(a=>a.id)).size===s.alternatives.length);
export type VisitStudy = z.infer<typeof studySchema>;

export function filedStudy(site:string) {
  if (!safeSiteId(site)) return;
  const raw=assessmentFile()?.sites?.[site] as {visitStudy?:unknown}|undefined;
  if (raw?.visitStudy===undefined) return;
  const study=studySchema.safeParse(raw.visitStudy);
  return study.success ? study.data : null;
}


const anchor=z.tuple([percent,percent]);
const path=z.array(anchor).min(2).max(160);
const caption=z.string().trim().min(1).max(100);
export const routeTrialSchema=z.object({
  revision:assessmentSchema.shape.revision,
  frameId:assessmentSchema.shape.image.unwrap().shape.id,
  mixId:z.string().trim().min(1).max(200),
  status:z.enum(["test","partial","conflict"]),
  note:z.string().trim().min(1).max(1200),
  source:z.string().trim().min(1).max(400),
  approach:path,branches:z.array(path).max(6).optional(),
  checks:z.array(z.object({p:anchor,title:z.string().trim().min(1).max(120),text:z.string().trim().min(1).max(600)})).min(1).max(12),
  labels:z.array(z.object({p:anchor,text:caption})).max(30).optional(),
  obstacles:z.array(z.array(anchor).min(3).max(160)).max(30).optional(),
  band:z.array(anchor).min(3).max(600).optional(),
  widthFt:z.number().positive().max(100).optional(),
}).strict();
export type RouteTrial=z.infer<typeof routeTrialSchema>;

// Access probes are evidence only. They must never change an assessed mix ID.
export function filedRoutes(site:string) {
  if (!safeSiteId(site)) return;
  const rows=assessmentFile()?.routeTrials?.[site];
  if (rows===undefined) return;
  const parsed=z.array(routeTrialSchema).max(80).safeParse(rows);
  if (!parsed.success || new Set(parsed.data.map(t=>t.mixId)).size!==parsed.data.length) return null;
  return parsed.data;
}
