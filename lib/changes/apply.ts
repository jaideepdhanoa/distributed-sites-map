import { canDecide, resolveActionRole } from "@/lib/actions/roles";
import { loadNdaSnapshot } from "@/lib/ndaLoad";
import { getUsers } from "@/lib/users";
import { FINANCIAL_PACKAGE, readPackageTags } from "@/lib/tags/package";
import { canMaintainSites, isWriteAgent } from "@/lib/agent/identity";
import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "@/lib/actions/db";
import { InputError } from "@/lib/actions/text";
import {
  DERIVED_POWER_SOURCE,
  INDIE_IDENTITY_FIELDS,
  SITE_FIELDS,
  SITE_NUMERIC_FIELDS,
  emptySiteFields,
  brokerMirrorCell,
  mirrorWrites,
  parseSheet,
  photoCanonical,
  photosFromCanonical,
  pricePerAcre,
  sheetCanonical,
  writesCanonical,
  type PhotoRef,
  type SiteField,
} from "./site";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { storeComment } from "@/lib/comments/record";
import { derivePowerRating } from "@/lib/score/power-rating";
import { storeConflict } from "@/lib/conflicts/record";
import { retractPnlLine, storePnlLine } from "@/lib/pnl/store";
import { storeSiteSpace } from "@/lib/spaces/store";
import type { ActivityPayload, Actor, CommentPayload, CommsPayload, ConflictPayload, NdaPayload, ParsedChange, PnlLinePayload, SitePayload, SiteSpacePayload, StagePayload, TagPayload } from "./schema";
import { AGENT_STAGE_DECISION_SOURCE, RECEIPT_ACTIVITY_SUMMARY, formatZonedTimestamp, isPnlRetract, parseZonedTimestamp, receiptCitation, validateBatch } from "./schema";
import { CREATE_MARKETS } from "./site";
import { isQuickLube } from "@/lib/labels";
import { addressConflict, normalizeAddress } from "@/lib/quickLube";
import { factConflicts, normalizeApn } from "@/lib/universeMatch";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import { marketCode, serviceAreaCode } from "./stageLabel";
import { LISTING_ID, SITE_ID, type EntityType, type Market, type ServiceAreaClass } from "./vocab";

export type { Actor } from "./schema";

export type ChangeResult = {
  entity_type: EntityType;
  entity_id: string;
  site_id: string;
  event_id: string;
  /** Separate system audit event for an automatic power change, on the same version. */
  derived_event_id?: string;
  version: number;
  /** Set when this result minted or replayed a site. */
  universe_id?: string;
  listing_id?: string;
};

export type ApplyResult = {
  ok: true;
  replayed: boolean;
  run_id: string;
  idempotency_key: string;
  results: ChangeResult[];
};

export type ApplyOptions = { joinTransaction?: boolean };

export type VersionConflict = {
  entity_type: EntityType;
  site_id: string;
  entity_id: string;
  expected_version: number;
  actual_version: number;
};

export class VersionConflictError extends Error {
  readonly status = 409;
  readonly conflicts: VersionConflict[];
  constructor(conflicts: VersionConflict[]) {
    super("Version conflict");
    this.name = "VersionConflictError";
    this.conflicts = conflicts;
  }
}

export class IdempotencyConflictError extends InputError {
  constructor() {
    super("This Idempotency-Key was already used for a different batch.", 409);
    this.name = "IdempotencyConflictError";
  }
}

