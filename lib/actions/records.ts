import { statSync } from "node:fs";
import { join } from "node:path";
import { readDeals } from "@/lib/changes/read";
import { readGenerated } from "@/lib/guard";
import { snapshotGeneration } from "@/lib/snapshot/read";
import type { TargetKind } from "./text";

export type RecordLookup = (kind: TargetKind, id: string) => Record<string, unknown> | null;

type Cache = {
  key: string;
  sites: Map<string, Record<string, unknown>>;
  deals: Map<string, Record<string, unknown>>;
};

let cache: Cache | null = null;

function loadCollection(name: string): { rows: Map<string, Record<string, unknown>>; idKey: string } {
  const parsed = readGenerated(name) as { features?: { properties?: Record<string, unknown> }[] };
  const idKey = name.startsWith("deals") ? "deal_id" : "site_id";
  const rows = new Map<string, Record<string, unknown>>();
  for (const feature of parsed.features || []) {
    const props = feature.properties || {};
    const id = String(props[idKey] || "");
    if (id) rows.set(id, props);
  }
  return { rows, idKey };
}

export async function fileLookup(): Promise<RecordLookup> {
  const sitesPath = join(process.cwd(), "data", "generated", "sites.geojson");
  const dealsPath = join(process.cwd(), "data", "generated", "deals.geojson");
  const key = `${snapshotGeneration()}:${statSync(sitesPath, { throwIfNoEntry: false })?.mtimeMs ?? 0}:${statSync(dealsPath, { throwIfNoEntry: false })?.mtimeMs ?? 0}`;
  if (!cache || cache.key !== key) {
    const deals = await readDeals();
    const dealRows = new Map<string, Record<string, unknown>>();
    for (const feature of deals.features || []) {
      const props = feature.properties || {};
      const id = String(props.deal_id || "");
      if (id) dealRows.set(id, props);
    }
    cache = {
      key,
      sites: loadCollection("sites.geojson").rows,
      deals: dealRows,
    };
  }
  const current = cache;
  return (kind, id) => (kind === "site" ? current.sites : current.deals).get(id) ?? null;
}

const STAGE_KEYS = ["stage", "pipeline_stage", "linked_deal_stage"];

export function recordField(record: Record<string, unknown> | null, field: string, detail: string | null): string {
  if (!record) return "";
  if (field === "listed" || field === "contacted") return record[field] ? "yes" : "no";
  if (field === "stage") {
    for (const key of STAGE_KEYS) {
      const value = record[key];
      if (value != null && String(value).trim()) return String(value).trim();
    }
    return "";
  }
  if (field === "flag") {
    return String(record.network_status || record.verdict || "").trim();
  }
  const key = field === "correction" ? detail || "" : field;
  if (!key) return "";
  const value = record[key];
  return value == null ? "" : String(value).trim();
}

export async function recordLinks(): Promise<{ dealId: string; siteId: string }[]> {
  await fileLookup();
  if (!cache) return [];
  const links: { dealId: string; siteId: string }[] = [];
  const seen = new Set<string>();
  const add = (dealId: string, siteId: string) => {
    if (!dealId || !siteId) return;
    const key = `${dealId}\0${siteId}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ dealId, siteId });
  };
  for (const [id, props] of cache.deals) add(id, String(props.universe_id || "").trim());
  for (const [id, props] of cache.sites) add(String(props.linked_deal_id || "").trim(), id);
  return links;
}

export function valuesMatch(field: string, detail: string | null, proposed: string, record: Record<string, unknown> | null): boolean {
  if (field === "proposed_next_step" || field === "document_request") return false;
  if (!record) return false;
  const want = proposed.trim().toLowerCase();
  if (!want) return false;
  if (field === "listed" || field === "contacted") {
    const actual = Boolean(record[field]);
    if (/^(yes|true)$/i.test(proposed.trim())) return actual;
    if (/^(no|false)$/i.test(proposed.trim())) return !actual;
    return false;
  }
  if (field === "stage") {
    return STAGE_KEYS.some((key) => String(record[key] ?? "").trim().toLowerCase() === want);
  }
  if (field === "flag") {
    return [record.network_status, record.verdict].some((value) => String(value ?? "").trim().toLowerCase() === want);
  }
  const key = field === "correction" ? detail || "" : field;
  if (!key) return false;
  return String(record[key] ?? "").trim().toLowerCase() === want;
}
