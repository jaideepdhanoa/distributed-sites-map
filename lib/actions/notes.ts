import { randomUUID } from "node:crypto";
import { assertClean, safeSnapshot } from "@/lib/policy/banned";
import { audit } from "./audit";
import type { Sql } from "./db";
import { mentionsBySource, parseMentionIds, replaceMentions, type Mention } from "./mentions";
import { attachRecommendation } from "@/lib/agent/recommend";
import { notifyNote } from "@/lib/alerts/notify";
import { autoFollow } from "@/lib/queue/follow";
import { recordAppEvent } from "@/lib/queue/events";
import { fileLookup, type RecordLookup } from "./records";
import { layoutAssessment } from "@/lib/spaces/assessmentLoad";
import { permanentSiteId } from "./suggestions";
import { InputError, parseBody, parseTarget, stamp, type TargetKind } from "./text";
import { isExcludedSite } from "@/lib/alerts/excluded";
import { SPACE_ID } from "@/lib/spaces/vocab";
import { checkObservationId } from "@/lib/spaces/groundObservationStore";
import { GROUND_NOTE_PREFIX, groundObservationNotification, readGroundObservation, validateGroundObservationNote } from "@/lib/spaces/groundObservationNote";
import { canAssessDistributedDeal, operatingNotePrefix, operatingReviewEnabled, readOperatingNote } from "@/lib/selection/operatingReviewNote";
import { readGeneratedOptional } from "@/lib/snapshot/read";
import type { Inputs } from "@/lib/selection/screen";
import { opportunityRegister } from "@/lib/selection/opportunityLoad";
import { suggestBrokerQuestion, type CommentAnchor } from "@/lib/comments/anchor";

export type ThreadKind = TargetKind | "suggestion" | "site_space" | "nda";

export type Note = {
  id: string;
  targetKind: ThreadKind;
  targetId: string;
  parentId: string | null;
  body: string;
  authorId: string;
  createdAt: string;
  updatedAt: string | null;
  deleted: boolean;
  resolvedAt: string | null;
  resolvedBy: string | null;
  mentions: Mention[];
  anchor: CommentAnchor | null;
  tag: string;
  entityId: string | null;
  version: number | null;
  brokerQuestion: string | null;
};

type NoteRow = {
  id: string;
  target_kind: ThreadKind;
  target_id: string;
  parent_id: string | null;
  body: string;
  author_id: string;
  created_at: Date | string;
  updated_at: Date | string | null;
  deleted_at: Date | string | null;
  resolved_at: Date | string | null;
  resolved_by: string | null;
  entity_id?: string | null;
  version?: number | string | null;
  anchor_type?: string | null;
  anchor_line?: string | null;
  anchor_period?: string | null;
  anchor_space_id?: string | null;
  anchor_label?: string | null;
  tag?: string | null;
  created_at_iso?: string | null;
};

const SELECT = `id, target_kind, target_id, parent_id, body, author_id, created_at, updated_at, deleted_at, resolved_at, resolved_by`;
const SELECT_ANCHOR = `${SELECT}, entity_id, version, anchor_type, anchor_line, anchor_period, anchor_space_id, anchor_label, tag, created_at_iso`;

function anchorOf(row: NoteRow): CommentAnchor | null {
  if (row.anchor_type !== "pnl_cell" && row.anchor_type !== "pnl_line" && row.anchor_type !== "space" && row.anchor_type !== "nda") return null;
  return {
    type: row.anchor_type,
    siteId: row.target_id,
    line: row.anchor_line || "",
    period: row.anchor_period || "",
    spaceId: row.anchor_space_id || "",
    label: row.anchor_label || "",
  };
}