function canonicalJson(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function requestHash(actor: Actor, changes: ParsedChange[]): string {
  return createHash("sha256").update(canonicalJson({ actor: actor.id, kind: actor.kind, changes })).digest("hex");
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

async function lockKey(sql: Sql, key: string): Promise<void> {
  await sql.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [key]);
}

async function tableIdFloor(sql: Sql, name: "activity" | "comms" | "pnl_period" | "pnl_line"): Promise<number> {
  const prefix = name === "activity" ? "A-" : name === "comms" ? "CM-" : name === "pnl_period" ? "PP-" : "PL-";
  const table = name === "activity" ? "activities" : name === "comms" ? "comms_entries" : name === "pnl_period" ? "pnl_periods" : "pnl_lines";
  const rows = await sql.query<{ entity_id: string }>(`SELECT entity_id FROM ${table}`);
  let max = 0;
  for (const row of rows.rows) max = Math.max(max, numericSuffix(prefix, textOf(row.entity_id)));
  return max;
}

async function mint(sql: Sql, name: "activity" | "comms" | "event" | "pnl_period" | "pnl_line" | "site_space" | "data_conflict" | "comment"): Promise<number> {
  if (name === "event" || name === "pnl_period" || name === "pnl_line" || name === "site_space" || name === "data_conflict" || name === "comment") {
    const result = await sql.query<{ value: number | string }>(
      `INSERT INTO id_counters (name, value)
       VALUES ($1, 1)
       ON CONFLICT (name) DO UPDATE SET value = id_counters.value + 1
       RETURNING value`,
      [name],
    );
    return Number(result.rows[0]?.value || 0);
  }
  // Above the counter and above every id already stored. The import raises the
  // counter to the highest workbook id, including rows that were not copied in.
  const counter = await sql.query<{ value: number | string }>(`SELECT value FROM id_counters WHERE name = $1`, [name]);
  const current = Number(counter.rows[0]?.value || 0);
  const next = Math.max(current, await tableIdFloor(sql, name)) + 1;
  await sql.query(
    `INSERT INTO id_counters (name, value) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET value = GREATEST(id_counters.value, EXCLUDED.value)`,
    [name, next],
  );
  return next;
}

export function formatEntityId(kind: "activity" | "comms" | "event" | "pnl_period" | "pnl_line" | "site_space" | "data_conflict" | "comment", value: number): string {
  if (kind === "activity") return `A-${String(value).padStart(6, "0")}`;
  if (kind === "comms") return `CM-${String(value).padStart(4, "0")}`;
  if (kind === "pnl_period") return `PP-${String(value).padStart(6, "0")}`;
  if (kind === "pnl_line") return `PL-${String(value).padStart(6, "0")}`;
  if (kind === "site_space") return `SS-${String(value).padStart(6, "0")}`;
  if (kind === "data_conflict") return `CF-${String(value).padStart(6, "0")}`;
  if (kind === "comment") return `NT-${String(value).padStart(6, "0")}`;
  return `EV-${String(value).padStart(8, "0")}`;
}

async function readVersion(sql: Sql, change: ParsedChange): Promise<number> {
  if (change.entity_type === "tag") {
    const family = (change.payload as TagPayload).family;
    const result = await sql.query<{ version: number | string }>(
      `SELECT version FROM site_tags WHERE site_id = $1 AND family = $2`,
      [change.site_id, family],
    );
    return result.rows[0] ? Number(result.rows[0].version) : 0;
  }
  if (change.entity_type === "comment") {
    const result = await sql.query<{ version: number | string | null }>(
      `SELECT version FROM notes WHERE id = $1`,
      [change.entity_id],
    );
    const version = result.rows[0]?.version;
    return version == null ? 0 : Number(version);
  }
  if (change.entity_type === "nda") {
    const result = await sql.query<{ version: number | string }>(
      `SELECT version FROM nda_state WHERE nda_id = $1`,
      [change.site_id],
    );
    return result.rows[0] ? Number(result.rows[0].version) : 0;
  }
  if (change.entity_type === "stage" || change.entity_type === "site") {
    const table = change.entity_type === "stage" ? "site_stages" : "sites";
    const result = await sql.query<{ version: number | string }>(
      `SELECT version FROM ${table} WHERE site_id = $1`,
      [change.site_id],
    );
    return result.rows[0] ? Number(result.rows[0].version) : 0;
  }
  const table = change.entity_type === "activity"
    ? "activities"
    : change.entity_type === "pnl_line"
      ? "pnl_lines"
      : change.entity_type === "site_space"
        ? "site_spaces"
        : change.entity_type === "data_conflict"
          ? "data_conflicts"
          : "comms_entries";
  const column = change.entity_type === "site_space" ? "id" : "entity_id";
  const result = await sql.query<{ version: number | string }>(
    `SELECT version FROM ${table} WHERE ${column} = $1`,
    [change.entity_id],
  );
  return result.rows[0] ? Number(result.rows[0].version) : 0;
}

async function insertEvent(
  sql: Sql,
  input: {
    entityType: EntityType;
    entityId: string;
    siteId: string;
    payload: unknown;
    source: string;
    actor: string;
    idempotencyKey: string;
    runId: string | null;
  },
): Promise<string> {
  const eventId = formatEntityId("event", await mint(sql, "event"));
  await sql.query(
    `INSERT INTO events (id, entity_type, entity_id, site_id, payload, source, actor, idempotency_key, run_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9)`,
    [
      eventId,
      input.entityType,
      input.entityId,
      input.siteId,
      JSON.stringify(input.payload),
      input.source,
      input.actor,
      input.idempotencyKey,
      input.runId,
    ],
  );
  return eventId;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

export type StageWrite = {
  stored: Record<string, string>;
  /** Null when this insert is the site's first stage row. */
  previousStage: string | null;
};

export async function applyStage(
  sql: Sql,
  change: ParsedChange,
  actorId: string,
  version: number,
  mode: "api" | "workbook",
): Promise<StageWrite> {
  const payload = change.payload as StagePayload;
  const previous = await sql.query<{ stage: string; service_area_class: string }>(
    `SELECT stage, service_area_class FROM site_stages WHERE site_id = $1`,
    [change.site_id],
  );
  const previousStage = previous.rows[0] ? previous.rows[0].stage : null;
  const priorStage = previousStage || "";
  const bringingBack = priorStage === "Dropped" && payload.stage !== "Dropped";
  if (mode === "api" && bringingBack && !payload.reason?.trim()) {
    throw new InputError("Bring back needs a reason.");
  }
  const serviceArea =
    payload.service_area_class !== undefined
      ? payload.service_area_class
      : previous.rows[0]?.service_area_class || "";
  const keepReason = payload.stage === "Dropped" || bringingBack;
  const stored: Record<string, string> = {
    stage: payload.stage,
    market: payload.market,
    service_area_class: serviceArea,
    reason: keepReason ? payload.reason?.trim() || "" : "",
  };
  if (payload.stage === "Dropped") stored.dropped_by = actorId;
  if (bringingBack) stored.brought_back_by = actorId;
  await sql.query(
    `INSERT INTO site_stages (site_id, market, stage, service_area_class, reason, version, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (site_id) DO UPDATE SET
       market = EXCLUDED.market,
       stage = EXCLUDED.stage,
       service_area_class = EXCLUDED.service_area_class,
       reason = EXCLUDED.reason,
       version = EXCLUDED.version,
       updated_at = clock_timestamp(),
       updated_by = EXCLUDED.updated_by`,
    [change.site_id, stored.market, stored.stage, stored.service_area_class, stored.reason, version, actorId],
  );
  return { stored, previousStage };
}

async function writeActivity(
  sql: Sql,
  change: ParsedChange,
  entityId: string,
  actorId: string,
  version: number,
): Promise<Record<string, unknown>> {
  const payload = change.payload as ActivityPayload;
  const previous = await sql.query<{ payload: unknown; at_approximate?: boolean }>(
    `SELECT payload, at_approximate FROM activities WHERE entity_id = $1`,
    [entityId],
  );
  const prior = asObject(previous.rows[0]?.payload);
  // false clears a stored approximate flag. Omitting the field keeps it.
  const priorFlag = previous.rows[0]?.at_approximate === true || prior.at_approximate === true;
  const approximate = payload.at_approximate === true || (payload.at_approximate == null && priorFlag);
  const dateIso = (payload.date_iso ?? textOf(prior.date_iso)).trim();
  const stored: Record<string, unknown> = {
    date: payload.date,
    type: payload.type,
    summary: payload.summary,
    source_link: payload.source_link ?? textOf(prior.source_link),
  };
  if (dateIso) stored.date_iso = dateIso;
  // An empty provenance does not clear one that is already stored.
  const provenance = textOf(payload.provenance).trim() || textOf(prior.provenance).trim();
  if (provenance) stored.provenance = provenance;
  if (approximate) stored.at_approximate = true;
  await sql.query(
    `INSERT INTO activities (entity_id, site_id, payload, version, updated_by, at_approximate)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6)
     ON CONFLICT (entity_id) DO UPDATE SET
       site_id = EXCLUDED.site_id,
       payload = EXCLUDED.payload,
       version = EXCLUDED.version,
       updated_at = clock_timestamp(),
       updated_by = EXCLUDED.updated_by,
       at_approximate = EXCLUDED.at_approximate`,
    [entityId, change.site_id, JSON.stringify(stored), version, actorId, approximate],
  );
  return stored;
}

async function writeComms(
  sql: Sql,
  change: ParsedChange,
  entityId: string,
  actorId: string,
  version: number,
): Promise<Record<string, unknown>> {
  const payload = change.payload as CommsPayload;
  const previous = await sql.query<{
    payload: unknown;
    message_id?: string | null;
    thread_id?: string | null;
    link?: string | null;
    gmail_message_id?: string | null;
    gmail_thread_id?: string | null;
  }>(
    `SELECT payload, message_id, thread_id, link, gmail_message_id, gmail_thread_id
     FROM comms_entries WHERE entity_id = $1`,
    [entityId],
  );
  const priorRow = previous.rows[0];
  const prior = asObject(priorRow?.payload);
  const keep = (next: string | undefined, column: string | null | undefined, payloadKey: string) =>
    next !== undefined ? next : textOf(column) || textOf(prior[payloadKey]);
  const messageId = keep(payload.message_id, priorRow?.message_id, "message_id");
  const threadId = keep(payload.thread_id, priorRow?.thread_id, "thread_id");
  const link = keep(payload.link, priorRow?.link, "link");
  const gmailMessageId = keep(payload.gmail_message_id, priorRow?.gmail_message_id, "gmail_message_id");
  const gmailThreadId = keep(payload.gmail_thread_id, priorRow?.gmail_thread_id, "gmail_thread_id");
  const stored = {
    site_ids: payload.site_ids ?? change.site_id,
    direction: payload.direction,
    at: payload.at ?? textOf(prior.at),
    at_text: payload.at_text ?? textOf(prior.at_text),
    at_approximate: payload.at_approximate ?? prior.at_approximate === true,
    person: payload.person ?? textOf(prior.person),
    firm: payload.firm ?? textOf(prior.firm),
    channel: payload.channel ?? textOf(prior.channel),
    summary: payload.summary ?? textOf(prior.summary),
    subject: payload.subject ?? textOf(prior.subject),
    thread_id: threadId,
    link,
    asks_made: payload.asks_made ?? textOf(prior.asks_made),
    asks_answered: payload.asks_answered ?? textOf(prior.asks_answered),
    attachments: payload.attachments ?? textOf(prior.attachments),
    state_changes: payload.state_changes ?? textOf(prior.state_changes),
    workbook_source: payload.workbook_source ?? textOf(prior.workbook_source),
    message_id: messageId,
  };
  const relinkedBy = payload.relinked_by || textOf(prior.relinked_by);
  const relinkedFrom = payload.relinked_by ? payload.relinked_from || "" : textOf(prior.relinked_from);
  const recorded: Record<string, unknown> = { ...stored };
  if (relinkedBy) {
    recorded.relinked_from = relinkedFrom;
    recorded.relinked_by = relinkedBy;
  }
  await sql.query(
    `INSERT INTO comms_entries (
       entity_id, site_id, payload, version, updated_by, message_id, thread_id, link, gmail_message_id, gmail_thread_id
     ) VALUES ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, NULLIF($9, ''), NULLIF($10, ''))
     ON CONFLICT (entity_id) DO UPDATE SET
       site_id = EXCLUDED.site_id,
       payload = EXCLUDED.payload,
       version = EXCLUDED.version,
       updated_at = clock_timestamp(),
       updated_by = EXCLUDED.updated_by,
       message_id = EXCLUDED.message_id,
       thread_id = EXCLUDED.thread_id,
       link = EXCLUDED.link,
       gmail_message_id = EXCLUDED.gmail_message_id,
       gmail_thread_id = EXCLUDED.gmail_thread_id`,
    [entityId, change.site_id, JSON.stringify(recorded), version, actorId, messageId, threadId, link, gmailMessageId, gmailThreadId],
  );
  return recorded;
}

type SiteDb = Record<SiteField, string> & {
  power_rating?: string;
  power_rating_reason?: string;
  power_rating_inputs?: unknown;
  photo_refs: unknown;
  fact_sources: unknown;
  sheet: unknown;
  sheet_writes: unknown;
  facts: unknown;
  coord_status: string;
  version: number | string;
};

function undefinedColumn(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "42703");
}

async function readSite(sql: Sql, siteId: string): Promise<SiteDb | null> {
  // Older databases can lack the score or derived columns. Only SITE_FIELDS
  // are copied to the caller's site event, never the full database row.
  const result = await sql.query<SiteDb>("SELECT * FROM sites WHERE site_id = $1", [siteId]);
  return result.rows[0] || null;
}

type PowerDelta = Record<string, { before: unknown; after: unknown }>;

function changedPower(previous: SiteDb, derived: ReturnType<typeof derivePowerRating>): PowerDelta | undefined {
  const changes: PowerDelta = {};
  const next = { power_rating: derived.rating, power_rating_reason: derived.reason, power_rating_inputs: derived.inputs };
  for (const field of Object.keys(next) as (keyof typeof next)[]) {
    const before = previous[field];
    const after = next[field];
    // PostgreSQL jsonb can reorder object keys without changing the inputs.
    if (before !== undefined && canonicalJson(before) !== canonicalJson(after)) changes[field] = { before, after };
  }
  return Object.keys(changes).length ? changes : undefined;
}

function storedPhotos(value: unknown): PhotoRef[] {
  if (typeof value === "string") return photosFromCanonical(value);
  return photosFromCanonical(JSON.stringify(value ?? []));
}


function sitePlaceholders(includePoints: boolean, includeRating: boolean): string {
  const lines = [
    "$1, $2, $3, $4, $5, $6, $7, $8, $9, $10",
    "$11, $12, $13, $14, $15, $16, $17",
    "$18, $19, $20, $21",
    "$22, $23::jsonb, $24, $25, $26, $27, $28",
    "$29, $30, $31, $32",
  ];
  let n = 33;
  const take = (count: number, jsonbAt: number[] = []) => {
    const bits: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const index = n;
      n += 1;
      bits.push(jsonbAt.includes(i) ? `$${index}::jsonb` : `$${index}`);
    }
    return bits.join(", ");
  };
  if (includePoints) lines.push(take(4));
  if (includeRating) lines.push(take(3, [2]));
  lines.push(take(1));
  lines.push(take(4, [0, 1, 2, 3]));
  lines.push(take(2));
  return lines.join(",\n       ");
}

