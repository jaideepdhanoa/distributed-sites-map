import { z } from "zod";
import { isExcludedSite } from "../alerts/excluded";

export const operatingCriteria = {
  route: ["Road approach", "Trace entry and exit at operating hours. Check one-lane approaches, rail or bridge crossings, school and event traffic, and an alternate route."],
  separation: ["Customer and fleet access", "Trace the peak customer path against the proposed charging rows. Verify rights to the stalls, gate and aisle during the proposed charging window. For a 24/7 case, confirm overnight entry and exit as well."],
  flood: ["Flood continuity", "Locate exposed entrances, electrical equipment and stalls. Record local history, alternate access and who accepts any mitigation."],
  power: ["Power delivery", "Obtain a written utility commitment with the available charging load, applicable layout and energization date."],
  permission: ["Permission to charge", "Confirm the proposed charging work, land-use approval and landlord or operator rights for this footprint."],
  market: ["Market contribution", "Identify the dated capacity gap, feasible travel route and opening date, including any approved service-area exception."],
} as const;
export type OperatingCriterion = keyof typeof operatingCriteria;
export const operatingStatuses = {
  supported: "Supported",
  conditional: "Conditional",
  conflict: "Conflict",
  missing: "Needs evidence",
} as const;
const text = (max: number) => z.string().trim().min(1).max(max);
const findingSchema = z.object({
  criterion: z.enum(["route", "separation", "flood", "power", "permission", "market"]),
  status: z.enum(["supported", "conditional", "conflict", "missing"]),
  scope: z.discriminatedUnion("kind", [
    z.object({kind: z.literal("site")}),
    z.object({kind: z.literal("layout"), id: text(240)}),
    z.object({kind: z.literal("approach"), id: text(240)}),
  ]),
  detail: text(760),
  source: text(450),
  asOf: z.iso.date(),
  capacityKw: z.number().finite().nonnegative().optional(),
  availableOn: z.iso.date().optional(),
  localRule: z.object({
    appliesTo: text(160),
    authority: text(140),
    expiresOn: z.iso.date().optional(),
  }).optional(),
}).refine(row => (row.capacityKw === undefined && row.availableOn === undefined) ||
  (row.criterion === "power" && row.status === "supported"), "Record capacity and energization with a supported power commitment.")
  .refine(row => row.criterion !== "power" || row.status !== "supported" ||
  (row.capacityKw !== undefined && !!row.availableOn), "Include the committed charging capacity and energization date.");
export type OperatingFinding = z.infer<typeof findingSchema>;
export const operatingNotePrefix = "Distributed operating review v1\n";

export function operatingNoteBody(input: OperatingFinding) {
  const parsed = findingSchema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);
  const body = operatingNotePrefix + JSON.stringify(parsed.data);
  if (body.length > 2000) throw new Error("Shorten the finding and source to fit the team note.");
  return body;
}
export function readOperatingNote(body: string): OperatingFinding | null {
  if (!body.startsWith(operatingNotePrefix) || body.length > 2000) return null;
  try {
    const parsed = findingSchema.safeParse(JSON.parse(body.slice(operatingNotePrefix.length)));
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}

export function operatingReviewEnabled() {
  return process.env.NEXT_PUBLIC_DISTRIBUTED_OPERATING_REVIEW === "1";
}

export function canAssessDistributedDeal(deal: {
  kind?: unknown; deal_id?: unknown; pipelineTrack?: unknown; opportunityReview?: unknown; operatingReviewPaused?: unknown;
} | null | undefined) {
  const review = deal?.opportunityReview as {primary?: {disposition?: unknown}} | undefined;
  return !!deal && typeof deal.deal_id === "string" && /^PIPE-[A-Z]{3}-\d{4,}$/.test(deal.deal_id) &&
    deal.operatingReviewPaused !== true && deal.kind === "pipeline" && !isExcludedSite(deal.deal_id) && deal.pipelineTrack !== "service" &&
    review?.primary?.disposition !== "Service diligence";
}

export function powerCommitmentCovers(finding: OperatingFinding, loadKw: number, neededOn: string) {
  if (finding.criterion !== "power" || finding.status !== "supported" || finding.capacityKw === undefined ||
    !finding.availableOn || !Number.isFinite(loadKw) || loadKw <= 0 || !z.iso.date().safeParse(neededOn).success) return null;
  return loadKw <= finding.capacityKw && neededOn >= finding.availableOn;
}
