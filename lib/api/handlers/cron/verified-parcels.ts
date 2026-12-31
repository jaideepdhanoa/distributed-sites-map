import { createHash } from "node:crypto";
import { withSql, type Sql } from "@/lib/actions/db";
import { agentFromAuthorization } from "@/lib/agent/auth";
import { insertEvent, type ApplyResult } from "@/lib/changes/apply";

import { assertEventsWritable } from "@/lib/changes/guard";
import { readConflict } from "@/lib/conflicts/record";
import { privateHeaders } from "@/lib/guard";
import { bearerMatchesSecret } from "@/lib/snapshot/auth";
import { POST as postChanges } from "../changes";

// One approved private manifest, never a general import. Both this and the job expire.
const digest = "66053637e558b08e9bbb02df71b6043ecebbb12f7c48d8a42eebfe6c10ee31f0";
const key = "verified-parcel-" + digest;
type Entry = {
  id: string; parcel: string; universe: string; activity: string; source: string;
  payload: { acreage: number; land_acres_basis: string; service_area_class: string;
    service_area_distance_mi: number; service_area_polygon: string;
    facts: Record<string, string | number>; sources: Record<string, string> };
  conflict: { field: string; subject: string; period: string; sources: { value: string; document: string; page: string }[];
    value_in_use: string; status: string; at: string };
};
type Manifest = { cases: Entry[]; history: { site: string; trigger: string; before: string; after: string } };

async function read(sql: Sql, item: Entry) {
  const row = (await sql.query(`SELECT s.version, s.universe_id, s.apn, s.acreage, s.fact_sources, s.facts,
     s.service_area_class, s.service_area_distance_mi, s.service_area_polygon, s.asking_price,
     t.stage, t.version AS stage_version FROM sites s JOIN site_stages t USING(site_id)
     JOIN activities a ON a.site_id=s.site_id AND a.entity_id=$2 WHERE s.site_id=$1`, [item.id, item.activity])).rows[0];
  if (!row || row.universe_id !== item.universe || String(row.apn).replace(/[. -]/g, "") !== item.parcel) throw Error();
  return row;
}

function reserved(row: { asking_price?: unknown; stage?: unknown; stage_version?: unknown; facts?: Record<string, unknown> }) {
  return JSON.stringify([row.asking_price, row.stage, row.stage_version, row.facts?.owner_of_record, row.facts?.owner_verdict,
    row.facts?.asking_price_source, row.facts?.asking_price_scope, row.facts?.asking_price_as_of]);
}

async function annotate(sql: Sql, h: Manifest["history"]) {
  await sql.exec("BEGIN");
  try {
    const source = (await sql.query(`SELECT run_id FROM events WHERE id=$1 AND site_id=$2 AND actor='indie'
      AND entity_type='site' AND payload->>'photo_status'='Complete' FOR UPDATE`, [h.trigger, h.site])).rows[0];
    if (!source) throw Error();
    const idem = key + ":history";
    if (!(await sql.query("SELECT id FROM events WHERE idempotency_key=$1", [idem])).rows.length) {
      await insertEvent(sql, {
        entityType: "site", entityId: h.site + ":derived-power", siteId: h.site,
        payload: { trigger_event_id: h.trigger, retrospective: true,
          changes: { power_rating_reason: { before: h.before, after: h.after } } },
        actor: "system", source: "Derived power rating", runId: source.run_id, idempotencyKey: idem,
      });
    }
    const saved = await sql.query(`SELECT id FROM events WHERE idempotency_key=$1 AND actor='system'
      AND payload->>'trigger_event_id'=$2 AND site_id=$3`, [idem, h.trigger, h.site]);
    if (saved.rows.length !== 1) throw Error();
    await sql.exec("COMMIT");
  } catch (error) {
    await sql.exec("ROLLBACK");
    throw error;
  }
}