function siteUpsertSql(includePoints: boolean, includeRating: boolean): string {
  const points = includePoints ? ", economics_points, land_points, power_points, deal_points" : "";
  const rating = includeRating ? ", power_rating, power_rating_reason, power_rating_inputs" : "";
  const pointAssign = includePoints
    ? `economics_points = EXCLUDED.economics_points,
       land_points = EXCLUDED.land_points,
       power_points = EXCLUDED.power_points,
       deal_points = EXCLUDED.deal_points,`
    : "";
  const ratingAssign = includeRating
    ? `power_rating = EXCLUDED.power_rating,
       power_rating_reason = EXCLUDED.power_rating_reason,
       power_rating_inputs = EXCLUDED.power_rating_inputs,`
    : "";
  return `INSERT INTO sites (
       site_id, name, address, market, lat, lng, category, broker, firm, listing_url,
       asking_price, acreage, apn, land_value, improvement_value, county_value, county_value_basis,
       service_area_class, service_area_distance_mi, service_area_polygon, miles_to_depot,
       notes, photo_refs, photo_status, photo_diligence_count, photo_listing_count, photos_checked, photo_notes,
       universe_id, listing_status, score, location_points${points}${rating},
       coord_status, sheet, sheet_writes, facts, fact_sources, version, updated_by
     ) VALUES (
       ${sitePlaceholders(includePoints, includeRating)}
     )
     ON CONFLICT (site_id) DO UPDATE SET
       name = EXCLUDED.name,
       address = EXCLUDED.address,
       market = EXCLUDED.market,
       lat = EXCLUDED.lat,
       lng = EXCLUDED.lng,
       category = EXCLUDED.category,
       broker = EXCLUDED.broker,
       firm = EXCLUDED.firm,
       listing_url = EXCLUDED.listing_url,
       asking_price = EXCLUDED.asking_price,
       acreage = EXCLUDED.acreage,
       apn = EXCLUDED.apn,
       land_value = EXCLUDED.land_value,
       improvement_value = EXCLUDED.improvement_value,
       county_value = EXCLUDED.county_value,
       county_value_basis = EXCLUDED.county_value_basis,
       service_area_class = EXCLUDED.service_area_class,
       service_area_distance_mi = EXCLUDED.service_area_distance_mi,
       service_area_polygon = EXCLUDED.service_area_polygon,
       miles_to_depot = EXCLUDED.miles_to_depot,
       notes = EXCLUDED.notes,
       photo_refs = EXCLUDED.photo_refs,
       photo_status = EXCLUDED.photo_status,
       photo_diligence_count = EXCLUDED.photo_diligence_count,
       photo_listing_count = EXCLUDED.photo_listing_count,
       photos_checked = EXCLUDED.photos_checked,
       photo_notes = EXCLUDED.photo_notes,
       universe_id = EXCLUDED.universe_id,
       listing_status = EXCLUDED.listing_status,
       score = EXCLUDED.score,
       location_points = EXCLUDED.location_points,
       ${pointAssign}
       ${ratingAssign}
       coord_status = EXCLUDED.coord_status,
       sheet = EXCLUDED.sheet,
       sheet_writes = EXCLUDED.sheet_writes,
       facts = EXCLUDED.facts,
       fact_sources = EXCLUDED.fact_sources,
       version = EXCLUDED.version,
       updated_at = clock_timestamp(),
       updated_by = EXCLUDED.updated_by`;
}

async function writeSite(
  sql: Sql,
  change: ParsedChange,
  actorId: string,
  version: number,
  mode: "api" | "workbook",
): Promise<{ payload: Record<string, unknown>; powerDelta?: PowerDelta }> {
  const payload = change.payload as SitePayload;
  const previous = await readSite(sql, change.site_id);
  const priorFields = emptySiteFields();
  if (previous) {
    for (const field of SITE_FIELDS) {
      if (field === "photo_refs") priorFields.photo_refs = photoCanonical(storedPhotos(previous.photo_refs));
      else priorFields[field] = textOf(previous[field]);
    }
  }
  const stored = mode === "workbook" ? emptySiteFields() : { ...priorFields };
  const incoming = payload.fields || {};
  for (const field of SITE_FIELDS) {
    if (field === "photo_refs") {
      if (incoming.photo_refs !== undefined) stored.photo_refs = incoming.photo_refs || "[]";
      else if (mode === "workbook") stored.photo_refs = "[]";
      continue;
    }
    if (incoming[field] !== undefined) stored[field] = incoming[field] || "";
    else if (mode === "workbook") stored[field] = "";
  }
  if (mode === "api" && actorId === "indie" && incoming.acreage !== undefined) {
    const apn = normalizeApn(stored.apn);
    const citation = payload.sources?.acreage || "";
    // Compare whole parcel numbers, preserving leading zeros and ignoring common separators.
    const ids = citation.match(/[a-z0-9]+(?:[-.][a-z0-9]+)*/gi) || [];
    if (!apn || !ids.some(id => normalizeApn(id) === apn)) {
      throw new InputError("Cite the matching parcel number in sources.acreage.", 400, "acreage");
    }
  }
  const priorSources = asObject(previous?.fact_sources);
  const sources: Record<string, string> = {};
  for (const [key, value] of Object.entries(priorSources)) sources[key] = textOf(value);
  const priorSheet =
    mode === "workbook" ? {} : typeof previous?.sheet === "string" ? parseSheet(previous.sheet) : parseSheet(JSON.stringify(previous?.sheet ?? {}));
  const sheet = { ...priorSheet, ...(payload.sheet || {}) };
  const priorFacts: Record<string, unknown> = mode === "workbook" ? {} : asObject(previous?.facts);
  const facts: Record<string, string> = {};
  for (const [key, value] of Object.entries(priorFacts)) facts[key] = textOf(value);
  for (const [key, value] of Object.entries(payload.facts || {})) facts[key] = value || "";
  const coord = payload.coord_status ?? textOf(previous?.coord_status);
  const priorWrites =
    mode === "workbook"
      ? {}
      : typeof previous?.sheet_writes === "string"
        ? parseSheet(previous.sheet_writes)
        : parseSheet(JSON.stringify(previous?.sheet_writes ?? {}));
  const writes = { ...priorWrites };
  if (mode === "workbook") {
    for (const field of [...SITE_NUMERIC_FIELDS, "score", "location_points", "economics_points", "land_points", "power_points", "deal_points"] as const) {
      if (field === "lat" || field === "lng") continue;
      if (stored[field]) sources[field] = change.source;
      else delete sources[field];
    }
    const kind = coord.trim().toLowerCase();
    const coordSource =
      kind === "geocoded" || kind === "linked site" || kind === "failed"
        ? coord.trim()
        : kind === "listing" || kind === "from listing"
          ? "listing"
          : sheet.Lat || sheet.Lng || sheet.Lon
            ? change.source
            : "";
    if (coordSource && stored.lat) sources.lat = coordSource;
    else delete sources.lat;
    if (coordSource && stored.lng) sources.lng = coordSource;
    else delete sources.lng;
  } else {
    for (const [field, source] of Object.entries(payload.sources || {})) {
      const cleared = incoming[field as SiteField] === "" || facts[field] === "";
      if (cleared) delete sources[field];
      else if (source) sources[field] = source;
    }
    for (const field of SITE_NUMERIC_FIELDS) {
      if (incoming[field] === "") delete sources[field];
    }
    if (incoming.asking_price === "") {
      delete facts.asking_price_source;
      delete facts.asking_price_scope;
      delete facts.asking_price_as_of;
      delete facts.asking_price_previous;
    } else if (incoming.asking_price !== undefined) {
      const asOf = payload.facts?.asking_price_as_of;
      if (priorFacts.asking_price_as_of && (!asOf || asOf < textOf(priorFacts.asking_price_as_of))) {
        throw new InputError("Supply the scope and date of the current quote. Reconcile older evidence separately.");
      }
      if (!payload.facts?.asking_price_source) facts.asking_price_source = sources.asking_price || "";
      if (asOf && priorFields.asking_price !== incoming.asking_price) {
        facts.asking_price_previous = priorFields.asking_price;
      }
    }
    if (incoming.acreage === "") delete facts.land_acres_basis;
    if (canMaintainSites(actorId) && previous) {
      const nextSegment = incoming.category;
      const priorSegment = priorFields.category || "";
      if (nextSegment && priorSegment && priorSegment !== nextSegment) {
        const entityId = formatEntityId("data_conflict", await mint(sql, "data_conflict"));
        await storeConflict(sql, entityId, {
          siteId: change.site_id,
          subject: "segment",
          field: "segment",
          period: "",
          sources: [
            { value: priorSegment, document: textOf(priorSources.category) || textOf(priorSources.segment) || "on file", page: "prior" },
            { value: nextSegment, document: textOf(payload.sources?.segment) || textOf(payload.sources?.segment_group) || textOf(payload.sources?.category) || actorId, page: "update" },
          ],
          valueInUse: nextSegment,
          status: "open",
          resolutionNote: "",
          actor: actorId,
          at: new Date().toISOString(),
        }, 0);
      }
      for (const field of INDIE_IDENTITY_FIELDS) {
        const next = incoming[field];
        if (next === undefined || next === "") continue;
        const prior = priorFields[field] || "";
        if (!prior || prior === next) continue;
        const entityId = formatEntityId("data_conflict", await mint(sql, "data_conflict"));
        await storeConflict(sql, entityId, {
          siteId: change.site_id,
          subject: field === "acreage" ? "field" : field,
          field,
          period: "",
          sources: [
            { value: prior, document: textOf(priorSources[field]) || "on file", page: "prior" },
            { value: next, document: textOf(payload.sources?.[field]) || actorId, page: "update" },
          ],
          valueInUse: next,
          status: "open",
          resolutionNote: "",
          actor: actorId,
          at: new Date().toISOString(),
        }, 0);
      }
    }
    const brokerCell = priorSheet.Broker || priorSheet.broker || "";
    const edited = mirrorWrites(incoming, payload.facts || {}, { cell: brokerCell });
    if (incoming.broker !== undefined || incoming.firm !== undefined) {
      const decision = brokerMirrorCell(brokerCell, { broker: incoming.broker, firm: incoming.firm });
      if (decision.action === "skip") {
        if (incoming.broker !== undefined) console.log(JSON.stringify({ event: "broker_mirror_skipped", site_id: change.site_id, field: "broker" }));
        if (incoming.firm !== undefined) console.log(JSON.stringify({ event: "broker_mirror_skipped", site_id: change.site_id, field: "firm" }));
      }
    }
    for (const [header, value] of Object.entries(edited)) {
      if (!value) delete sheet[header];
      else sheet[header] = value;
    }
    for (const [header, value] of Object.entries(edited)) writes[header] = value;
  }
  const perAcre = pricePerAcre(stored.asking_price, stored.acreage);
  if (perAcre) facts.price_per_acre = perAcre;
  else delete facts.price_per_acre;
  const photos = storedPhotos(stored.photo_refs);
  const derived = derivePowerRating({ market: stored.market, ...facts });
  const throughLocation = [
    change.site_id,
    stored.name,
    stored.address,
    stored.market,
    stored.lat,
    stored.lng,
    stored.category,
    stored.broker,
    stored.firm,
    stored.listing_url,
    stored.asking_price,
    stored.acreage,
    stored.apn,
    stored.land_value,
    stored.improvement_value,
    stored.county_value,
    stored.county_value_basis,
    stored.service_area_class,
    stored.service_area_distance_mi,
    stored.service_area_polygon,
    stored.miles_to_depot,
    stored.notes,
    JSON.stringify(photos),
    stored.photo_status,
    stored.photo_diligence_count,
    stored.photo_listing_count,
    stored.photos_checked,
    stored.photo_notes,
    stored.universe_id,
    stored.listing_status,
    stored.score,
    stored.location_points,
  ];
  const pointValues = [stored.economics_points, stored.land_points, stored.power_points, stored.deal_points];
  const ratingValues = [derived.rating, derived.reason, JSON.stringify(derived.inputs)];
  const tail = [
    coord,
    sheetCanonical(sheet),
    writesCanonical(writes),
    JSON.stringify(facts),
    JSON.stringify(sources),
    version,
    actorId,
  ];
  const attempts: Array<[boolean, boolean]> = [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ];
  let saved = false;
  let powerDelta: PowerDelta | undefined;
  let lastError: unknown;
  for (const [includePoints, includeRating] of attempts) {
    try {
      await sql.query(
        siteUpsertSql(includePoints, includeRating),
        [
          ...throughLocation,
          ...(includePoints ? pointValues : []),
          ...(includeRating ? ratingValues : []),
          ...tail,
        ],
      );
      if (includeRating && previous) powerDelta = changedPower(previous, derived);
      saved = true;
      break;
    } catch (error) {
      if (!undefinedColumn(error)) throw error;
      lastError = error;
    }
  }
  if (!saved) throw lastError;
  return { payload: { ...stored, photo_refs: photoCanonical(photos), sources }, powerDelta };
}