function present(row: NoteRow): Note | null {
  const deleted = Boolean(row.deleted_at);
  const body = deleted ? "" : safeSnapshot(row.body);
  if (!deleted && !body) return null;
  const anchor = anchorOf(row);
  return {
    id: row.id,
    targetKind: row.target_kind,
    targetId: row.target_id,
    parentId: row.parent_id,
    body,
    authorId: row.author_id,
    createdAt: row.created_at_iso || stamp(row.created_at),
    updatedAt: row.updated_at ? stamp(row.updated_at) : null,
    deleted,
    resolvedAt: row.resolved_at ? stamp(row.resolved_at) : null,
    resolvedBy: row.resolved_by,
    mentions: [],
    anchor,
    tag: row.tag || "",
    entityId: row.entity_id || null,
    version: row.version == null ? null : Number(row.version),
    brokerQuestion: !row.parent_id && row.tag === "ask_broker" && anchor ? suggestBrokerQuestion(anchor) : null,
  };
}

function missingAnchorColumn(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code === "42703" || code === "42P01";
}

async function withMentions(sql: Sql, notes: Note[]): Promise<Note[]> {
  const map = await mentionsBySource(sql, "note", notes.map((note) => note.id));
  return notes.map((note) => ({ ...note, mentions: map.get(note.id) || [] }));
}

const NDA_ID = /^NDA-\d{3,}$/;

async function queueSiteId(sql: Sql, targetKind: ThreadKind, targetId: string, lookup?: RecordLookup): Promise<string> {
  if (targetKind === "nda") return targetId;
  if (targetKind === "site_space") {
    const found = await sql.query<{ site_id: string }>(`SELECT site_id FROM site_spaces WHERE id = $1`, [targetId]);
    const siteId = found.rows[0]?.site_id || "";
    if (!siteId || isExcludedSite(siteId)) throw new InputError("That space is not on a site.", 404);
    return siteId;
  }
  if (targetKind === "suggestion") {
    const found = await sql.query<{ target_kind: "site" | "deal"; target_id: string }>(
      `SELECT target_kind, target_id FROM suggestions WHERE id = $1`,
      [targetId],
    );
    const row = found.rows[0];
    if (!row) return targetId;
    return permanentSiteId(row.target_kind, row.target_id, lookup ?? await fileLookup());
  }
  return permanentSiteId(targetKind, targetId, lookup ?? await fileLookup());
}

async function loadNote(sql: Sql, id: string): Promise<NoteRow | null> {
  try {
    const rows = await sql.query<NoteRow>(`SELECT ${SELECT_ANCHOR} FROM notes WHERE id = $1`, [id]);
    return rows.rows[0] || null;
  } catch (error) {
    if (!missingAnchorColumn(error)) throw error;
    const rows = await sql.query<NoteRow>(`SELECT ${SELECT} FROM notes WHERE id = $1`, [id]);
    return rows.rows[0] || null;
  }
}

async function anchoredParent(sql: Sql, id: string): Promise<boolean> {
  try {
    const rows = await sql.query<{ anchor_type: string | null }>(`SELECT anchor_type FROM notes WHERE id = $1`, [id]);
    return Boolean(rows.rows[0]?.anchor_type);
  } catch (error) {
    if (missingAnchorColumn(error)) return false;
    throw error;
  }
}

export async function listNotes(sql: Sql, targetKind: ThreadKind, targetId: string): Promise<Note[]> {
  let rows;
  try {
    rows = await sql.query<NoteRow>(
      `SELECT ${SELECT_ANCHOR} FROM notes
       WHERE (target_kind = $1 AND target_id = $2)
          OR (target_id = $2 AND anchor_type IS NOT NULL)
       ORDER BY created_at ASC, id ASC`,
      [targetKind, targetId],
    );
  } catch (error) {
    if (!missingAnchorColumn(error)) throw error;
    rows = await sql.query<NoteRow>(
      `SELECT ${SELECT} FROM notes WHERE target_kind = $1 AND target_id = $2 ORDER BY created_at ASC, id ASC`,
      [targetKind, targetId],
    );
  }
  const notes = rows.rows.map(present).filter((row): row is Note => Boolean(row));
  return withMentions(sql, notes);
}

