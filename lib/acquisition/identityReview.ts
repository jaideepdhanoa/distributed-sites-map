import { z } from "zod";
import { InputError } from "../actions/text";
import type { Sql } from "../actions/db";
import { researchReferralIdentities } from "./propertyLink";

const id = z.uuid().transform(value => value.toLowerCase());
const versions = z.number().int().min(0).max(2147483646);
const relation = z.enum(["possible", "same_place", "distinct"]);
const common = {
  siteId: id, otherId: id, expectedRevision: versions,
  siteVersion: versions.min(1), otherVersion: versions.min(1),
  fingerprints:z.strictObject({site:z.string().regex(/^[a-f0-9]{64}$/),other:z.string().regex(/^[a-f0-9]{64}$/)}).optional(),
  reason: z.string().trim().min(1).max(2000).refine(value => !value.includes("\0")),
};
export const identitySite = id;
export const identityCommand = z.discriminatedUnion("action", [
  z.strictObject({ ...common, action: z.literal("set"), relation }),
  z.strictObject({ ...common, action: z.literal("reverse") }),
]).refine(command => command.siteId !== command.otherId, "Choose two different records.");

export type IdentityRelation = z.infer<typeof relation>;
export type IdentityChange = {
  needsReconfirmation?:boolean; otherId: string; revision: number; action: "set" | "reverse"; previous: IdentityRelation | null;
  relation: IdentityRelation | null; reason: string; actor: string; at: string;
};

async function supportsFingerprints(sql:Sql) {
  const {rows}=await sql.query<{ready:boolean}>(`SELECT count(*)=2 AS ready FROM pg_attribute
    WHERE attrelid='acq_identity_reviews'::regclass AND NOT attisdropped
    AND attname IN ('left_identity_digest','right_identity_digest')`);
  return rows[0].ready;
}

export async function identityHistory(sql: Sql, siteId: string): Promise<IdentityChange[]> {
  if (!(await sql.query("SELECT id FROM acq_sites WHERE id=$1", [siteId])).rows.length) {
    throw new InputError("Property not found.", 404);
  }
  const events = await sql.query<IdentityChange & {leftId:string;rightId:string;leftDigest:string|null;rightDigest:string|null}>(
    `SELECT CASE WHEN left_site=$1 THEN right_site ELSE left_site END AS "otherId", revision,action,
       left_site AS "leftId",right_site AS "rightId",to_jsonb(r)->>'left_identity_digest' AS "leftDigest",
       to_jsonb(r)->>'right_identity_digest' AS "rightDigest",
       previous_relation AS previous,relation,reason,actor,recorded_at AS at FROM acq_identity_reviews r
     WHERE left_site=$1 OR right_site=$1 ORDER BY recorded_at DESC, revision DESC`, [siteId]);
  const grouped=events.rows.filter(row=>row.relation==="same_place");
  const fingerprintsReady=grouped.length>0 && await supportsFingerprints(sql);
  const ids=fingerprintsReady ? [...new Set(grouped.flatMap(row=>[row.leftId,row.rightId]))] : [];
  const fingerprints=new Map((await researchReferralIdentities(sql,ids)).filter(row=>row.eligible).map(row=>[row.id,row.digest]));
  return events.rows.map(({leftId,rightId,leftDigest,rightDigest,...change})=>({
    ...change,needsReconfirmation:fingerprintsReady && change.relation==="same_place" &&
      (fingerprints.get(leftId)!==leftDigest || fingerprints.get(rightId)!==rightDigest),
  }));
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
  type State = {revision:number; relation:IdentityRelation|null; previous_relation:IdentityRelation|null; leftDigest:string|null;rightDigest:string|null};
  const [current,prior]=(await sql.query<State>(`SELECT revision,relation,previous_relation,
    to_jsonb(r)->>'left_identity_digest' AS "leftDigest",to_jsonb(r)->>'right_identity_digest' AS "rightDigest"
    FROM acq_identity_reviews r WHERE left_site=$1 AND right_site=$2 ORDER BY revision DESC LIMIT 2`,pair)).rows;
  const priorRevision = current?.revision ?? 0;
  if (cmd.expectedRevision !== priorRevision) throw new InputError("Another reviewer changed this relationship. Refresh to continue.", 409);
  if (!current && cmd.action === "reverse") throw new InputError("There is no change to reverse.", 409);
  const next = cmd.action === "set" ? cmd.relation : current.previous_relation;
  const previous = current?.relation ?? null;
  let leftDigest:string|null=null,rightDigest:string|null=null;
  const fingerprintsReady=await supportsFingerprints(sql);
  if (fingerprintsReady && next==="same_place") {
    if (cmd.action==="set") {
      const sources=await researchReferralIdentities(sql,pair);
      const fingerprints=new Map(sources.filter(row=>row.eligible).map(row=>[row.id,row.digest]));
      leftDigest=fingerprints.get(pair[0]) ?? null;
      rightDigest=fingerprints.get(pair[1]) ?? null;
      if (cmd.fingerprints && (cmd.fingerprints.site!==fingerprints.get(cmd.siteId) || cmd.fingerprints.other!==fingerprints.get(cmd.otherId)))
        throw new InputError("The offered premises changed. Compare the current sources before confirming.",409);
      if (!leftDigest || !rightDigest) throw new InputError("Both records must identify property referrals before sharing physical research.",409);
    } else {
      // Undo restores exactly the evidence the old approval covered. A source
      // correction in the interim still requires explicit reconfirmation.
      leftDigest=prior?.leftDigest ?? null;
      rightDigest=prior?.rightDigest ?? null;
    }
  }
  if (next === previous && leftDigest===(current?.leftDigest ?? null) && rightDigest===(current?.rightDigest ?? null)) {
    throw new InputError("This relationship is already recorded.", 409);
  }
  const revision = priorRevision + 1;
  await sql.query(`INSERT INTO acq_identity_reviews(left_site,right_site,revision,action,previous_relation,relation,reason,actor
    ${fingerprintsReady ? ",left_identity_digest,right_identity_digest" : ""}) VALUES($1,$2,$3,$4,$5,$6,$7,$8${fingerprintsReady ? ",$9,$10" : ""})`,
    [...pair,revision,cmd.action,previous,next,cmd.reason,actor,...(fingerprintsReady ? [leftDigest,rightDigest] : [])]);
  return { revision, relation: next };
}