function conflict(change: ParsedChange, entityId: string, actual: number): VersionConflictError {
  return new VersionConflictError([
    {
      entity_type: change.entity_type,
      site_id: change.site_id,
      entity_id: entityId,
      expected_version: change.expected_version,
      actual_version: actual,
    },
  ]);
}

async function writeTag(sql: Sql, change: ParsedChange, actorId: string, version: number): Promise<Record<string, unknown>> {
  const payload = change.payload as TagPayload;
  if (payload.family === "package") {
    if (payload.source_ref === FINANCIAL_PACKAGE) {
      const target = await sql.query("SELECT site_id FROM sites WHERE site_id = $1", [change.site_id]);
      if (!target.rows.length) throw new InputError("File a financial package on an existing Pipeline site.");
    } else if (version > 1 && (await readPackageTags(sql, change.site_id)).get(change.site_id)?.status) {
      throw new InputError("Update the filed package with source_ref financial_package and a dated since field.");
    }
  }
  const stored = {
    family: payload.family,
    code: payload.code,
    since_iso: payload.since || "",
    source_ref: payload.source_ref || "",
    note: payload.note || "",
    owner: payload.owner || "",
    due_on: payload.due_on || "",
    actor: actorId,
  };
  await sql.query(
    `INSERT INTO site_tags (site_id, family, code, since, since_iso, source_ref, note, owner, due_on, actor, version)
     VALUES ($1, $2, $3, CASE WHEN $4 = '' THEN NULL ELSE $4::timestamptz END, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (site_id, family) DO UPDATE SET
       code = EXCLUDED.code,
       since = EXCLUDED.since,
       since_iso = EXCLUDED.since_iso,
       source_ref = EXCLUDED.source_ref,
       note = EXCLUDED.note,
       owner = EXCLUDED.owner,
       due_on = EXCLUDED.due_on,
       actor = EXCLUDED.actor,
       version = EXCLUDED.version,
       updated_at = clock_timestamp()`,
    [change.site_id, stored.family, stored.code, stored.since_iso, stored.source_ref, stored.note, stored.owner, stored.due_on, stored.actor, version],
  );
  return stored;
}

const NDA_CLEAR_LABEL: Record<string, string> = {
  status: "status",
  waiting_on: "waiting on",
  court: "court",
  court_detail: "court detail",
  court_since: "court since",
  owner: "owner",
  next_step: "next step",
  next_step_due: "next step due",
  document_url: "document link",
  document_kind: "document kind",
  contact_name: "contact name",
  contact_email: "contact email",
  contact_phone: "contact phone",
  gmail_thread_ids: "email threads",
  covered_refs: "covered references",
};

const NDA_CLEAR_ORDER = [
  "status",
  "waiting_on",
  "court",
  "court_detail",
  "court_since",
  "owner",
  "next_step",
  "next_step_due",
  "document_url",
  "document_kind",
  "contact_name",
  "contact_email",
  "contact_phone",
  "gmail_thread_ids",
  "covered_refs",
];

function ndaClearPhrase(fields: readonly string[]): string {
  const wanted = new Set(fields);
  const labels = NDA_CLEAR_ORDER.filter((field) => wanted.has(field)).map((field) => NDA_CLEAR_LABEL[field]);
  if (labels.length === 0) return "";
  if (labels.length === 1) return `Cleared ${labels[0]}`;
  if (labels.length === 2) return `Cleared ${labels[0]} and ${labels[1]}`;
  return `Cleared ${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
}

async function writeNda(sql: Sql, change: ParsedChange, actorId: string, version: number): Promise<Record<string, unknown>> {
  const body = change.payload as NdaPayload;
  const prior = await sql.query<{ status: string; waiting_on: string; owner: string; next_step: string; stage: string }>(
    `SELECT status, waiting_on, owner, next_step, stage FROM nda_state WHERE nda_id = $1`,
    [change.site_id],
  );
  const current = prior.rows[0];
  const cleared = body.cleared || [];
  const clearing = new Set(cleared);
  const phrase = ndaClearPhrase(cleared);
  const kept = (field: string, incoming: string, stored: string, writing: boolean) => {
    if (clearing.has(field)) return "";
    if (writing && incoming) return incoming;
    return stored;
  };
  const editing = body.action === "edit" || body.action === "create";
  const status = kept("status", body.status, current?.status || "", body.action === "status" || editing);
  const waiting = kept("waiting_on", body.waiting_on, current?.waiting_on || "", body.action === "status" || editing);
  const owner = kept("owner", body.owner, current?.owner || "", body.action === "assign" || editing);
  const next = kept("next_step", body.next_step, current?.next_step || "", body.action === "next_step" || editing);
  const stage = body.stage || (body.action === "status" ? "" : current?.stage || "");
  const lastAction = body.action === "status" || body.stage
    ? `Status set to ${body.stage || status}`
    : body.action === "assign"
      ? `Owner set to ${owner}`
      : phrase
        ? phrase
        : body.action === "edit"
          ? "Dossier updated"
          : "Next step updated";
  const lastDate = body.at.slice(0, 10);
  await sql.query(
    `INSERT INTO nda_state (
       nda_id, status, waiting_on, owner, next_step, last_action, last_action_date, version, updated_by, updated_at,
       stage, court, court_detail, court_since, next_step_due, document_url, document_kind,
       contact_name, contact_email, contact_phone, gmail_thread_ids, covered_refs, source_ref
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9, now(),
       $10, $11, $12, NULLIF($13, '')::timestamptz, NULLIF($14, '')::date, $15, $16,
       $17, $18, $19, $20::text[], $21::text[], $22
     )
     ON CONFLICT (nda_id) DO UPDATE SET
       status = EXCLUDED.status,
       waiting_on = EXCLUDED.waiting_on,
       owner = EXCLUDED.owner,
       next_step = EXCLUDED.next_step,
       last_action = EXCLUDED.last_action,
       last_action_date = EXCLUDED.last_action_date,
       version = EXCLUDED.version,
       updated_by = EXCLUDED.updated_by,
       updated_at = now(),
       stage = CASE WHEN EXCLUDED.stage <> '' THEN EXCLUDED.stage ELSE nda_state.stage END,
       court = CASE WHEN 'court' = ANY($23::text[]) THEN '' WHEN EXCLUDED.court <> '' THEN EXCLUDED.court ELSE nda_state.court END,
       court_detail = CASE WHEN 'court_detail' = ANY($23::text[]) THEN '' WHEN EXCLUDED.court_detail <> '' THEN EXCLUDED.court_detail ELSE nda_state.court_detail END,
       court_since = CASE WHEN 'court_since' = ANY($23::text[]) THEN NULL ELSE COALESCE(EXCLUDED.court_since, nda_state.court_since) END,
       next_step_due = CASE WHEN 'next_step_due' = ANY($23::text[]) THEN NULL ELSE COALESCE(EXCLUDED.next_step_due, nda_state.next_step_due) END,
       document_url = CASE WHEN 'document_url' = ANY($23::text[]) THEN '' WHEN EXCLUDED.document_url <> '' THEN EXCLUDED.document_url ELSE nda_state.document_url END,
       document_kind = CASE WHEN 'document_kind' = ANY($23::text[]) THEN '' WHEN EXCLUDED.document_kind <> '' THEN EXCLUDED.document_kind ELSE nda_state.document_kind END,
       contact_name = CASE WHEN 'contact_name' = ANY($23::text[]) THEN '' WHEN EXCLUDED.contact_name <> '' THEN EXCLUDED.contact_name ELSE nda_state.contact_name END,
       contact_email = CASE WHEN 'contact_email' = ANY($23::text[]) THEN '' WHEN EXCLUDED.contact_email <> '' THEN EXCLUDED.contact_email ELSE nda_state.contact_email END,
       contact_phone = CASE WHEN 'contact_phone' = ANY($23::text[]) THEN '' WHEN EXCLUDED.contact_phone <> '' THEN EXCLUDED.contact_phone ELSE nda_state.contact_phone END,
       gmail_thread_ids = CASE WHEN 'gmail_thread_ids' = ANY($23::text[]) THEN '{}'::text[] WHEN cardinality(EXCLUDED.gmail_thread_ids) > 0 THEN EXCLUDED.gmail_thread_ids ELSE nda_state.gmail_thread_ids END,
       covered_refs = CASE WHEN 'covered_refs' = ANY($23::text[]) THEN '{}'::text[] WHEN cardinality(EXCLUDED.covered_refs) > 0 THEN EXCLUDED.covered_refs ELSE nda_state.covered_refs END,
       source_ref = CASE WHEN EXCLUDED.source_ref <> '' THEN EXCLUDED.source_ref ELSE nda_state.source_ref END`,
    [
      change.site_id, status, waiting, owner, next, lastAction, lastDate, version, actorId,
      stage, body.court, body.court_detail, body.court_since, body.next_step_due, body.document_url, body.document_kind,
      body.contact_name, body.contact_email, body.contact_phone, body.gmail_thread_ids, body.covered_refs, body.source_ref,
      cleared,
    ],
  );
  if (body.action === "status" || body.stage) {
    await sql.query(
      `INSERT INTO nda_history (id, nda_id, status, note, actor, at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
      [`NH-${randomUUID()}`, change.site_id, body.stage || status, body.note, actorId, body.at],
    );
  }
  if (phrase) {
    await sql.query(
      `INSERT INTO nda_history (id, nda_id, status, note, actor, at)
       VALUES ($1, $2, $3, $4, $5, $6::timestamptz)`,
      [`NH-${randomUUID()}`, change.site_id, phrase, body.action === "status" || body.stage ? "" : body.note, actorId, body.at],
    );
  }
  return {
    action: body.action,
    ...(body.action === "create" ? {
      counterparty_firm: body.counterparty_firm, scope: body.scope,
      create_hash: ndaCreateHash(body),
    } : {}),
    status,
    stage,
    court: clearing.has("court") ? "" : body.court,
    waiting_on: waiting,
    owner,
    next_step: next,
    next_step_due: clearing.has("next_step_due") ? "" : body.next_step_due,
    document_url: clearing.has("document_url") ? "" : body.document_url,
    document_kind: clearing.has("document_kind") ? "" : body.document_kind,
    note: body.note || phrase,
    ...(phrase ? { clear_note: phrase, cleared } : {}),
    source_ref: body.source_ref,
    last_action: lastAction,
    last_action_date: lastDate,
    at: body.at,
    actor: actorId,
  };
}

