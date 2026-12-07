import { z } from "zod";
import { isDropReason } from "./dropReasons";
import { isExcludedSite } from "../alerts/excluded";

export const dispositions = ["Shortlist", "Investigate", "Service diligence", "Reserve", "Suggest drop", "Hold", "Watch availability",
  "Archive listing", "Outside mandate", "Conditional", "Off-market prospect", "Dropped"] as const;
export const routes = ["Operating acquisition", "Offered acquisition", "Operating lease", "Service premises",
  "Fleet service", "Host agreement", "Property only", "Site lead"] as const;
const text = z.string().trim().min(1).max(2200);
const link = z.url().startsWith("https://");
export function currentDisposition(value: string) {
  return value === "Close offering" || value === "Previously dropped" ? "Dropped" : value;
}
const optionSchema = z.object({
  route: z.enum(routes), disposition: z.string().transform(currentDisposition).pipe(z.enum(dispositions)),
  dropReason: z.string().refine(isDropReason).optional(), rank: z.number().int().positive().nullable(),
  rationale: text, next: text, reviewedOn: z.iso.date(), owner: text.nullable(), revisitOn: z.iso.date().nullable(),
  evidence: link, offering: text.nullable(),
}).refine(row => !row.dropReason || row.disposition === "Dropped" || row.disposition === "Suggest drop")
  .refine(row => row.rank === null || ["Shortlist", "Service diligence"].includes(row.disposition));
const visitPlanSchema = z.object({
  decision: text, reason: text, commercial: text, power: text, beforeVisit: text,
  fieldwork: text, scenario: text, beforeLoi: text, basis: text,
});
const caseSchema = z.object({
  stalls: z.number().int().positive(), kind: text, price: z.number().nonnegative().nullable(),
  cash: z.number(), base: z.number().nullable(), downside: z.number().nullable(),
  ceiling: z.number(), replicas: z.number().int().positive(),
}).refine(row => (row.base === null) === (row.downside === null) && (row.price === null) === (row.base === null));
const coverageSchema = z.object({
  reviewedOn: z.iso.date(), countyStatus: text, county: text, countySource: link.nullish(),
  spaceStatus: text, space: text, layoutSource: link, financeStatus: text, finance: text, next: text, source: link,
  cases: z.array(caseSchema).max(24),
}).refine(row => new Set(row.cases.map(c => c.stalls)).size === row.cases.length);
export type SiteCoverage = z.infer<typeof coverageSchema>;
const planningInput = z.object({
  priceKind: z.enum(["property","restricted","package","historical","withdrawn","scenario"]).optional(),
  asOf: z.iso.date().optional(),
  kind: z.enum(["Stalls", "Price"]), label: text.max(120), value: z.number().positive().finite(),
  validation: text, source: link,
}).refine(row => row.kind !== "Stalls" || (Number.isInteger(row.value) && row.value <= 200));
export type PlanningInput = z.infer<typeof planningInput>;
const workingLayoutSchema = z.object({
  mixId: z.string().regex(/^(?:mix|filed)-[a-z0-9]+-[a-z0-9]+$/),
  stalls: z.number().int().positive(), price: z.number().positive(),
  baseUtility: z.number().nonnegative(), higherUtility: z.number().nonnegative().nullable(),
  retainedCash: z.number(), conversionCost: z.number().nonnegative(), annualDisplaced: z.number().nonnegative(),
  condition: text, source: link, asOf: z.iso.date(), order: z.number().int().positive(),
}).refine(row => row.higherUtility === null || row.higherUtility >= row.baseUtility);
export type WorkingLayoutInput = z.infer<typeof workingLayoutSchema>;
const siteSchema = z.object({ name: text, primary: optionSchema, planningInputs: z.array(planningInput).max(24).optional(),
  workingLayout: workingLayoutSchema.optional(), alternatives: z.array(optionSchema).max(20), visitPlan: visitPlanSchema.optional(), coverage: coverageSchema.optional() })
  .refine(row => new Set([row.primary, ...row.alternatives].map(o => o.route)).size === row.alternatives.length + 1);
const fileSchema = z.object({
  version: z.literal(1), register: z.url().regex(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+\/edit$/).nullable(),
  sites: z.record(z.string().regex(/^PIPE-[A-Z]{3}-\d{4,}$/).refine(id => !isExcludedSite(id)), siteSchema),
});
export type OpportunitySite = z.infer<typeof siteSchema> & { shortlistConcern?: string };
export type Opportunity = z.infer<typeof optionSchema>;
export type FiledReview = { id: string; city: string; stage: string; hasRecord?: boolean; decisionReason?: string; review: OpportunitySite };

export function parseOpportunities(value: unknown) {
  const file = fileSchema.parse(value);
  const ranks = new Set<string>();
  const reviewOrders = new Set<number>();
  if (!Object.keys(file.sites).length) throw Error("An opportunity register needs at least one site.");
  for (const site of Object.values(file.sites)) {
    if (site.workingLayout) {
      if (reviewOrders.has(site.workingLayout.order)) throw Error("Each working layout needs a unique review order.");
      reviewOrders.add(site.workingLayout.order);
    }
    for (const option of [site.primary, ...site.alternatives]) {
      if (option.rank === null) continue;
      const key = option.disposition + "/" + option.rank;
      if (ranks.has(key)) throw Error("Diligence ranks must be unique within each list.");
      ranks.add(key);
    }
  }
  return file;
}

export function reviewAtStage(review: OpportunitySite | undefined, stage: string, reason?: string) {
  if (!review || !/^dropped\b/i.test(stage)) return review;
  const previous = review.primary.disposition;
  if (!["Suggest drop", "Shortlist", "Investigate", "Service diligence", "Reserve"].includes(previous)) return review;
  const primary: Opportunity = {...review.primary, disposition: "Dropped", rank: null};
  if (previous !== "Suggest drop") primary.next = "A reviewer approves reopening after new evidence changes the drop reason.";
  if (reason && isDropReason(reason)) primary.dropReason = reason;
  return {...review, primary};
}

export function matchingOption(review: OpportunitySite | undefined, decision: string, route: string, reason = "") {
  if (!review) return undefined;
  const options = decision === "Shortlist" ? [review.primary] : [review.primary, ...review.alternatives];
  if (!decision && !route && review.primary.disposition === "Dropped") {
    return options.find(option => ["Shortlist", "Investigate", "Service diligence", "Reserve"].includes(option.disposition));
  }
  return options.find(option => (!decision || decision === option.disposition) && (!route || route === option.route)
    && (!reason || reason === option.dropReason));
}

export function compareAttention(a?: Opportunity, b?: Opportunity) {
  const order = (o?: Opportunity) => o ? dispositions.indexOf(o.disposition) : dispositions.indexOf("Hold") - 0.5;
  return order(a) - order(b) || (a?.rank ?? Infinity) - (b?.rank ?? Infinity) || 0;
}
