import { createHash } from "node:crypto";
import { z } from "zod";
import { InputError } from "../actions/text";
import { stableJson } from "./serverStore";
import { depotJobCommand, type DepotJobCommand } from "./depotDocumentInput";

export type EnrollmentCommand = Extract<DepotJobCommand, {action: "setWorksheetPolicy" | "observeLinks"}>;
export const enrollmentCounts = {worksheets: 17, ordinaryLinks: 58, nativeLinks: 88};
export const semanticEnrollmentDigest = "0773e5fe40c2f39cd6d9e1dfc08813d6565fdc8eee46f5520593582e60a1ee67";
const approvedBasis = "Source custodian approval for internal factual extraction for existing full-source readers only.";
const invalid = () => new InputError("The file does not match the approved worksheet enrollment.", 409);

// Match the private operator's compact Python JSON with sorted keys and ensure_ascii=True.
// Worksheet and reference tuples contain only strings, including non-ASCII UTF-16 pairs.
export function operatorDigest(value: unknown) {
  const json = stableJson(value).replace(/[\u007f-\uffff]/g, char => "\\u"+char.charCodeAt(0).toString(16).padStart(4, "0"));
  return createHash("sha256").update(json).digest("hex");
}
const text = (max:number) => z.string().min(1).max(max).refine(value => !value.includes("\0") && value === value.trim());
const binding = {sourceKey:text(500), sourceCell:text(500), revision:text(500)};
const worksheet = z.object({...binding, worksheet:text(230)}).strict();
const reference = z.object({
  ...binding, locator:text(4000), origin:z.enum(["source","archive"]), scope:z.enum(["ordinary","native"]),
  archiveCell:text(500), archiveEvidenceId:text(500),
}).strict();
const manifest = z.object({
  action:z.enum(["preview","apply"]), release:z.string().regex(/^[a-f0-9]{40}$/), version:z.literal(2),
  worksheets:z.array(worksheet).length(enrollmentCounts.worksheets),
  references:z.array(reference).length(enrollmentCounts.ordinaryLinks + enrollmentCounts.nativeLinks),
}).strict();

function compareTuples(left: string[], right: string[]) {
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}
type Manifest = z.infer<typeof manifest>;
export function semanticDigest(input: Pick<Manifest,"worksheets"|"references">) {
  const worksheets = input.worksheets.map(row => row.worksheet).sort();
  const references = input.references.map(r => [r.sourceKey,r.sourceCell,r.archiveCell,r.origin,r.locator,r.scope]).sort(compareTuples);
  return operatorDigest({worksheets,references});
}

export function enrollmentPlan(value: unknown, expectedDigest = semanticEnrollmentDigest) {
  const parsed = manifest.safeParse(value);
  if (!parsed.success) throw invalid();
  const {data} = parsed;
  const digest = semanticDigest(data);
  if (digest !== expectedDigest) throw invalid();
  const commands: EnrollmentCommand[] = [];
  const namespaces = new Set(data.worksheets.map(w => w.worksheet));
  for (const row of data.worksheets) {
    const policy = depotJobCommand.safeParse({
      action:"setWorksheetPolicy", sourceSystem:"sheets", sourceKey:row.sourceKey,
      sourceCell:row.sourceCell, revision:row.revision, nativeWorksheet:row.worksheet, rightsBasis:approvedBasis,
    });
    if (!policy.success || policy.data.action !== "setWorksheetPolicy") throw invalid();
    commands.push(policy.data);
  }
  for (const scope of ["ordinary","native"] as const) {
    const native = scope === "native";
    const selected = data.references.filter(r => r.scope === scope);
    if (selected.length !== (native ? enrollmentCounts.nativeLinks : enrollmentCounts.ordinaryLinks)) throw invalid();
    const records = selected.map(r => {
      const namespace = r.sourceKey.split(":").slice(0,2).join(":");
      if (!namespaces.has(namespace)) throw invalid();
      return {
        sourceSystem:"sheets", sourceKey:r.sourceKey, sourceCell:r.sourceCell, revision:r.revision, locator:r.locator,
        origin:r.origin, archiveCell:r.archiveCell, archiveEvidenceId:r.archiveEvidenceId,
        ...(native ? {nativeWorksheet:namespace, rightsBasis:approvedBasis} : {}),
      };
    });
    const observation = depotJobCommand.safeParse({action:"observeLinks", nativePolicy:native, records});
    if (!observation.success || observation.data.action !== "observeLinks") throw invalid();
    commands.push(observation.data);
  }
  return {action:data.action, release:data.release, version:data.version, digest, commands};
}