function ndaCreateHash(body: NdaPayload): string {
  return createHash("sha256").update(canonicalJson(body)).digest("hex");
}

async function prepareNdaCreate(sql: Sql, change: ParsedChange): Promise<string | ChangeResult> {
  const body = change.payload as NdaPayload;
  await lockKey(sql, "mint:nda");
  const prior = await sql.query<{ id: string; entity_id: string; create_hash: string }>(
    `SELECT id, entity_id, payload->>'create_hash' AS create_hash FROM events
     WHERE entity_type = 'nda' AND payload->>'action' = 'create' AND payload->>'source_ref' = $1 LIMIT 1`,
    [body.source_ref],
  );
  const event = prior.rows[0];
  if (event) {
    if (event.create_hash !== ndaCreateHash(body)) throw new InputError("This agreement reference already exists with different details.", 409);
    const version = await readVersion(sql, { ...change, site_id: event.entity_id });
    return { entity_type: "nda", entity_id: event.entity_id, site_id: event.entity_id, event_id: event.id, version };
  }
  const snapshot = loadNdaSnapshot();
  const stored = await sql.query<{ nda_id: string; duplicate: boolean }>(
    `SELECT nda_id, (source_ref = $1 OR ($2 <> '' AND document_url = $2)) AS duplicate FROM nda_state`,
    [body.source_ref, body.document_url],
  );
  const duplicate = stored.rows.find(row => row.duplicate);
  if (duplicate) throw new InputError(`This agreement is already filed under ${duplicate.nda_id}.`, 409);
  const ids = [...snapshot.register, ...Object.values(snapshot.sites), ...stored.rows];
  const floor = ids.reduce((max, row) => Math.max(max, numericSuffix("NDA-", row.nda_id)), 0);
  return `NDA-${String(floor + 1).padStart(3, "0")}`;
}

async function applyOne(
  sql: Sql,
  actor: Actor,
  change: ParsedChange,
  idempotencyKey: string,
  runId: string,
  mode: "api" | "workbook",
): Promise<ChangeResult> {
  if (change.entity_type === "site" && (change.payload as SitePayload).mint?.kind === "universe") {
    return applyUniverse(sql, actor, change, idempotencyKey, runId);
  }
  if (change.entity_type === "nda" && (change.payload as NdaPayload).action === "create") {
    const minted = await prepareNdaCreate(sql, change);
    if (typeof minted !== "string") return minted;
    change = { ...change, site_id: minted };
  }
  const tag = change.entity_type === "tag";
  const family = tag ? (change.payload as TagPayload).family : "";
  const siteKeyed = change.entity_type === "stage" || change.entity_type === "site" || change.entity_type === "nda";
  const lock = tag ? `tag:${change.site_id}:${family}` : siteKeyed ? `${change.entity_type}:${change.site_id}` : `${change.entity_type}:${change.entity_id || "new"}`;
  await lockKey(sql, lock);
  const mintedKind = change.entity_type === "comms"
    ? "comms"
    : change.entity_type === "pnl_line"
      ? "pnl_line"
      : change.entity_type === "site_space"
        ? "site_space"
        : change.entity_type === "data_conflict"
          ? "data_conflict"
          : change.entity_type === "comment"
            ? "comment"
            : "activity";
  if (change.listing_replay) {
    const replayVersion = await readVersion(sql, change);
    const event = await sql.query<{ id: string }>(
      `SELECT id FROM events WHERE entity_type = 'site' AND site_id = $1 ORDER BY created_at ASC, id ASC LIMIT 1`,
      [change.site_id],
    );
    const minted = change.payload as SitePayload;
    return {
      entity_type: "site",
      entity_id: change.site_id,
      site_id: change.site_id,
      event_id: event.rows[0]?.id || "",
      version: replayVersion,
      universe_id: minted.fields.universe_id || "",
      listing_id: minted.mint?.listing_id,
    };
  }
  const entityId = tag
    ? `${change.site_id}:${family}`
    : siteKeyed
    ? change.site_id
    : change.preserve_id && change.entity_id
      ? change.entity_id
      : change.expected_version === 0
        ? formatEntityId(mintedKind, await mint(sql, mintedKind))
        : change.entity_id || "";
  const actual = await readVersion(sql, { ...change, entity_id: entityId });
  if (actual !== change.expected_version) throw conflict(change, entityId, actual);
  const version = change.expected_version + 1;
  let payload: Record<string, unknown>;
  let powerDelta: PowerDelta | undefined;
  if (change.entity_type === "stage") {
    const stageBody = change.payload as StagePayload;
    if (stageBody.stage === "Dropped") {
      const account = getUsers().find(user => user.u === actor.id);
      if (mode !== "api" || actor.kind !== "human" || isWriteAgent(actor.id) ||
          !actor.role || !canDecide(actor.role) || !account || !canDecide(resolveActionRole(account))) {
        throw new InputError("Only a signed-in human reviewer can drop a site.", 403);
      }
      // The trigger checks this exact site and reviewer. The setting expires at transaction end.
      await sql.query("SELECT set_config('moove.drop_decision', jsonb_build_array($1::text, $2::text)::text, true)", [change.site_id, actor.id]);
    }
    const written = await applyStage(sql, change, actor.id, version, mode);
    if (stageBody.decision_source === "agent" && written.previousStage !== "1 Desk screen") {
      throw new InputError("An agent can only move a site from Desk screen to Financial screen.", 403);
    }
    const at = stageBody.at;
    payload = {
      ...written.stored,
      previous_stage: written.previousStage,
      ...(at ? { at } : {}),
      ...(stageBody.decision_source === "agent"
        ? { decision_source: "agent", receipt: stageBody.receipt, cited_source: change.source }
        : {}),
    };
  } else if (change.entity_type === "site") {
    ({ payload, powerDelta } = await writeSite(sql, change, actor.id, version, mode));
  } else if (change.entity_type === "nda") {
    payload = await writeNda(sql, change, actor.id, version);
  } else if (change.entity_type === "activity") {
    payload = await writeActivity(sql, change, entityId, actor.id, version);
  } else if (change.entity_type === "pnl_line" && isPnlRetract(change.payload)) {
    const written = await retractPnlLine(sql, {
      siteId: change.site_id,
      entityId,
      actorId: actor.id,
      version,
      payload: change.payload,
    });
    if (!written.ok) throw conflict(change, written.entityId, written.actual);
    payload = written.payload;
  } else if (change.entity_type === "tag") {
    payload = await writeTag(sql, change, actor.id, version);
  } else if (change.entity_type === "pnl_line") {
    const written = await storePnlLine(sql, {
      siteId: change.site_id,
      entityId,
      expectedVersion: change.expected_version,
      actorId: actor.id,
      version,
      payload: change.payload as PnlLinePayload,
      mintPeriod: async () => formatEntityId("pnl_period", await mint(sql, "pnl_period")),
    });
    if (!written.ok) throw conflict(change, written.entityId, written.actual);
    payload = written.payload;
  } else if (change.entity_type === "data_conflict") {
    const body = change.payload as ConflictPayload;
    const written = await storeConflict(sql, entityId, {
      siteId: change.site_id,
      subject: body.subject,
      field: body.field,
      period: body.period,
      sources: body.sources,
      valueInUse: body.value_in_use,
      status: body.status,
      resolutionNote: body.resolution_note,
      actor: actor.id,
      at: body.at,
    }, change.expected_version);
    if ("conflict" in written) throw conflict(change, written.conflict.id, written.conflict.version);
    const stored = written.record;
    payload = {
      subject: stored.subject,
      field: stored.field,
      period: stored.period,
      sources: stored.sources,
      value_in_use: stored.valueInUse,
      status: stored.status,
      resolution_note: stored.resolutionNote,
      created_by: stored.createdBy,
      updated_by: stored.updatedBy,
      created_at: stored.createdAt,
      updated_at: stored.updatedAt,
      actor: actor.id,
      at: body.at,
    };
  } else if (change.entity_type === "comment") {
    const body = change.payload as CommentPayload;
    const written = await storeComment(sql, entityId, {
      siteId: change.site_id,
      parentId: body.parent_id || null,
      anchor: body.anchor
        ? {
            type: body.anchor.type,
            siteId: change.site_id,
            line: body.anchor.line,
            period: body.anchor.period,
            spaceId: body.anchor.space_id,
            label: "",
          }
        : null,
      body: body.body ?? null,
      tag: body.tag ?? null,
      mentions: body.mentions ?? null,
      resolved: body.resolved ?? null,
      actor: actor.id,
      at: body.at,
    }, change.expected_version);
    if (!written.ok) throw conflict(change, written.id, written.version);
    payload = {
      anchor: {
        type: written.anchor.type,
        line: written.anchor.line,
        period: written.anchor.period,
        space_id: written.anchor.spaceId,
        label: written.anchor.label,
      },
      tag: written.tag,
      resolved: written.resolved,
      parent_id: body.parent_id || "",
      actor: actor.id,
      at: body.at,
    };
  } else if (change.entity_type === "site_space") {
    const space = change.payload as SiteSpacePayload;
    payload = await storeSiteSpace(sql, {
      siteId: change.site_id,
      entityId,
      actorId: actor.id,
      version,
      deleted: space.deleted === true,
      box: space.deleted
        ? undefined
        : {
            center: { lng: space.center_lng, lat: space.center_lat },
            lengthFt: space.length_ft,
            widthFt: space.width_ft,
            rotationDeg: space.rotation_deg,
          },
      type: space.deleted ? undefined : space.type,
      layout: space.deleted ? undefined : space.layout,
    });
  } else {
    change.payload = await attachCommsRelink(sql, actor, change);
    payload = await writeComms(sql, change, entityId, actor.id, version);
  }
  if (change.entity_type === "site" && (change.payload as SitePayload).mint) {
    await rememberMint(sql, actor, change);
  }
  const stageBody = change.entity_type === "stage" ? (change.payload as StagePayload) : null;
  const eventId = await insertEvent(sql, {
    entityType: change.entity_type,
    entityId,
    siteId: change.site_id,
    payload,
    source: stageBody?.decision_source === "agent" ? AGENT_STAGE_DECISION_SOURCE : change.source,
    actor: actor.id,
    idempotencyKey,
    runId,
  });
  // Keep the audit delta out of the site snapshot stream used for feed diffs.
  // Both events commit together. No extra site write, version or search update.
  const derivedEventId = powerDelta ? await insertEvent(sql, {
    entityType: "site",
    entityId: `${entityId}:derived-power`,
    siteId: change.site_id,
    payload: { trigger_event_id: eventId, site_version: version, changes: powerDelta },
    source: DERIVED_POWER_SOURCE,
    actor: SYSTEM_ACTOR.id,
    idempotencyKey: `${idempotencyKey}#derived-power`,
    runId,
  }) : undefined;
  try {
    const { indexRecord } = await import("@/lib/search/docs");
    const indexPayload = change.entity_type === "comment"
      ? { ...payload, body: (change.payload as CommentPayload).body || "" }
      : payload;
    await indexRecord(sql, {
      entityType: change.entity_type,
      entityId,
      siteId: change.site_id,
      payload: indexPayload,
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "search_index_error", name: error instanceof Error ? error.name : "error" }));
  }
  const minted = change.entity_type === "site" ? (change.payload as SitePayload).mint : undefined;
  return {
    entity_type: change.entity_type,
    entity_id: entityId,
    site_id: change.site_id,
    event_id: eventId,
    ...(derivedEventId ? { derived_event_id: derivedEventId } : {}),
    version,
    ...(minted ? { universe_id: (change.payload as SitePayload).fields.universe_id || "", listing_id: minted.listing_id } : {}),
  };
}

