import { z } from "zod";
import { InputError } from "../actions/text";
import type { Sql } from "../actions/db";

const id = z.uuid().transform(value => value.toLowerCase());
const versions = z.number().int().min(0).max(2147483646);
const relation = z.enum(["possible", "same_place", "distinct"]);
const common = {
  siteId: id, otherId: id, expectedRevision: versions,
  siteVersion: versions.min(1), otherVersion: versions.min(1),
  reason: z.string().trim().min(1).max(2000).refine(value => !value.includes("\0")),
};
export const identitySite = id;
export const identityCommand = z.discriminatedUnion("action", [
  z.strictObject({ ...common, action: z.literal("set"), relation }),
  z.strictObject({ ...common, action: z.literal("reverse") }),
]).refine(command => command.siteId !== command.otherId, "Choose two different records.");

export type IdentityRelation = z.infer<typeof relation>;
export type IdentityChange = {
  otherId: string; revision: number; action: "set" | "reverse"; previous: IdentityRelation | null;
  relation: IdentityRelation | null; reason: string; actor: string; at: string;
};

export async function identityHistory(sql: Sql, siteId: string): Promise<IdentityChange[]> {
  if (!(await sql.query("SELECT id FROM acq_sites WHERE id=$1", [siteId])).rows.length) {
    throw new InputError("Property not found.", 404);
  }
  const events = await sql.query<IdentityChange>(
    `SELECT CASE WHEN left_site=$1 THEN right_site ELSE left_site END AS "otherId", revision,action,
       previous_relation AS previous,relation,reason,actor,recorded_at AS at FROM acq_identity_reviews
     WHERE left_site=$1 OR right_site=$1 ORDER BY recorded_at DESC, revision DESC`, [siteId]);
  return events.rows;
}

// The caller owns the receipt and transaction. The pair lock also serializes the very first review.
export async function reviewIdentity(sql: Sql, actor: string, cmd: z.infer<typeof identityCommand>) {
  const pair = [cmd.siteId, cmd.otherId].sort();
  await sql.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["acq-identity:" + pair.join("/")]);
  const { rows } = await sql.query<{id: string; version: number}>(
    "SELECT id, version FROM acq_sites WHERE id IN ($1,$2) ORDER BY id FOR SHARE", pair);
  if (rows.length !== 2) throw new InputError("One of these properties could not be found.", 404);
  if (rows.some(r => r.version !== (r.id === cmd.siteId ? cmd.siteVersion : cmd.otherVersion))) {
    throw new InputError("Property evidence changed. Refresh before reviewing the relationship.", 409);
  }
  const current = (await sql.query<{revision:number; relation: IdentityRelation | null; previous_relation: IdentityRelation | null}>(
    "SELECT revision,relation,previous_relation FROM acq_identity_reviews WHERE left_site=$1 AND right_site=$2 ORDER BY revision DESC LIMIT 1", pair)).rows[0];
  const priorRevision = current?.revision ?? 0;
  if (cmd.expectedRevision !== priorRevision) throw new InputError("Another reviewer changed this relationship. Refresh to continue.", 409);
  if (!current && cmd.action === "reverse") throw new InputError("There is no change to reverse.", 409);
  const next = cmd.action === "set" ? cmd.relation : current.previous_relation;
  const previous = current?.relation ?? null;
  if (next === previous) throw new InputError("This relationship is already recorded.", 409);
  const revision = priorRevision + 1;
  await sql.query(`INSERT INTO acq_identity_reviews(left_site,right_site,revision,action,previous_relation,relation,reason,actor)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [...pair,revision,cmd.action,previous,next,cmd.reason,actor]);
  return { revision, relation: next };
}
