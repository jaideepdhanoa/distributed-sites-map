import { z } from "zod";
import { approvalRoutes, versionedReview, reviewedHandoff, handoffReceipt } from "./approvalHandoff";
import { obligationTerms } from "./contractObligations";
import { parkingRecord } from "./employeeParking";

export const uses = ["Charging pit stop", "Service center", "Off-hail parking", "Defleet parking", "Distributed charging", "Employee parking", "Combined use", "Other"] as const;
export const routes = ["Purchase", "Lease", "Turnkey service", "Host agreement", "Other"] as const;
export const tourCategories = ["power", "price", "location", "layout", "entitlement"] as const;
const weight = z.number().int().min(0).max(100);
const rubric = z.object({ power: weight, price: weight, location: weight, layout: weight, entitlement: weight })
  .refine(values => Object.values(values).reduce((a, b) => a + b, 0) === 100, "Tour weights must sum to 100.");
const line = z.string().trim().min(1).max(180);
const note = z.string().trim().min(1).max(4000);
const positive = z.number().int().positive().max(1000000);
const amount = z.number().finite().min(0).max(1e12);
const score = z.number().int().min(1).max(5).nullable();
export const caseSiteId = z.uuid();
const evidenceUrl = z.url({ protocol: /^https$/ }).max(2000).refine(value => {
  const url = URL.parse(value);
  return Boolean(url && !url.username && !url.password);
}, "Use a source link without embedded credentials.");
const base = z.object({
  date: z.iso.date(), owner: line, nextCheck: line, evidence: note, source: evidenceUrl,
});
export const reviewEvents = {
  obligation: base.extend({kind:z.literal("obligation"),terms:obligationTerms}),
  parking: base.extend({ kind: z.literal("parking"), record: parkingRecord }),
  demand: base.extend({ kind: z.literal("demand"), quantity: positive, unit: z.enum(["charging ports", "service bays", "parking spaces", "vehicles"]), needBy: z.iso.date(), marketNeed: line }),
  tour: base.extend({ kind: z.literal("tour"), weights: rubric.nullable().default(null), power: score, price: score, location: score, layout: score, entitlement: score }),
  economics: base.extend({ kind: z.literal("economics"), currency: z.string().regex(/^[A-Z]{3}$/), rent: amount, infrastructure: amount, maintenance: amount, additional: amount, stalls: positive }),
  review: base.extend({ kind: z.literal("review"), route: z.enum(["Partner initial review", "Partner feasibility", "Internal investment review", "LOI review", "Contract review", ...approvalRoutes]), outcome: z.enum(["Submitted", "Conditions outstanding", "Approved in source", "Declined in source","Basis revised","Re-review requested"]), authority: line, versioned:versionedReview.optional() }),
  delivery: base.extend({ kind: z.literal("delivery"), status: z.enum(["Agreement executed", "Package submitted", "Returned for evidence", "Accepted in writing","Package reviewed for handoff"]), receiver: line, reviewedPackage:reviewedHandoff.optional(), receipt:handoffReceipt.optional() }),
};
export const caseEvent = z.discriminatedUnion("kind", [reviewEvents.obligation, reviewEvents.parking, reviewEvents.demand, reviewEvents.tour, reviewEvents.economics, reviewEvents.review, reviewEvents.delivery]);
export type CaseEvent = z.infer<typeof caseEvent>;
export const caseCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), siteId: caseSiteId, name: line, use: z.enum(uses), route: z.enum(routes) }),
  z.object({ action: z.literal("record"), siteId: caseSiteId, caseId: z.uuid(), version: z.number().int().nonnegative(), event: caseEvent }),
]);

export type CaseRecord = {
  id: string; name: string; use: string; route: string; version: number;
  events: { revision: number; event: CaseEvent; actor: string; at: string }[];
};

export function tourResult(event: Extract<CaseEvent, { kind: "tour" }>) {
  const weights = event.weights;
  if (!weights) return { coverage: null, score: null };
  let coverage = 0;
  let weighted = 0;
  for (const category of tourCategories) {
    const value = event[category];
    if (value === null) continue;
    coverage += weights[category];
    weighted += weights[category] * value;
  }
  return { coverage, score: coverage ? weighted / coverage : null };
}

export function monthlyCosts(event: Extract<CaseEvent, { kind: "economics" }>) {
  const total = event.rent + event.infrastructure + event.maintenance + event.additional;
  return { total, perStall: total / event.stalls };
}

// These entries attest to linked external evidence. Recording a review never executes a contract or approves spend.
export function deliveryIssue(events: CaseEvent[], next: CaseEvent): string | null {
  if (next.kind !== "delivery") return null;
  const last = events.filter((event):event is Extract<CaseEvent,{kind:"delivery"}> => event.kind === "delivery" && event.status !== "Package reviewed for handoff").at(-1);
  if (last && next.date < last.date) return "The evidence date precedes the prior delivery milestone.";
  if (last?.status === "Accepted in writing") return "This delivery package has already been accepted.";
  switch (next.status) {
    case "Package reviewed for handoff": return null;
    case "Agreement executed":
      return last ? "An executed agreement has already been recorded for this pursuit." : null;
    case "Package submitted":
      return last?.status === "Agreement executed" || last?.status === "Returned for evidence"
        ? null : "Record the executed agreement or a returned package before submitting.";
    default:
      return last?.status === "Package submitted" ? null : "Record the package submission before the delivery response.";
  }
}