const SYSTEM_ACTOR: Actor = { id: "system", kind: "agent" };
const INITIAL_STAGE = "1 Desk screen";
const INITIAL_STAGE_SOURCE = "Initial stage for new capture";

async function ensureCapture(
  sql: Sql,
  actor: Actor,
  changes: ParsedChange[],
  idempotencyKey: string,
  runId: string,
  mode: "api" | "workbook",
): Promise<ChangeResult[]> {
  if (mode !== "api") return [];
  const extra: ChangeResult[] = [];
  for (const change of changes) {
    if (change.entity_type !== "site" || change.expected_version !== 0) continue;
    if ((change.payload as SitePayload).mint?.kind === "universe") continue;
    if (isExcludedSite(change.site_id)) continue;
    const staged = await sql.query<{ version: number | string }>(`SELECT version FROM site_stages WHERE site_id = $1`, [change.site_id]);
    if (!staged.rows.length) {
      const site = await sql.query<{ market: string; service_area_class: string }>(
        `SELECT market, service_area_class FROM sites WHERE site_id = $1`,
        [change.site_id],
      );
      const market = marketCode(site.rows[0]?.market || "", change.site_id);
      if (!market) throw new InputError("That site has no market.");
      const area = serviceAreaCode(site.rows[0]?.service_area_class || "");
      const at = formatZonedTimestamp();
      const payload: StagePayload = { stage: INITIAL_STAGE, market: market as Market, at };
      if (area) payload.service_area_class = area as ServiceAreaClass;
      extra.push(
        await applyOne(
          sql,
          SYSTEM_ACTOR,
          {
            entity_type: "stage",
            site_id: change.site_id,
            expected_version: 0,
            source: INITIAL_STAGE_SOURCE,
            payload,
          },
          `${idempotencyKey}#initial-stage:${change.site_id}`,
          runId,
          "api",
        ),
      );
    }
    const hasActivity = changes.some((row) => row.entity_type === "activity" && row.site_id === change.site_id);
    const alreadyAdded = hasActivity
      ? { rows: [{}] }
      : await sql.query(
          `SELECT 1 FROM activities WHERE site_id = $1 AND payload->>'summary' = 'Site added' LIMIT 1`,
          [change.site_id],
        );
    if (change.promoted) {
      const promoted = await sql.query(
        `SELECT 1 FROM activities WHERE site_id = $1 AND payload->>'summary' = 'Promoted from Universe' LIMIT 1`,
        [change.site_id],
      );
      if (!promoted.rows.length) {
        const zoned = parseZonedTimestamp(formatZonedTimestamp());
        if (!zoned) throw new InputError("Use an ISO-8601 time with a zone offset.");
        const payload: ActivityPayload = { date: zoned.date, date_iso: zoned.iso, type: "capture", summary: "Promoted from Universe" };
        extra.push(
          await applyOne(
            sql,
            actor,
            {
              entity_type: "activity",
              site_id: change.site_id,
              expected_version: 0,
              source: change.source,
              payload,
            },
            `${idempotencyKey}#promoted:${change.site_id}`,
            runId,
            "api",
          ),
        );
      }
    }
    if (!hasActivity && !alreadyAdded.rows.length) {
      const zoned = parseZonedTimestamp(formatZonedTimestamp());
      if (!zoned) throw new InputError("Use an ISO-8601 time with a zone offset.");
      const payload: ActivityPayload = { date: zoned.date, date_iso: zoned.iso, type: "capture", summary: "Site added" };
      extra.push(
        await applyOne(
          sql,
          actor,
          {
            entity_type: "activity",
            site_id: change.site_id,
            expected_version: 0,
            source: change.source,
            payload,
          },
          `${idempotencyKey}#initial-activity:${change.site_id}`,
          runId,
          "api",
        ),
      );
    }
  }
  return extra;
}

async function ensureReceiptMoves(
  sql: Sql,
  actor: Actor,
  changes: ParsedChange[],
  idempotencyKey: string,
  runId: string,
  mode: "api" | "workbook",
): Promise<ChangeResult[]> {
  if (mode !== "api") return [];
  const extra: ChangeResult[] = [];
  for (const change of changes) {
    if (change.entity_type !== "stage") continue;
    const stage = change.payload as StagePayload;
    if (stage.decision_source !== "agent" || !stage.receipt) continue;
    const existing = await sql.query(
      `SELECT 1 FROM activities WHERE site_id = $1 AND payload->>'summary' = $2 LIMIT 1`,
      [change.site_id, RECEIPT_ACTIVITY_SUMMARY],
    );
    if (existing.rows.length) continue;
    const zoned = parseZonedTimestamp(formatZonedTimestamp());
    if (!zoned) throw new InputError("Use an ISO-8601 time with a zone offset.");
    const payload: ActivityPayload = {
      date: zoned.date,
      date_iso: zoned.iso,
      type: "stage",
      summary: RECEIPT_ACTIVITY_SUMMARY,
      source_link: receiptCitation(stage.receipt),
    };
    extra.push(
      await applyOne(
        sql,
        actor,
        {
          entity_type: "activity",
          site_id: change.site_id,
          expected_version: 0,
          source: AGENT_STAGE_DECISION_SOURCE,
          payload,
        },
        `${idempotencyKey}#receipt:${change.site_id}`,
        runId,
        mode,
      ),
    );
  }
  return extra;
}

export async function applyParsedChanges(
  sql: Sql,
  actor: Actor,
  idempotencyKey: string,
  changes: ParsedChange[],
  notes: string,
  mode: "api" | "workbook" = "api",
  options?: ApplyOptions,
): Promise<ApplyResult> {
  const join = options?.joinTransaction === true;
  const hash = requestHash(actor, changes);
  await sql.exec(join ? "SAVEPOINT apply_batch" : "BEGIN");
  try {
    await lockKey(sql, `idem:${idempotencyKey}`);
    const existing = await sql.query<{ request_hash: string; response: unknown }>(
      `SELECT request_hash, response FROM change_receipts WHERE idempotency_key = $1 FOR UPDATE`,
      [idempotencyKey],
    );
    const prior = existing.rows[0];
    if (prior) {
      if (prior.request_hash !== hash) throw new IdempotencyConflictError();
      const stored = asObject(prior.response) as unknown as ApplyResult;
      await sql.exec(join ? "RELEASE SAVEPOINT apply_batch" : "ROLLBACK");
      return { ...stored, replayed: true };
    }
    const runId = `run_${randomUUID().replaceAll("-", "")}`;
    await sql.query(
      `INSERT INTO runs (id, actor, status, counts, notes) VALUES ($1, $2, 'running', '{}'::jsonb, $3)`,
      [runId, actor.id, notes.slice(0, 500)],
    );
    const results: ChangeResult[] = [];
    const writable = await prepareMintedSites(sql, changes);
    for (let index = 0; index < writable.length; index += 1) {
      results.push(await applyOne(sql, actor, writable[index], `${idempotencyKey}#${index}`, runId, mode));
    }
    results.push(...(await ensureCapture(sql, actor, writable, idempotencyKey, runId, mode)));
    results.push(...(await ensureReceiptMoves(sql, actor, writable, idempotencyKey, runId, mode)));
    if (results.some((row) => row.entity_type === "stage")) {
      await sql.exec("SAVEPOINT proposal_close");
      try {
        const { closeProposalsForStageDrops } = await import("@/lib/actions/proposalClose");
        await closeProposalsForStageDrops(sql, actor.id, results);
        await sql.exec("RELEASE SAVEPOINT proposal_close");
      } catch (error) {
        await sql.exec("ROLLBACK TO SAVEPOINT proposal_close");
        const { missingCloseSchema } = await import("@/lib/actions/proposalClose");
        if (!missingCloseSchema(error)) throw error;
        console.error(JSON.stringify({ event: "proposal_close_skipped" }));
      }
    }
    const counts: Record<string, number> = { changes: results.length };
    for (const result of results) counts[result.entity_type] = (counts[result.entity_type] || 0) + 1;
    await sql.query(
      `UPDATE runs SET status = 'succeeded', finished_at = clock_timestamp(), counts = $2::jsonb WHERE id = $1`,
      [runId, JSON.stringify(counts)],
    );
    const response: ApplyResult = { ok: true, replayed: false, run_id: runId, idempotency_key: idempotencyKey, results };
    await sql.query(
      `INSERT INTO change_receipts (idempotency_key, request_hash, response, actor) VALUES ($1, $2, $3::jsonb, $4)`,
      [idempotencyKey, hash, JSON.stringify(response), actor.id],
    );
    await sql.exec(join ? "RELEASE SAVEPOINT apply_batch" : "COMMIT");
    try {
      const { scheduleEmbed } = await import("@/lib/search/embed");
      scheduleEmbed();
    } catch (error) {
      console.error(JSON.stringify({ event: "embedding_error", name: error instanceof Error ? error.name : "error" }));
    }
    return response;
  } catch (error) {
    try {
      await sql.exec(join ? "ROLLBACK TO SAVEPOINT apply_batch" : "ROLLBACK");
    } catch {
      // The connection already closed the transaction.
    }
    throw error;
  }
}

