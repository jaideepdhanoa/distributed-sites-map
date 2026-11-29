import { createHash } from "node:crypto";
import { deriveTags, type TagRecord } from "./mapping";
export * from "./mapping";

export function tagHash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

/** Preserve hashed diagnostics for server-side mapping and backfill. */
export function mapTags(record: TagRecord) {
  return deriveTags(record, tagHash);
}
