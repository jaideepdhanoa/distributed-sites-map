import type { Sql } from "@/lib/actions/db";
import { EVENT_FEED_LIMIT, eventSkipKey } from "@/lib/agent/feedKeys";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { RECEIPT_ACTIVITY_SUMMARY } from "@/lib/changes/schema";
import { CHECK_FIELDS, DERIVED_POWER_SOURCE, PHOTO_FIELDS, SCHEMA_FIELDS } from "@/lib/changes/site";
import { ENTITY_TYPES } from "@/lib/changes/vocab";
import { insertFeedRow, type FeedInsert } from "@/lib/agent/inbox";

const DISTANCE_FIELDS = new Set(["miles_to_depot", "service_area_distance_mi"]);
const FAILING = new Set(["fail", "failed", "no", "missing", "blocked"]);

export type FeedRoute = {
  audience: "muse" | "indie";
  kind: "data_change" | "check_failed";
  text: string;
  after: string;
};

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function changedKeys(previous: Record<string, unknown> | null, next: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(previous || {}), ...Object.keys(next)]);
  const out: string[] = [];
  for (const key of keys) {
    const before = previous ? String(previous[key] ?? "") : "";
    const after = String(next[key] ?? "");
    if (before !== after && after) out.push(key);
  }
  return out;
}

function names(keys: string[], allowed: Set<string>): string {
  return keys.filter((key) => allowed.has(key)).sort().join(", ");
}

