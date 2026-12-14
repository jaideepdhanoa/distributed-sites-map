import { z } from "zod";
import { isExcludedSite } from "../alerts/excluded";
import { canDecide, canWriteContent, type ActionRole } from "../actions/roles";
import { visitEvidenceSchema, type VisitEvidence } from "./visitEvidence";

export const visitChoices = ["To decide", "Visit", "Maybe", "Pass"] as const;
export const bookingStatuses = ["Ready to arrange", "Evidence needed first", "On hold"] as const;
const date = z.iso.date().nullable();
const choice = z.strictObject({
  decision: z.enum(visitChoices),
  preferredDate: date,
  note: z.string().trim().max(1000).nullable(),
});
// Use HTTPS evidence links or the short record references in the operating ledger.
const sourceRef = z.string().trim().min(1).max(1200).refine(value => {
  if (/^(?:(?:CM|T|A|L|R|NDA)-[0-9]+|Run Log [0-9]+)$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}, "Use an HTTPS evidence link or an existing record reference.");
const booking = z.strictObject({
  status: z.enum(bookingStatuses),
  condition: z.string().trim().min(1, "Describe the clearance or remaining booking condition.").max(1000),
  confirmedDate: date,
  sourceRef: sourceRef.nullish(),
  sourceDate: date.optional(),
}).refine(item => !item.confirmedDate || item.status === "Ready to arrange", {
  message:"A broker-confirmed date requires booking clearance.",
}).refine(item => !item.sourceDate || !!item.sourceRef, {
  message:"Include the evidence reference for this source date.",
});
export const nativeVisitSiteId = z.string().regex(/^PIPE-[A-Z]{3}-\d{4,}$/).refine(id => !isExcludedSite(id));
const scope = {
  siteId: nativeVisitSiteId,
  expectedVersion: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
};
export const nativeVisitCommand = z.union([
  z.strictObject({...scope, choice}),
  z.strictObject({...scope, booking}),
  z.strictObject({...scope, evidence:visitEvidenceSchema}),
]);
export type NativeVisitCommand = z.infer<typeof nativeVisitCommand>;
export type VisitChoice = z.infer<typeof choice>;
export type VisitBooking = z.infer<typeof booking>;
type Attribution = {actor:string; updatedAt:string};
export type NativeVisit = {
  siteId:string; version:number;
  choice:(VisitChoice & Attribution) | null;
  booking:(VisitBooking & Attribution & {evidenceVersion?:number}) | null;
  evidence?:VisitEvidence & Attribution & {version:number};
};
export function nativeVisitAccess(role:ActionRole) {
  return {canChoose:canWriteContent(role), canCoordinate:canDecide(role)};
}