export async function applyBatch(sql: Sql, actor: Actor, idempotencyKey: string, body: unknown, options?: ApplyOptions): Promise<ApplyResult> {
  const { key, changes } = validateBatch(actor, idempotencyKey, body);
  return applyParsedChanges(sql, actor, key, changes, "api", "api", options);
}

const LABELED_ID = /^(PIPE|LAND|WB)-([A-Z]{2,4})-(\d+)$/;

/** Highest suffix for each PIPE, LAND, or WB prefix. The name is the id_counters key. */
export function labeledIdFloors(ids: string[]): { name: string; value: number }[] {
  const max = new Map<string, number>();
  for (const id of ids) {
    const match = LABELED_ID.exec(String(id || "").trim());
    if (!match) continue;
    const name = `${match[1]}:${match[2]}`;
    max.set(name, Math.max(max.get(name) || 0, Number(match[3])));
  }
  return [...max.entries()].map(([name, value]) => ({ name, value }));
}

function formatLabeled(prefix: string, value: number): string {
  return `${prefix}${String(value).padStart(4, "0")}`;
}

async function nextLabeled(sql: Sql, counter: string, prefix: string, scans: string[]): Promise<string> {
  await lockKey(sql, `mint:${counter}`);
  let floor = 0;
  const counterRow = await sql.query<{ value: number | string }>(`SELECT value FROM id_counters WHERE name = $1`, [counter]);
  floor = Math.max(floor, Number(counterRow.rows[0]?.value || 0));
  for (const scan of scans) {
    const rows = await sql.query<{ id: string }>(scan, [`${prefix}%`]);
    for (const row of rows.rows) floor = Math.max(floor, numericSuffix(prefix, String(row.id || "")));
  }
  let next = floor + 1;
  let id = formatLabeled(prefix, next);
  while (isExcludedSite(id)) {
    next += 1;
    id = formatLabeled(prefix, next);
  }
  await sql.query(
    `INSERT INTO id_counters (name, value) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET value = GREATEST(id_counters.value, EXCLUDED.value)`,
    [counter, next],
  );
  return id;
}

/** Next Universe id for one market. Locks the counter for the transaction. */
export async function mintUniverseId(sql: Sql, market: string): Promise<string> {
  const universePrefix = `WB-${market}-`;
  return nextLabeled(sql, `WB:${market}`, universePrefix, [
    `SELECT universe_id AS id FROM sites WHERE universe_id LIKE $1`,
    `SELECT universe_id AS id FROM universe_rows WHERE universe_id LIKE $1`,
    `SELECT universe_id AS id FROM site_mints WHERE universe_id LIKE $1`,
  ]);
}

/** Next PIPE/LAND id and the next Universe id for one market. Locks each counter for the transaction. */
export async function mintSitePair(
  sql: Sql,
  kind: "pipeline" | "land",
  market: string,
): Promise<{ siteId: string; universeId: string }> {
  const prefix = kind === "land" ? "LAND" : "PIPE";
  const sitePrefix = `${prefix}-${market}-`;
  const siteId = await nextLabeled(sql, `${prefix}:${market}`, sitePrefix, [
    `SELECT site_id AS id FROM sites WHERE site_id LIKE $1`,
    `SELECT site_id AS id FROM site_mints WHERE site_id LIKE $1`,
  ]);
  const universeId = await mintUniverseId(sql, market);
  return { siteId, universeId };
}

function universeHash(payload: SitePayload): string {
  const fields = { ...payload.fields };
  delete fields.universe_id;
  return createHash("sha256")
    .update(
      canonicalJson({
        kind: "universe",
        market: fields.market || "",
        address_key: normalizeAddress(fields.address || ""),
        fields,
        facts: payload.facts || {},
        sources: payload.sources || {},
      }),
    )
    .digest("hex");
}

function listingHash(payload: SitePayload): string {
  const mint = payload.mint;
  const fields = { ...payload.fields };
  delete fields.universe_id;
  return createHash("sha256")
    .update(
      canonicalJson({
        kind: mint?.kind || "",
        listing_id: mint?.listing_id || "",
        market: fields.market || "",
        fields,
        sources: payload.sources || {},
      }),
    )
    .digest("hex");
}

async function knownAddresses(sql: Sql): Promise<string[]> {
  const rows = await sql.query<{ address: string }>(
    `SELECT address FROM sites WHERE address <> ''
     UNION ALL
     SELECT address FROM universe_rows WHERE address <> ''`,
  );
  const found = rows.rows.map((row) => row.address);
  const file = readGeneratedOptional("sites.geojson") as { features?: { properties?: { address?: string } }[] } | undefined;
  for (const feature of file?.features || []) {
    const address = feature.properties?.address;
    if (address) found.push(address);
  }
  return found;
}

function withUniverseId(change: ParsedChange, payload: SitePayload, universeId: string, replay: boolean): ParsedChange {
  return {
    ...change,
    site_id: "",
    universe_replay: replay,
    payload: { ...payload, fields: { ...payload.fields, universe_id: universeId } },
  };
}

async function prepareUniverseCreate(
  sql: Sql,
  change: ParsedChange,
  payload: SitePayload,
  market: string,
  claimed: Set<string>,
  pending: Map<string, { universeId: string; hash: string }>,
): Promise<ParsedChange> {
  const address = payload.fields.address || "";
  const key = normalizeAddress(address);
  if (!key) throw new InputError("A universe row needs an address.");
  const lock = `${market}:${key}`;
  const hash = universeHash(payload);
  await lockKey(sql, `universe:${lock}`);
  const waiting = pending.get(lock);
  if (waiting) {
    if (waiting.hash !== hash) throw new InputError("This address was already used for a different universe row.", 409);
    return withUniverseId(change, payload, waiting.universeId, true);
  }
  const existing = await sql.query<{ universe_id: string; request_hash: string }>(
    `SELECT universe_id, request_hash FROM universe_rows WHERE market = $1 AND address_key = $2`,
    [market, key],
  );
  const prior = existing.rows[0];
  if (prior) {
    if (prior.request_hash !== hash) throw new InputError("This address was already used for a different universe row.", 409);
    if (key) claimed.add(key);
    return withUniverseId(change, payload, prior.universe_id, true);
  }
  const known = await knownAddresses(sql);
  if (claimed.has(key) || addressConflict(address, known)) {
    throw new InputError("This address matches an existing site.", 409);
  }
  claimed.add(key);
  const universeId = await mintUniverseId(sql, market);
  pending.set(lock, { universeId, hash });
  return withUniverseId(change, payload, universeId, false);
}

