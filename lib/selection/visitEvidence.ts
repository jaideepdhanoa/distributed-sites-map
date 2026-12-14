import { z } from "zod";

const review = z.enum(["open","verified","blocked"]);
const amount = z.number().finite().nonnegative().max(1e10);
const date = z.iso.date();

/** A signed-off finding applies to a single layout and version of the cost inputs.
 * Numeric amounts are totals, including any previously modeled allowances. */
export const visitEvidenceSchema = z.strictObject({
  scopeKey: z.string().trim().min(1).max(128),
  asOf: date.refine(day => day <= new Date().toISOString().slice(0,10), "Check the evidence date."),
  source: z.string().trim().min(1).max(400),
  note: z.string().trim().min(1).max(800),
  access: review, staffing: review, power: review, rights: review, condition: review,
  posts: z.number().int().positive().max(200).optional(),
  conversion: amount.optional(), displaced: amount.optional(),
  availableKw: amount.optional(), utilityQuote: amount.optional(),
  availableOn: date.optional(), neededOn: date.optional(),
}).refine(r => r.power !== "verified" || (r.availableKw != null && r.availableOn && r.neededOn && r.utilityQuote != null),
  "Record net charging power, delivery date, required date and total utility cost.")
  .refine(r => r.rights !== "verified" || (r.conversion != null && r.displaced != null),
    "Record conversion cost and annual displacement, including verified zeros.")
  .refine(r => r.staffing !== "verified" || r.posts != null, "Confirm the number of staffed posts.");

export type VisitEvidence = z.infer<typeof visitEvidenceSchema>;