export async function POST(request: Request) {
  const answer = (status: number, step: string) => Response.json({ step }, { status, headers: privateHeaders });
  if (process.env.VERCEL_ENV !== "production" || Date.now() >= Date.parse("2026-12-31T10:00:00Z") ||
      !bearerMatchesSecret(request.headers.get("authorization") || "", process.env.CRON_SECRET?.trim() || "")) {
    return answer(403, "closed");
  }
  let step = "manifest";
  try {
    const raw = await request.text();
    if (raw.length > 12000 || createHash("sha256").update(raw).digest("hex") !== digest) return answer(403, step);
    const plan: Manifest = JSON.parse(raw);
    const auth = "Bearer " + (process.env.AGENT_WRITE_TOKEN_CHATGPT?.trim() || "");
    const agent = agentFromAuthorization(auth);
    if (typeof agent !== "object" || agent.id !== "chatgpt") return answer(503, "agent");
    assertEventsWritable();
    step = "identity";
    const before = await withSql(async sql => {
      const rows = [];
      for (const item of plan.cases) rows.push(await read(sql, item));
      const receipt = await sql.query("SELECT response FROM change_receipts WHERE idempotency_key=$1 AND actor='chatgpt'", [key]);
      return { rows, receipt: receipt.rows[0]?.response as ApplyResult | undefined };
    });
    let result = before.receipt;
    if (!result) {
      step = "preconditions";
      const changes = plan.cases.flatMap((item, index) => {
        const row = before.rows[index];
        const p = item.payload;
        if (row.acreage && Number(row.acreage) !== p.acreage) throw Error();
        if (row.service_area_distance_mi && Number(row.service_area_distance_mi) !== p.service_area_distance_mi) throw Error();
        if (row.service_area_polygon && row.service_area_polygon !== p.service_area_polygon) throw Error();
        if (row.service_area_class && !["unknown", p.service_area_class].includes(row.service_area_class)) throw Error();
        for (const [field, value] of Object.entries(p.facts)) {
          if (row.facts?.[field] && String(row.facts[field]) !== String(value)) throw Error();
        }
        return [
          { site_id: item.id, entity_type: "data_conflict", source: item.activity + " / " + item.source, expected_version: 0, payload: item.conflict },
          { site_id: item.id, entity_type: "site", source: item.source, expected_version: Number(row.version), payload: p },
        ];
      });
      step = "changes";
      const response = await postChanges(new Request("https://distributedsites.com/api/changes", {
        method: "POST", headers: { authorization: auth, "idempotency-key": key, "content-type": "application/json" },
        body: JSON.stringify({ changes }),
      }));
      if (!response.ok) return answer(response.status, step);
      result = await response.json() as ApplyResult;
    }
    if (!result?.ok || result.results.length !== 4) throw Error();
    const saved = result.results;
    await withSql(async sql => {
      for (const [i, item] of plan.cases.entries()) {
        step = "readback";
        const row = await read(sql, item);
        const p = item.payload;
        if (reserved(row) !== reserved(before.rows[i]) || Number(row.version) !== saved[2*i+1].version ||
            Number(row.acreage) !== p.acreage || row.facts?.land_acres_basis !== p.land_acres_basis ||
            row.service_area_class !== p.service_area_class || row.service_area_polygon !== p.service_area_polygon ||
            Number(row.service_area_distance_mi) !== p.service_area_distance_mi) throw Error();
        for (const [k, v] of Object.entries(p.facts)) if (row.facts?.[k] !== String(v)) throw Error();
        for (const [k, v] of Object.entries(p.sources)) if (row.fact_sources?.[k] !== v) throw Error();
        step = "conflicts";
        const record = await readConflict(sql, saved[2*i].entity_id);
        const c = item.conflict;
        if (record?.siteId !== item.id || record.status !== "open" || record.field !== c.field || record.period !== c.period ||
            record.subject !== c.subject || record.valueInUse !== c.value_in_use ||
            JSON.stringify(record.sources) !== JSON.stringify(c.sources)) throw Error();
      }
      step = "audit";
      await annotate(sql, plan.history);
    });
    return answer(200, "verified");
  } catch {
    return answer(409, step);
  }
}
