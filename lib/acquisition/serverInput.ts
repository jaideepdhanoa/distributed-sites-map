import { z } from "zod";
import { InputError } from "../actions/text";

const clean = (max: number) => z.string().trim().min(1).max(max).refine(text => !text.includes("\0"));
const instant = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const secureUrl = clean(2000).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
});
const sourceRecord = z.strictObject({
  sourceSystem: z.enum(["sheets", "asana", "gmail", "manual"]),
  sourceKey: clean(500), revision: clean(500), sourceUrl: secureUrl.optional(),
  observedAt: instant, sourceUpdatedAt: instant.optional(), market: clean(120), siteName: clean(400),
  address: clean(1000).optional(), uses: z.array(clean(120)).max(16).default([]),
  sourceText: z.string().max(8000).refine(value => !value.includes("\0")).default(""),
  facts: z.record(clean(100), z.string().max(2000).refine(value => !value.includes("\0")))
    .refine(values => Object.keys(values).length <= 80).default({}),
  identityKey: clean(500).optional(),
  visibility: z.enum(["workspace","restricted"]).default("restricted"),
  recordKind: z.enum(["lead", "example", "unresolved"]).default("lead"),
}).refine(row => row.sourceSystem === "manual" || Boolean(row.sourceUrl));

export type SourceInput = z.infer<typeof sourceRecord>;
const expectedVersion = z.number().int().min(1).max(2147483646);
const identifier = z.uuid();
export const decisionBody = z.strictObject({
  siteId: identifier, expectedVersion, decision: z.enum(["pursue","hold","pass"]),
  reason: clean(4000), owner: clean(200).nullish(), nextStep: clean(2000).nullish(), dueDate: z.iso.date().nullish(),
});
export const manualBody = z.strictObject({
  siteId: identifier.optional(), expectedVersion: expectedVersion.optional(),
  record: sourceRecord.refine(row => row.sourceSystem === "manual" && row.identityKey === undefined),
}).refine(value => Boolean(value.siteId) === Boolean(value.expectedVersion));
export const importBody = z.strictObject({
  records: z.array(sourceRecord.refine(row => row.sourceSystem !== "manual")).min(1).max(100),
});

export function validateInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new InputError("The acquisition record has invalid or missing fields.");
  return result.data;
}