async function prepareMintedSites(sql: Sql, changes: ParsedChange[]): Promise<ParsedChange[]> {
  const prepared: ParsedChange[] = [];
  const claimed = new Set<string>();
  const pendingUniverse = new Map<string, { universeId: string; hash: string }>();
  for (const change of changes) {
    if (change.site_listing_id) {
      const parent = prepared.find(row => row.entity_type === "site" &&
        (row.payload as SitePayload).mint?.listing_id === change.site_listing_id);
      if (!parent?.site_id) throw new InputError("The referenced listing must have a site create earlier in the same batch.");
      prepared.push({ ...change, site_id: parent.site_id });
      continue;
    }
    const mint = change.entity_type === "site" ? (change.payload as SitePayload).mint : undefined;
    if (!mint || change.expected_version !== 0 || change.site_id) {
      prepared.push(change);
      continue;
    }
    const payload = change.payload as SitePayload;
    const market = payload.fields.market || "";
    if (!CREATE_MARKETS.includes(market as (typeof CREATE_MARKETS)[number])) {
      throw new InputError("A new site needs a market of PHX, LAS, or MIA.");
    }
    if (mint.kind === "universe") {
      prepared.push(await prepareUniverseCreate(sql, change, payload, market, claimed, pendingUniverse));
      continue;
    }
    const hash = listingHash(payload);
    await lockKey(sql, `listing:${mint.listing_id}`);
    const existing = await sql.query<{ site_id: string; universe_id: string; request_hash: string }>(
      `SELECT site_id, universe_id, request_hash FROM site_mints WHERE listing_id = $1`,
      [mint.listing_id],
    );
    const prior = existing.rows[0];
    if (prior) {
      if (prior.request_hash !== hash) throw new InputError("This listing id was already used for a different site.", 409);
      prepared.push({
        ...change,
        site_id: prior.site_id,
        listing_replay: true,
        payload: { ...payload, fields: { ...payload.fields, universe_id: prior.universe_id } },
      });
      continue;
    }
    if (mint.kind !== "pipeline" && mint.kind !== "land") {
      throw new InputError("A new site needs a kind of pipeline or land.");
    }
    const address = payload.fields.address || "";
    const key = normalizeAddress(address);
    const hit = await matchingUniverse(sql, market, address, payload.fields.apn || "");
    if (hit && (hit.site_id.trim() !== "" || mint.kind !== "pipeline")) {
      throw new InputError("This address matches an existing site.", 409);
    }
    if (hit && mint.kind === "pipeline") {
      const conflicts = factConflicts(factBag(hit.facts), payload.facts || {});
      if (conflicts.length) {
        console.error(JSON.stringify({ event: "universe_promote_conflict", universe_id: hit.universe_id, fields: conflicts }));
        throw new InputError("This address matches a universe row whose facts disagree.", 409);
      }
      if (key) claimed.add(key);
      const siteId = await nextLabeled(sql, `PIPE:${market}`, `PIPE-${market}-`, [
        `SELECT site_id AS id FROM sites WHERE site_id LIKE $1`,
        `SELECT site_id AS id FROM site_mints WHERE site_id LIKE $1`,
      ]);
      prepared.push({
        ...change,
        site_id: siteId,
        promoted: true,
        payload: { ...payload, fields: { ...payload.fields, universe_id: hit.universe_id } },
      });
      continue;
    }
    if (isQuickLube(payload.fields.category)) {
      const known = await knownAddresses(sql);
      if ((key && claimed.has(key)) || addressConflict(address, known)) {
        throw new InputError("This address matches an existing site.", 409);
      }
      if (key) claimed.add(key);
    }
    const minted = await mintSitePair(sql, mint.kind, market);
    prepared.push({
      ...change,
      site_id: minted.siteId,
      payload: { ...payload, fields: { ...payload.fields, universe_id: minted.universeId } },
    });
  }
  return prepared;
}

async function applyUniverse(
  sql: Sql,
  actor: Actor,
  change: ParsedChange,
  idempotencyKey: string,
  runId: string,
): Promise<ChangeResult> {
  const payload = change.payload as SitePayload;
  const universeId = payload.fields.universe_id || "";
  if (!universeId) throw new InputError("A universe row needs a market of PHX, LAS, or MIA.");
  await lockKey(sql, `universe-id:${universeId}`);
  if (change.universe_replay) {
    const event = await sql.query<{ id: string }>(
      `SELECT id FROM events WHERE entity_type = 'site' AND entity_id = $1 ORDER BY created_at ASC, id ASC LIMIT 1`,
      [universeId],
    );
    return {
      entity_type: "site",
      entity_id: universeId,
      site_id: "",
      event_id: event.rows[0]?.id || "",
      version: 1,
      universe_id: universeId,
    };
  }
  const fields = payload.fields;
  const addressKey = normalizeAddress(fields.address || "");
  await sql.query(
    `INSERT INTO universe_rows (
       universe_id, market, site_id, name, address, category, apn, lat, lng, listing_url, broker, listing_id,
       counted, created_by, facts, fact_sources, service_area_class, miles_to_depot, address_key, request_hash
     ) VALUES (
       $1, $2, '', $3, $4, $5, $6, $7, $8, $9, $10, '',
       'Yes', $11, $12::jsonb, $13::jsonb, $14, $15, $16, $17
     )`,
    [
      universeId,
      fields.market || "",
      fields.name || "",
      fields.address || "",
      fields.category || "",
      fields.apn || "",
      fields.lat || "",
      fields.lng || "",
      fields.listing_url || "",
      fields.broker || "",
      actor.id,
      JSON.stringify(payload.facts || {}),
      JSON.stringify(payload.sources || {}),
      fields.service_area_class || "",
      fields.miles_to_depot || "",
      addressKey,
      universeHash(payload),
    ],
  );
  const recorded = {
    kind: "universe",
    universe_id: universeId,
    name: fields.name || "",
    address: fields.address || "",
    market: fields.market || "",
    category: fields.category || "",
    service_area_class: fields.service_area_class || "",
    miles_to_depot: fields.miles_to_depot || "",
    lat: fields.lat || "",
    lng: fields.lng || "",
    apn: fields.apn || "",
    facts: payload.facts || {},
    sources: payload.sources || {},
  };
  const eventId = await insertEvent(sql, {
    entityType: "site",
    entityId: universeId,
    siteId: "",
    payload: recorded,
    source: change.source,
    actor: actor.id,
    idempotencyKey,
    runId,
  });
  try {
    const { indexRecord } = await import("@/lib/search/docs");
    await indexRecord(sql, {
      entityType: "site",
      entityId: universeId,
      siteId: universeId,
      payload: recorded,
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "search_index_error", name: error instanceof Error ? error.name : "error" }));
  }
  return {
    entity_type: "site",
    entity_id: universeId,
    site_id: "",
    event_id: eventId,
    version: 1,
    universe_id: universeId,
  };
}

function factBag(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (item == null) continue;
    out[key] = String(item);
  }
  return out;
}

async function matchingUniverse(
  sql: Sql,
  market: string,
  address: string,
  apn: string,
): Promise<{ universe_id: string; site_id: string; facts: unknown } | null> {
  const key = normalizeAddress(address);
  const apnKey = normalizeApn(apn);
  if (!key && !apnKey) return null;
  const query = `SELECT universe_id, site_id, facts
     FROM universe_rows
     WHERE market = $1 AND merged_into = ''
       AND (
         ($2 <> '' AND address_key = $2)
         OR ($3 <> '' AND regexp_replace(lower(apn), '[^a-z0-9]', '', 'g') = $3)
       )`;
  let rows: { universe_id: string; site_id: string; facts: unknown }[];
  try {
    rows = (await sql.query<{ universe_id: string; site_id: string; facts: unknown }>(query, [market, key, apnKey])).rows;
  } catch (error) {
    const missing = error instanceof Error && /merged_into|address_key/.test(error.message);
    if (!missing) throw error;
    return null;
  }
  const ids = [...new Set(rows.map((row) => row.universe_id))];
  if (ids.length > 1) throw new InputError("This address matches more than one universe row.", 409);
  return rows[0] || null;
}

async function rememberMint(sql: Sql, actor: Actor, change: ParsedChange): Promise<void> {
  const payload = change.payload as SitePayload;
  const mint = payload.mint;
  const universeId = payload.fields.universe_id || "";
  if (!mint || !universeId) return;
  const fields = payload.fields;
  if (change.promoted) {
    const updated = await sql.query(
      `UPDATE universe_rows
       SET site_id = $2,
           listing_id = $3,
           listing_url = CASE WHEN $4 = '' THEN listing_url ELSE $4 END,
           facts = facts || (
             SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
             FROM jsonb_each($5::jsonb) AS incoming(key, value)
             WHERE NOT (facts ? incoming.key)
           ),
           fact_sources = fact_sources || (
             SELECT COALESCE(jsonb_object_agg(key, value), '{}'::jsonb)
             FROM jsonb_each($6::jsonb) AS incoming(key, value)
             WHERE NOT (fact_sources ? incoming.key)
           )
       WHERE universe_id = $1 AND site_id = ''
       RETURNING universe_id`,
      [
        universeId,
        change.site_id,
        mint.listing_id,
        fields.listing_url || "",
        JSON.stringify(payload.facts || {}),
        JSON.stringify(payload.sources || {}),
      ],
    );
    if (!updated.rows.length) throw new InputError("This address matches an existing site.", 409);
    await sql.query(
      `INSERT INTO site_mints (listing_id, site_id, universe_id, kind, market, request_hash, actor)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [mint.listing_id, change.site_id, universeId, mint.kind, fields.market || "", listingHash(payload), actor.id],
    );
    return;
  }
  await sql.query(
    `INSERT INTO site_mints (listing_id, site_id, universe_id, kind, market, request_hash, actor)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [mint.listing_id, change.site_id, universeId, mint.kind, fields.market || "", listingHash(payload), actor.id],
  );
  await sql.query(
    `INSERT INTO universe_rows (
       universe_id, market, site_id, name, address, category, apn, lat, lng, listing_url, broker, listing_id, counted, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'Yes', $13)`,
    [
      universeId,
      fields.market || "",
      change.site_id,
      fields.name || "",
      fields.address || "",
      fields.category || "",
      fields.apn || "",
      fields.lat || "",
      fields.lng || "",
      fields.listing_url || "",
      fields.broker || "",
      mint.listing_id,
      actor.id,
    ],
  );
}

async function attachCommsRelink(sql: Sql, actor: Actor, change: ParsedChange): Promise<CommsPayload> {
  const payload: CommsPayload = { ...(change.payload as CommsPayload) };
  if (actor.kind !== "agent" || change.expected_version === 0) return payload;
  const prior = await sql.query<{ site_id: string }>(`SELECT site_id FROM comms_entries WHERE entity_id = $1`, [change.entity_id]);
  const current = (prior.rows[0]?.site_id || "").trim();
  if (current === change.site_id) return payload;
  const open = current === "" || LISTING_ID.test(current);
  if (!open || !SITE_ID.test(change.site_id)) {
    throw new InputError("An agent can only attach a comms row that has no site or a listing id.", 403);
  }
  if (payload.relink_from === undefined || payload.relink_from !== current) {
    throw new InputError("A comms relink names the current blank site or listing id in relink_from.");
  }
  payload.relinked_from = current;
  payload.relinked_by = actor.id;
  payload.site_ids = change.site_id;
  return payload;
}

/** Highest numeric suffix already stored, so a later mint does not reuse a workbook id. */
export async function raiseIdFloor(sql: Sql, name: string, value: number): Promise<void> {
  if (value < 1) return;
  await sql.query(
    `INSERT INTO id_counters (name, value) VALUES ($1, $2)
     ON CONFLICT (name) DO UPDATE SET value = GREATEST(id_counters.value, EXCLUDED.value)`,
    [name, value],
  );
}

export function numericSuffix(prefix: string, value: string): number {
  const match = new RegExp(`^${prefix}(\\d+)$`).exec(value);
  return match ? Number(match[1]) : 0;
}

export { insertEvent };