export async function createNote(
  sql: Sql,
  input: { targetKind: ThreadKind; targetId: string; body: string; authorId: string; openOnly?: boolean; parentId?: string | null; mentions?: unknown; recommendationId?: string | null },
  lookup?: RecordLookup,
): Promise<Note> {
  lookup = lookup ?? await fileLookup();
  const parentId = input.parentId?.trim() || null;
  let targetKind = input.targetKind;
  let targetId = input.targetId;
  if (targetKind === "suggestion") {
    const target = String(targetId || "").trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(target)) throw new InputError("That record id is not valid.");
    const found = await sql.query(`SELECT id FROM suggestions WHERE id = $1`, [target]);
    if (!found.rows.length) throw new InputError("That proposal is not in the queue.", 404);
    if (parentId) throw new InputError("Replies on a proposal stay one level deep.");
    targetId = target;
  } else if (targetKind === "site_space") {
    const target = String(targetId || "").trim();
    if (!SPACE_ID.test(target)) throw new InputError("That record id is not valid.");
    const found = await sql.query(`SELECT id FROM site_spaces WHERE id = $1`, [target]);
    if (!found.rows.length) throw new InputError("That space is not on the map.", 404);
    targetId = target;
  } else if (targetKind === "nda") {
    const target = String(targetId || "").trim().toUpperCase();
    if (!NDA_ID.test(target)) throw new InputError("That record id is not valid.");
    targetId = target;
  } else {
    const target = parseTarget(targetKind, targetId);
    if (!lookup(target.targetKind, target.targetId) && !(target.targetKind === "deal" && layoutAssessment(target.targetId))) {
      throw new InputError("That site or deal is not available.", 404);
    }
    targetKind = target.targetKind;
    targetId = target.targetId;
  }
  if (parentId) {
    if (await anchoredParent(sql, parentId)) throw new InputError("Reply on that thread through the comment.");
    const parent = await loadNote(sql, parentId);
    if (!parent || parent.deleted_at) throw new InputError("That note is not available.", 404);
    if (parent.parent_id) throw new InputError("Replies stay one level deep.");
    if (parent.target_kind !== targetKind || parent.target_id !== targetId) {
      throw new InputError("A reply stays on the same record.");
    }
  }
  const body = parseBody(input.body, "note", 2000);
  assertClean(body);
  if (body.startsWith(operatingNotePrefix)) {
    const record = lookup("deal", targetId);
    const site = record?.universe_id ? lookup("site", String(record.universe_id)) : null;
    if (!operatingReviewEnabled() || targetKind !== "deal" || parentId || site?.land_only || site?.quarantine ||
      !canAssessDistributedDeal(record) || opportunityRegister()?.sites[targetId]?.primary.disposition === "Service diligence") throw new InputError("Operating review unavailable on this record.", 403);
    const input = (readGeneratedOptional("selection-inputs.json") as Record<string, Inputs> | undefined)?.[targetId];
    if (input?.land) throw new InputError("Operating review unavailable on this record.", 403);
    if (!readOperatingNote(body)) throw new InputError("Check the operating review, scope, source and date.");
  }
  validateGroundObservationNote(body, targetKind, targetId, parentId);
  if (body.startsWith(GROUND_NOTE_PREFIX)) {
    if (isExcludedSite(String(lookup(targetKind === "site" ? "site" : "deal", targetId)?.linked_deal_id || ""))) {
      throw new InputError("That site is not available.", 404);
    }
    await checkObservationId(sql, targetId, body, input.authorId);
  }
  const duplicate = await sql.query<{ id: string }>(
    `SELECT id FROM notes
     WHERE target_kind = $1 AND target_id = $2 AND author_id = $3 AND body = $4
       AND deleted_at IS NULL
       AND parent_id IS NOT DISTINCT FROM $5 AND (NOT $6::boolean OR resolved_at IS NULL)
     ORDER BY created_at ASC
     LIMIT 1`,
    [targetKind, targetId, input.authorId, body, parentId, Boolean(input.openOnly)],
  );
  const duplicateId = duplicate.rows[0]?.id;
  if (duplicateId) {
    const saved = await loadNote(sql, duplicateId);
    const note = saved ? present(saved) : null;
    if (!note) throw new InputError("That note could not be saved.");
    const siteId = await queueSiteId(sql, targetKind, targetId, lookup);
    await recordAppEvent(sql, {
      siteId,
      type: parentId ? "reply" : "note",
      summary: parentId ? "New reply." : "New note.",
      actorId: input.authorId,
      refId: duplicateId,
    });
    return (await withMentions(sql, [note]))[0];
  }
  const mentionIds = parseMentionIds(input.mentions);
  const attached = await attachRecommendation(sql, {
    recommendationId: input.recommendationId,
    actorId: input.authorId,
    kind: "reply",
  });
  const id = randomUUID();
  await sql.query(
    `INSERT INTO notes (id, target_kind, target_id, parent_id, body, author_id, recommendation_id, drafted_by_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, targetKind, targetId, parentId, body, input.authorId, attached.recommendationId, attached.draftedByAgent],
  );
  await audit(sql, {
    actorId: input.authorId,
    action: parentId ? "note.reply" : "note.create",
    targetKind,
    targetId,
    after: { id, parentId, body, mentions: mentionIds, recommendationId: attached.recommendationId, draftedByAgent: attached.draftedByAgent },
  });
  const siteId = await queueSiteId(sql, targetKind, targetId, lookup);
  await replaceMentions(sql, { userIds: mentionIds, siteId, sourceKind: "note", sourceId: id });
  await recordAppEvent(sql, {
    siteId,
    type: parentId ? "reply" : "note",
    summary: parentId ? "New reply." : "New note.",
    actorId: input.authorId,
    refId: id,
  });
  try {
    const { indexRecord } = await import("@/lib/search/docs");
    await indexRecord(sql, { entityType: "note", entityId: id, siteId, payload: { body } });
  } catch (error) {
    console.error(JSON.stringify({ event: "search_index_error", name: error instanceof Error ? error.name : "error" }));
  }
  await autoFollow(sql, input.authorId, siteId);
  await notifyNote(sql, {
    noteId: id,
    siteId,
    recordId: targetId,
    siteName: sql.afterCommit ? String(lookup("deal", siteId)?.name || lookup("site", siteId)?.name || "").trim().slice(0, 160) : undefined,
    body: body.startsWith(operatingNotePrefix) ? "An operating review was recorded." : groundObservationNotification(body),
    authorId: input.authorId,
    parentId,
    mentionIds,
  });
  const saved = await loadNote(sql, id);
  const note = saved ? present(saved) : null;
  if (!note) throw new InputError("That note could not be saved.");
  return (await withMentions(sql, [note]))[0];
}

export async function editNote(sql: Sql, input: { id: string; body: string; actorId: string; mentions?: unknown }): Promise<Note> {
  const row = await loadNote(sql, input.id);
  if (!row || row.deleted_at) throw new InputError("That note is not available.", 404);
  if (row.anchor_type) throw new InputError("Edit that thread through the comment.");
  if (row.author_id !== input.actorId) throw new InputError("You do not have permission for that.", 403);
  const body = parseBody(input.body, "note", 2000);
  assertClean(body);
  if (row.body.startsWith(operatingNotePrefix) || body.startsWith(operatingNotePrefix)) {
    throw new InputError("Record a new operating review to retain the evidence history.");
  }
  validateGroundObservationNote(body, row.target_kind, row.target_id, row.parent_id);
  if (body.startsWith(GROUND_NOTE_PREFIX) || row.body.startsWith(GROUND_NOTE_PREFIX)) {
    const original = readGroundObservation(row.body);
    if (!original || original.id !== readGroundObservation(body)?.id) {
      throw new InputError("Keep the original observation ID, or record a new observation.");
    }
  }
  const mentionIds = input.mentions === undefined ? null : parseMentionIds(input.mentions);
  await sql.query(`UPDATE notes SET body = $2, updated_at = now() WHERE id = $1`, [input.id, body]);
  if (mentionIds) {
    const siteId = await queueSiteId(sql, row.target_kind, row.target_id);
    await replaceMentions(sql, { userIds: mentionIds, siteId, sourceKind: "note", sourceId: row.id });
    await notifyNote(sql, {
      noteId: row.id,
      siteId,
      recordId: row.target_id,
      body: groundObservationNotification(body),
      authorId: input.actorId,
      parentId: row.parent_id,
      mentionIds,
    });
  }
  await audit(sql, {
    actorId: input.actorId,
    action: "note.edit",
    targetKind: row.target_kind,
    targetId: row.target_id,
    before: { id: row.id, body: safeSnapshot(row.body) },
    after: { id: row.id, body },
  });
  const saved = await loadNote(sql, input.id);
  const note = saved ? present(saved) : null;
  if (!note) throw new InputError("That note could not be saved.");
  return (await withMentions(sql, [note]))[0];
}

export async function deleteNote(sql: Sql, input: { id: string; actorId: string }): Promise<void> {
  const row = await loadNote(sql, input.id);
  if (!row || row.deleted_at) throw new InputError("That note is not available.", 404);
  if (row.anchor_type) throw new InputError("That thread stays on the comment.");
  if (row.author_id !== input.actorId) throw new InputError("You do not have permission for that.", 403);
  await sql.query(`UPDATE notes SET deleted_at = now() WHERE id = $1`, [input.id]);
  await audit(sql, {
    actorId: input.actorId,
    action: "note.delete",
    targetKind: row.target_kind,
    targetId: row.target_id,
    before: { id: row.id, body: safeSnapshot(row.body) },
    after: { id: row.id, deleted: true },
  });
}

export async function resolveNote(sql: Sql, input: { id: string; actorId: string }): Promise<Note> {
  const row = await loadNote(sql, input.id);
  if (!row || row.deleted_at) throw new InputError("That note is not available.", 404);
  if (row.anchor_type) throw new InputError("Resolve that thread through the comment.");
  if (row.parent_id) throw new InputError("Resolve the thread, not a reply.");
  if (row.resolved_at) throw new InputError("That thread is already resolved.");
  await sql.query(`UPDATE notes SET resolved_at = now(), resolved_by = $2 WHERE id = $1`, [input.id, input.actorId]);
  await audit(sql, {
    actorId: input.actorId,
    action: "note.resolve",
    targetKind: row.target_kind,
    targetId: row.target_id,
    before: { id: row.id, resolved: false },
    after: { id: row.id, resolved: true },
  });
  const saved = await loadNote(sql, input.id);
  const note = saved ? present(saved) : null;
  if (!note) throw new InputError("That thread could not be resolved.");
  return (await withMentions(sql, [note]))[0];
}

export async function reopenNote(sql: Sql, input: { id: string; actorId: string }): Promise<Note> {
  const row = await loadNote(sql, input.id);
  if (!row || row.deleted_at) throw new InputError("That note is not available.", 404);
  if (row.anchor_type) throw new InputError("Reopen that thread through the comment.");
  if (row.parent_id) throw new InputError("Reopen the thread, not a reply.");
  if (!row.resolved_at) throw new InputError("That thread is already open.");
  await sql.query(`UPDATE notes SET resolved_at = NULL, resolved_by = NULL WHERE id = $1`, [input.id]);
  await audit(sql, {
    actorId: input.actorId,
    action: "note.reopen",
    targetKind: row.target_kind,
    targetId: row.target_id,
    before: { id: row.id, resolved: true },
    after: { id: row.id, resolved: false },
  });
  const saved = await loadNote(sql, input.id);
  const note = saved ? present(saved) : null;
  if (!note) throw new InputError("That thread could not be reopened.");
  return (await withMentions(sql, [note]))[0];
}
