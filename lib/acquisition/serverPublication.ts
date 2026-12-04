import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { scopedObservations } from "./continuousIntake";
import { validateInput, type SourceInput } from "./serverInput";
import { withAcquisitionReceipt } from "./serverStore";
import { reportedStatus, storeApprovedSummary } from "./serverSummary";
import { cleanSummaryText, summaryProjection } from "./summaryValidation";
import type { PublicationState, PublishedSummary } from "./publication";

const key = z.string().trim().min(1).max(500).refine(s=>!s.includes("\0"));
export const publicationRef = z.strictObject({siteId:z.uuid(),sourceSystem:z.enum(["asana","sheets","gmail"]),sourceKey:key});
type Ref = z.infer<typeof publicationRef>;
const versioned = publicationRef.extend({revision:key,expectedSummaryVersion:z.number().int().min(0).max(2147483646)});
const command = z.discriminatedUnion("action",[
  versioned.extend({action:z.literal("publish"),summary:summaryProjection}),
  versioned.extend({action:z.literal("withdraw"),summary:z.null()}),
]);

type SourceRow = {summary_version:number;current_revision:string;payload:SourceInput;actor:string;published:PublishedSummary|null};

async function load(sql:Sql, ref:Ref) {
  const row = (await sql.query<SourceRow>(`SELECT p.summary_version,s.current_revision,o.payload,o.actor,a.payload AS published
    FROM acq_sources s JOIN acq_sites p ON p.id=s.site_id
    JOIN acq_observations o ON o.source_system=s.source_system AND o.source_key=s.source_key AND o.revision=s.current_revision
    LEFT JOIN acq_source_summaries a ON a.source_system=s.source_system AND a.source_key=s.source_key
    WHERE p.id=$1 AND s.source_system=$2 AND s.source_key=$3`,[ref.siteId,ref.sourceSystem,ref.sourceKey])).rows[0];
  if (!row) throw new InputError("The chosen source is unavailable.",404);
  let canPublish = row.payload.recordKind === "lead";
  if (canPublish && ref.sourceSystem === "gmail") {
    canPublish = row.actor === "intake-gmail" && row.payload.facts["Intake channel"] === "Forwarded acquisition submission";
    if (canPublish) {
      try {
        scopedObservations("gmail",{records:[{...row.payload,sourceSystem:ref.sourceSystem,sourceKey:ref.sourceKey,revision:row.current_revision}]});
      } catch { canPublish = false; }
    }
  }
  const old = row.published;
  if (!canPublish && !old) throw new InputError("The chosen source is unavailable.",404);
  const safeMarket = cleanSummaryText(120).safeParse(row.payload.market);
  const state:PublicationState = {
    ...ref,revision:row.current_revision,summaryVersion:row.summary_version,canPublish,
    summary:old ? {name:old.name,market:old.market,address:old.address ?? null,uses:old.uses,sourceStatus:old.sourceStatus}:null,
    suggested:{name:"Property " + ref.siteId.slice(0,8).toUpperCase(),market:ref.sourceSystem !== "gmail" && safeMarket.success ? safeMarket.data : "Pending review",
      address:null,uses:[],sourceStatus:null},
  };
  return {state,record:row.payload};
}

export async function currentPublication(sql:Sql, raw:unknown) {
  return (await load(sql,validateInput(publicationRef,raw))).state;
}

export async function reviewPublication(sql:Sql, actor:string, idempotencyKey:string|null, raw:unknown) {
  const input = validateInput(command,raw);
  const ref:Ref = {siteId:input.siteId,sourceSystem:input.sourceSystem,sourceKey:input.sourceKey};
  // Receipt actor + timestamp, previous and resulting projection form the private
  // publication audit. Repeating a save does not add another decision or event.
  return withAcquisitionReceipt(sql,actor,"human-summary-publication",idempotencyKey,input,async tx=>{
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('acquisition-source-bindings'))");
    await tx.query("SELECT id FROM acq_sites WHERE id=$1 FOR UPDATE",[ref.siteId]);
    const {state,record} = await load(tx,ref);
    if (state.revision !== input.revision || state.summaryVersion !== input.expectedSummaryVersion)
      throw new InputError("The source or its team summary changed. Reload before publishing.",409);
    let summary:PublishedSummary|null = null;
    if (input.action === "publish") {
      if (!state.canPublish) throw new InputError("This source can only have its previous publication withdrawn.",403);
      const s = input.summary;
      if (s.market !== "Pending review" && s.market !== record.market)
        throw new InputError("Use the filed market or Pending review.");
      if (s.sourceStatus !== null && s.sourceStatus !== reportedStatus([record])?.toLowerCase())
        throw new InputError("Choose the reported source status or leave it blank.");
      if (ref.sourceSystem === "gmail" && ((s.address && s.address !== record.address) ||
          (s.name !== state.suggested.name && (!s.address || s.name !== s.address))))
        throw new InputError("For a forwarded lead, use the generic label or its verified address.");
      summary = {name:s.name,address:s.address ?? null,market:s.market,uses:[...new Set(s.uses)],sourceStatus:s.sourceStatus};
    }
    await storeApprovedSummary(tx,ref.siteId,ref.sourceSystem,ref.sourceKey,summary ? {...summary,recordKind:"lead"}:null);
    const result = await tx.query<{summary_version:number}>("SELECT summary_version FROM acq_sites WHERE id=$1",[ref.siteId]);
    return {...state,summaryVersion:result.rows[0].summary_version,summary,previousSummary:state.summary,action:input.action};
  });
}
