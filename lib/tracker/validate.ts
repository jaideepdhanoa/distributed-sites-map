import { createHash } from "node:crypto";
import { InputError } from "../actions/text";
import { demandId, groupStages, markets, measures, months, numericFields, siteFields, stages } from "./model";
import type { Fields, Kind, Patch, Save } from "./types";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const dateKeys = new Set<string>(months);
const groupFields = new Set(["market", "site", "siteId", "stage", "enabled", "confidence", "comments", "rating"]);
const identifier = new Set(["referralId", "caseId", "siteId"]);
const flags = new Set(["operational", "enabled", "archived"]);
const longText = new Set(["comments", "notes", "keyRisk", "nextStep", "mitigation"]);
const names = new Set<string>(siteFields);
const numeric = new Set<string>(numericFields);

function valid(ok: unknown, message: string): asserts ok {
  if (!ok) throw new InputError(message);
}
function object(input: unknown): input is Record<string,unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}
function text(input: unknown, limit: number): input is string {
  return typeof input === "string" && input.length <= limit && !input.includes("\0");
}

function validFieldName(kind: Kind, key: string) {
  const monthly = kind !== "site" && dateKeys.has(key);
  const allowed = kind === "site" ? names.has(key) || key === "referralId" || key === "caseId"
    : kind === "group" ? groupFields.has(key) : key === "market" || key === "measure";
  valid(allowed || monthly || key === "archived", "Unrecognized tracker field or month.");
  return monthly;
}
function validField(kind: Kind, key: string, value: unknown) {
  const monthly = validFieldName(kind,key);
  if (flags.has(key)) return valid(typeof value === "boolean", "A switch must be on or off.");
  if (key === "confidence") {
    return valid(value === null || (typeof value === "number" && value >= 0 && value <= 100), "Confidence must be between 0 and 100.");
  }
  if (monthly || numeric.has(key)) {
    return valid(value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000_000),
      "A quantity must be blank or a nonnegative whole number up to one million.");
  }
  valid(text(value, longText.has(key) ? 32_000 : 1024), "Text is invalid or too long.");
  if (identifier.has(key)) valid(value === "" || uuid.test(value), "Invalid linked record.");
  if (key === "market") valid(markets.includes(value), "Unknown market.");
  if (key === "measure") valid(measures.includes(value), "Unknown measure.");
  if (key === "stage") valid((kind === "site" ? stages : groupStages).includes(value), "Unknown stage.");
}

export function validateSave(raw: unknown): Save {
  valid(object(raw) && Object.keys(raw).every(k => ["patches","reason","importHash"].includes(k)), "Invalid tracker request.");
  const { patches, reason, importHash } = raw;
  valid(Array.isArray(patches) && patches.length > 0 && patches.length <= 500, "Save between 1 and 500 tracker rows.");
  valid(reason === undefined || text(reason, 500), "Give a shorter reason.");
  const ids = new Set<string>();
  for (const patch of patches) {
    valid(object(patch) && Object.keys(patch).every(k => ["kind","id","changes","expected"].includes(k)), "Invalid tracker patch.");
    const { id, kind, changes, expected } = patch;
    valid(kind === "group" || kind === "site" || kind === "demand", "Unknown row type.");
    valid(text(id, 160) && (kind === "demand" ? markets.some(m => measures.some(t => demandId(m,t) === id)) : uuid.test(id)),
      "Invalid tracker row ID.");
    valid(!ids.has(id), "Each row must appear once per save.");
    ids.add(id);
    valid(object(changes) && Object.keys(changes).length > 0 && object(expected), "Changes and versions are required.");
    for (const [field, value] of Object.entries(changes)) validField(kind, field, value);
    for (const [field, version] of Object.entries(expected)) {
      validFieldName(kind, field);
      valid(typeof version === "number" && Number.isSafeInteger(version) && version >= 0, "Invalid field version.");
    }
  }
  // Hash only after validating shape and scalar types. Keep the reviewed key order.
  if (importHash !== undefined) {
    valid(text(importHash, 64) && /^[0-9a-f]{64}$/.test(importHash) &&
      createHash("sha256").update(JSON.stringify(patches)).digest("hex") === importHash,
      "The reviewed batch has changed. Recheck the import.");
  }
  return {patches: patches as Patch[], reason, importHash};
}

export function validateRow(id: string, kind: Kind, fields: Fields) {
  valid(typeof fields.market === "string" && fields.market.trim(), "Choose a market.");
  if (kind === "demand") {
    valid(typeof fields.measure === "string" && demandId(fields.market, fields.measure) === id, "The demand key must match the market and measure.");
  } else {
    valid(fields.stage, "Choose a stage.");
    const label = fields[kind === "site" ? "address" : "site"];
    valid(typeof label === "string" && label.trim(), "Provide an address or name.");
    if (kind === "group") valid(typeof fields.enabled === "boolean", "Specify whether this group contributes to the plan.");
  }
}
