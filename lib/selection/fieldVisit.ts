import { z } from "zod";

const text = z.string().trim().min(1);
const maybeText = text.nullable();
const amount = z.number().finite().nullable();
const amountOrLabel = z.union([z.number().finite(), text]).nullable();
const sheetLink = z.url().regex(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/[\w-]+\/edit#gid=\d+(?:&range=A[1-9]\d*)?$/);
const sourceLabels = z.record(z.string(), text).optional();

export const fieldVisitSourceSchema = z.object({
  url: sheetLink, revision: z.string().regex(/^[a-f0-9]{64}$/), modifiedAt: z.iso.datetime({offset:true}),
});
const fieldVisitCaseSchema = z.object({
  caseKey: z.string().regex(/^[a-f0-9]{20}$/), kind: text, sourceUrl: sheetLink,
  stalls: z.number().int().nonnegative().nullable(), area: maybeText, base: amount, higher: amount,
  askingPrice: amount, price: amount, priceScope: maybeText, baseUtility: amount, higherUtility: amount,
  power: amount, retainedCash: amount, displacedIncome: amountOrLabel, conversionWorks: amountOrLabel,
  baseCeiling: amount, higherCeiling: amount, utilityCeiling: amount, baseGap: amount, higherGap: amount,
  worksHeadroom: amount, chargesPerYear: amount, condition: maybeText, question: maybeText, trigger: maybeText, sourceLabels,
});
export const fieldVisitSchema = z.object({
  name: text, market: text, priority: text, decision: z.enum(["To decide", "Visit", "Maybe", "Pass"]),
  preferredDate: z.iso.date().nullable(), confirmedDate: z.iso.date().nullable(),
  bookingStatus: z.enum(["Ready to arrange", "Evidence needed first", "On hold"]).nullish(), bookingCondition: maybeText.optional(),
  note: maybeText, askingPrice: amount, stalls: z.number().int().nonnegative().nullable(), base: amount, higher: amount,
  economics: maybeText, layout: maybeText, question: maybeText, askingBasis: maybeText, assumptions: maybeText, area: maybeText,
  sourceLabels, cases: z.array(fieldVisitCaseSchema), sourceRow: z.number().int().positive(), sourceUrl: sheetLink,
});

export type FieldVisitSource = z.infer<typeof fieldVisitSourceSchema>;
export type FieldVisitCase = z.infer<typeof fieldVisitCaseSchema>;
export type FieldVisit = z.infer<typeof fieldVisitSchema>;