export function routesForEvent(input: {
  entityType: string;
  source: string;
  actor: string;
  payload: Record<string, unknown>;
  changed?: string[];
}): FeedRoute[] {
  if (input.entityType === "site" && input.actor === "system" && input.source === DERIVED_POWER_SOURCE) {
    return [{ audience: "indie", kind: "data_change", text: "Power rating recalculated.", after: "derived power" }];
  }
  const source = `${input.source} ${input.actor}`;
  const keys = input.changed || Object.keys(input.payload);
  const routes: FeedRoute[] = [];
  if (input.entityType === "comms") routes.push({ audience: "muse", kind: "data_change", text: "Comms recorded.", after: "direction" });
  if (input.entityType === "activity" && input.payload.type === "capture") {
    routes.push({ audience: "muse", kind: "data_change", text: "Capture recorded.", after: "capture" });
  }
  if (input.entityType === "activity" && input.payload.summary === RECEIPT_ACTIVITY_SUMMARY) {
    routes.push({
      audience: "muse",
      kind: "data_change",
      text: "Moved to Financial screen on package receipt.",
      after: String(input.payload.source_link || "receipt"),
    });
  }
  if (input.entityType === "stage" && input.payload.decision_source === "agent") {
    const receipt = input.payload.receipt;
    const row = receipt && typeof receipt === "object" ? (receipt as Record<string, unknown>) : {};
    const cite = [row.document, row.received_at, row.comms_id, row.email_date].map((part) => String(part || "").trim()).filter(Boolean).join("; ");
    routes.push({
      audience: "muse",
      kind: "data_change",
      text: "Moved to Financial screen on package receipt.",
      after: cite || "receipt",
    });
  }
  if (input.entityType === "activity" && input.payload.type === "photos") {
    routes.push({ audience: "indie", kind: "data_change", text: "Photo updated.", after: "photos" });
  }
  if (/mirror/i.test(source)) routes.push({ audience: "indie", kind: "data_change", text: "Mirror updated.", after: "mirror" });
  const schema = names(keys, new Set(SCHEMA_FIELDS));
  const photos = names(keys, new Set(PHOTO_FIELDS));
  const distance = names(keys, DISTANCE_FIELDS);
  const checks = keys.filter((key) => (CHECK_FIELDS as readonly string[]).includes(key));
  const failed = checks.filter((key) => FAILING.has(String(input.payload[key] || "").trim().toLowerCase()));
  if (schema) routes.push({ audience: "indie", kind: "data_change", text: "Schema updated.", after: schema });
  if (photos) routes.push({ audience: "indie", kind: "data_change", text: "Photo updated.", after: photos });
  if (distance) routes.push({ audience: "muse", kind: "data_change", text: "Distance updated.", after: distance });
  if (failed.length) routes.push({ audience: "indie", kind: "check_failed", text: "A check failed.", after: failed.sort().join(", ") });
  if (!routes.length && input.entityType === "stage") {
    routes.push({ audience: "indie", kind: "data_change", text: "Stage updated.", after: "stage" });
  }
  if (!routes.length && input.entityType === "site") {
    routes.push({ audience: "indie", kind: "data_change", text: "Site updated.", after: "site" });
  }
  const seen = new Set<string>();
  return routes.filter((route) => {
    const key = `${route.audience}:${route.kind}:${route.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function brokerMatchFeed(siteId: string): FeedInsert {
  return {
    kind: "broker_match",
    refId: `pending:${siteId}`,
    siteId,
    actor: "system",
    text: "Broker matching is not available yet.",
    threadKey: `broker:${siteId}`,
    audience: "muse",
  };
}

const UNPROCESSED_EVENT = `NOT EXISTS (
  SELECT 1 FROM agent_inbox i
  WHERE split_part(i.idempotency_key, ':', 1) = 'event'
    AND split_part(i.idempotency_key, ':', 2) = e.id
)`;

export type FeedSyncBatch = { scanned: number; projected: number };

type FeedEvent = {
  id: string;
  entity_type: string;
  entity_id: string;
  site_id: string;
  payload: unknown;
  source: string;
  actor: string;
  run_id: string | null;
  created_at: string;
  prior_payload: unknown;
};

export type EventWindow = { from?: string; before?: string };
type Cursor = Pick<FeedEvent, "created_at" | "id">;

const EVENT_WINDOW = `($1::timestamptz IS NULL OR e.created_at >= $1)
  AND ($2::timestamptz IS NULL OR e.created_at < $2)
  AND ${UNPROCESSED_EVENT}`;

async function pendingPage(sql: Sql, window: EventWindow, limit: number, cursor?: Cursor): Promise<FeedEvent[]> {
  const rows = await sql.query<FeedEvent>(
    `SELECT e.id, e.entity_type, e.entity_id, e.site_id, e.payload, e.source, e.actor, e.run_id,
       e.created_at::text AS created_at,
       (SELECT p.payload FROM events p
        WHERE p.entity_type = e.entity_type AND p.entity_id = e.entity_id
          AND (p.created_at, p.id) < (e.created_at, e.id)
        ORDER BY p.created_at DESC, p.id DESC LIMIT 1) AS prior_payload
     FROM events e WHERE ${EVENT_WINDOW}
       AND ($3::timestamptz IS NULL OR (e.created_at, e.id) > ($3::timestamptz, $4::text))
     ORDER BY e.created_at, e.id LIMIT $5`,
    [window.from || null, window.before || null, cursor?.created_at || null, cursor?.id || "", limit],
  );
  return rows.rows;
}

function plannedRows(event: FeedEvent): FeedInsert[] {
  const excluded = isExcludedSite(event.site_id) || isExcludedSite(event.entity_id);
  const payload = asObject(event.payload);
  const routes = excluded ? [] : routesForEvent({
    entityType: event.entity_type,
    source: event.source,
    actor: event.actor,
    payload,
    changed: changedKeys(event.prior_payload == null ? null : asObject(event.prior_payload), payload),
  });
  const shared = { threadKey: `event:${event.id}`, createdAt: event.created_at };
  const siteId = excluded ? "portfolio" : event.site_id || event.entity_id || "portfolio";
  if (!routes.length) {
    return [{ ...shared, kind: "data_change", subtype: "skip", refId: event.id, siteId,
      recordId: siteId, actor: "system", text: "No feed route.", audience: "muse", idempotencyKey: eventSkipKey(event.id) }];
  }
  const rows = new Map<string, FeedInsert>();
  for (const route of routes) {
    const key = route.kind === "check_failed" ? `event:${event.id}:indie:check` : `event:${event.id}:${route.audience}`;
    if (!rows.has(key)) rows.set(key, { ...shared, kind: route.kind, subtype: event.entity_type,
      refId: event.entity_id, siteId, actor: event.actor, text: route.text, audience: route.audience,
      after: route.after, runId: event.run_id || "", idempotencyKey: key });
  }
  return [...rows.values()];
}

export async function feedBacklog(sql: Sql, window: EventWindow = {}) {
  const result = await sql.query<{ n: string; oldest: string | null; age: number | null }>(
    `SELECT count(*)::text AS n, min(e.created_at)::text AS oldest,
       extract(epoch from (now() - min(e.created_at)))::int AS age
     FROM events e WHERE ${EVENT_WINDOW}`, [window.from || null, window.before || null],
  );
  const row = result.rows[0];
  return { count: Number(row.n), oldest: row.oldest, oldestSeconds: Math.max(0, Number(row.age || 0)) };
}

export async function countUnprocessedEvents(sql: Sql): Promise<number> {
  return (await feedBacklog(sql)).count;
}

type RouteCounts = { events: number; skipped: number; museRows: number; indieRows: number };
const emptyCounts = (): RouteCounts => ({ events: 0, skipped: 0, museRows: 0, indieRows: 0 });

export async function previewFeed(sql: Sql, window: EventWindow = {}) {
  const byType: Record<string, RouteCounts> = {};
  let cursor: Cursor | undefined;
  for (;;) {
    const events = await pendingPage(sql, window, EVENT_FEED_LIMIT, cursor);
    for (const event of events) {
      const category = ENTITY_TYPES.find(type => type === event.entity_type) ?? "other";
      const counts = byType[category] ??= emptyCounts();
      counts.events++;
      for (const row of plannedRows(event)) {
        if (row.subtype === "skip") counts.skipped++;
        else if (row.audience === "muse") counts.museRows++;
        else counts.indieRows++;
      }
    }
    if (events.length < EVENT_FEED_LIMIT) break;
    cursor = events[events.length - 1];
  }
  const totals = emptyCounts();
  for (const counts of Object.values(byType)) {
    totals.events += counts.events;
    totals.skipped += counts.skipped;
    totals.museRows += counts.museRows;
    totals.indieRows += counts.indieRows;
  }
  return { ...totals, byType };
}

/** Commit a whole batch together. A failure cannot leave a partially routed event marked complete. */
export async function syncEventFeed(sql: Sql, limit = EVENT_FEED_LIMIT, window: EventWindow = {}): Promise<FeedSyncBatch> {
  const size = Math.max(1, Math.min(EVENT_FEED_LIMIT, Math.floor(limit) || EVENT_FEED_LIMIT));
  await sql.exec("BEGIN");
  try {
    const events = await pendingPage(sql, window, size);
    let projected = 0;
    for (const event of events) {
      for (const row of plannedRows(event)) {
        const saved = await insertFeedRow(sql, row);
        if (saved && row.subtype !== "skip") projected++;
      }
    }
    await sql.exec("COMMIT");
    return { scanned: events.length, projected };
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
}

const STALE_DAYS = 14;

export async function sweepStale(sql: Sql, now = new Date()): Promise<number> {
  const rows = await sql.query<{ site_id: string }>(
    `SELECT site_id FROM (
       SELECT site_id, updated_at AS touched FROM sites
       UNION ALL
       SELECT site_id, updated_at FROM site_stages
     ) s
     GROUP BY site_id
     HAVING max(touched) < $1::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM events e
          WHERE e.site_id = s.site_id AND e.created_at > $1::timestamptz
        )`,
    [new Date(now.getTime() - STALE_DAYS * 24 * 60 * 60 * 1000).toISOString()],
  );
  const day = now.toISOString().slice(0, 10);
  let wrote = 0;
  for (const row of rows.rows) {
    if (isExcludedSite(row.site_id)) continue;
    const saved = await insertFeedRow(sql, {
      kind: "stale",
      refId: `${row.site_id}:${day}`,
      siteId: row.site_id,
      actor: "system",
      text: "No change recorded in 14 days.",
      threadKey: `stale:${row.site_id}:${day}`,
      audience: "both",
      idempotencyKey: `stale:${row.site_id}:${day}`,
    });
    if (saved) wrote += 1;
  }
  return wrote;
}
