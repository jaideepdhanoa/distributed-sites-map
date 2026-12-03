import { InputError } from "../actions/text";
import type { Sql } from "../actions/db";
import { safeSnapshot } from "../policy/banned";
import { readReview } from "./optionReview";
import { groundObservationSchema } from "./groundEvidence";
import { GROUND_NOTE_PREFIX, groundObservationTarget, readGroundObservation, type GroundObservation } from "./groundObservationNote";

export type StoredGroundObservation = GroundObservation & {
  audit: { siteId: string; noteId: string; author: string; recordedAt: string; editedAt?: string };
};

type ObservationRow = {
  target_id: string;
  target_kind: string;
  id: string;
  body: string;
  author_id: string;
  created_at: Date | string;
  updated_at: Date | string | null;
};

function timestamp(value: Date | string) {
  return new Date(value).toISOString().replace(/Z$/, "+00:00");
}

/** Older team reviews identify sources to check. They did not record source permission,
 * a dated inspection scope, or continuous availability of the approach. */
function legacyReviewLead(row: ObservationRow, body: string): GroundObservation | null {
  const review = readReview({ body, deleted: false, parentId: null });
  if (!review || (!review.measured && !review.useRight)) return null;
  const fields = [review.measured && "a measurement", review.useRight && "a use-rights review"].filter(Boolean);
  const checked = groundObservationSchema.safeParse({
    id: row.id,
    area: review.area,
    revision: review.revision,
    ...(review.frame !== "unavailable" ? { frame: review.frame } : {}),
    source: { kind: "other", reference: "Team space review " + row.id, date: timestamp(row.created_at).slice(0, 10), permission: "reference-only" },
    finding: "candidate",
    detail: "The earlier team note records " + fields.join(" and ") + ". Check its original source and operating scope.",
  });
  return checked.success ? checked.data : null;
}

/** Every independent observation is retained, including conflicting ones. */
export async function loadGroundObservations(sql: Sql, siteIds: string[]): Promise<Map<string, StoredGroundObservation[]>> {
  const ids = [...new Set(siteIds)].filter(id => groundObservationTarget(id));
  const result = new Map<string, StoredGroundObservation[]>();
  if (!ids.length) return result;
  const { rows } = await sql.query<ObservationRow>(
    `SELECT id, target_id, target_kind, body, author_id, created_at, updated_at
     FROM notes WHERE target_kind IN ('deal','site') AND target_id = ANY($1::text[])
       AND parent_id IS NULL AND deleted_at IS NULL AND (starts_with(body, $2) OR starts_with(body, $3))
     ORDER BY target_id, created_at, id`,
    [ids, GROUND_NOTE_PREFIX, "Space option review\n"],
  );
  for (const row of rows) {
    if (row.target_kind !== groundObservationTarget(row.target_id)?.targetKind) continue;
    const body = safeSnapshot(row.body);
    const observation = readGroundObservation(body) || legacyReviewLead(row, body);
    if (!observation) continue;
    const audit = {
      siteId: row.target_id, noteId: row.id, author: row.author_id, recordedAt: timestamp(row.created_at),
      ...(row.updated_at ? { editedAt: timestamp(row.updated_at) } : {}),
    };
    const records = result.get(row.target_id) || [];
    records.push({ ...observation, audit });
    result.set(row.target_id, records);
  }
  return result;
}

/** Caller runs inside the note creation receipt transaction. Lock one site so two
 * simultaneous submissions cannot assign different findings the same observation ID. */
export async function checkObservationId(sql: Sql, siteId: string, body: string, actor: string) {
  const observation = readGroundObservation(body);
  if (!observation) return;
  await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["ground-observation:" + siteId]);
  const { rows } = await sql.query<{ body: string; author_id: string }>(
    `SELECT body, author_id FROM notes WHERE target_kind = $1 AND target_id = $2
     AND parent_id IS NULL AND deleted_at IS NULL AND starts_with(body, $3)`,
    [groundObservationTarget(siteId)?.targetKind, siteId, GROUND_NOTE_PREFIX],
  );
  for (const row of rows) {
    if (readGroundObservation(row.body)?.id === observation.id && (row.body !== body || row.author_id !== actor)) {
      throw new InputError("That observation ID is already in use. Record a new observation.", 409);
    }
  }
}
