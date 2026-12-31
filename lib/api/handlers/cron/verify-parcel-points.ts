import { withSql, type Sql } from "@/lib/actions/db";
import { agentFromAuthorization } from "@/lib/agent/auth";
import type { ApplyResult } from "@/lib/changes/apply";
import { assertEventsWritable } from "@/lib/changes/guard";
import { approved, expires, guard, key, plan, verify, type Correction, type Current } from "@/lib/changes/parcelPoints";
import { privateHeaders } from "@/lib/guard";
import { authorizeSnapshotRevalidate } from "@/lib/snapshot/auth";
import { POST as postChanges } from "../changes";

async function read(sql: Sql, c: Correction) {
  const row = (await sql.query<Current>(
    `SELECT s.site_id, s.universe_id, s.address, s.apn, s.market, t.stage, s.version, s.lat, s.lng,
            s.photo_status, s.coord_status, s.fact_sources,
            jsonb_build_array(s.asking_price, s.acreage, s.service_area_class, s.service_area_distance_mi,
              s.service_area_polygon, s.category, s.address, s.apn, s.universe_id, s.photo_status,
              t.stage, t.version, s.facts->>'owner_of_record', s.facts->>'owner_verdict') AS reserved,
            (SELECT COUNT(*)::int FROM data_conflicts d WHERE d.site_id=s.site_id
              AND d.field_key IN ('lat','lng','address','apn') AND d.status <> 'resolved') AS open_fields
       FROM sites s JOIN site_stages t USING (site_id) WHERE s.site_id=$1`, [c.id])).rows[0];
  guard(row, c);
  return row;
}

export async function POST(request: Request) {
  const answer = (status: number, step: string) => Response.json({ step }, { status, headers: privateHeaders });
  if (process.env.VERCEL_ENV !== "production" || Date.now() >= expires || !authorizeSnapshotRevalidate(request))
    return answer(403, "closed");
  let cases: Correction[];
  try {
    cases = approved(await request.text());
  } catch {
    return answer(403, "manifest");
  }
  let step = "agent";
  try {
    const auth = "Bearer " + (process.env.AGENT_WRITE_TOKEN_CHATGPT?.trim() || "");
    const actor = agentFromAuthorization(auth);
    if (typeof actor !== "object" || actor.id !== "chatgpt") return answer(503, step);
    assertEventsWritable();
    step = "identity";
    const before = await withSql(async sql => {
      const rows = [];
      for (const item of cases) rows.push(await read(sql, item));
      const receipt = await sql.query("SELECT response FROM change_receipts WHERE idempotency_key=$1 AND actor='chatgpt'", [key]);
      return { rows, receipt: receipt.rows[0]?.response as ApplyResult | undefined };
    });
    let result = before.receipt;
    if (!result) {
      step = "preconditions";
      const changes = cases.map((c, i) => plan(before.rows[i], c));
      step = "changes";
      const response = await postChanges(new Request("https://distributedsites.com/api/changes", {
        method: "POST", headers: { authorization: auth, "idempotency-key": key, "content-type": "application/json" },
        body: JSON.stringify({ changes }),
      }));
      if (!response.ok) return answer(response.status, step);
      result = await response.json() as ApplyResult;
    }
    step = "receipt";
    if (!result.ok || result.idempotency_key !== key || result.results.length !== cases.length) throw Error();
    const saved = result.results;
    await withSql(async sql => {
      for (const [i, c] of cases.entries()) {
        step = "readback";
        const row = await read(sql, c);
        const event = saved[i];
        if (event.site_id !== c.id || event.entity_type !== "site" || !event.event_id ||
            (!before.receipt && event.version !== Number(before.rows[i].version) + 1)) throw Error();
        verify(before.rows[i], row, c, event.version);
        step = "conflicts";
        const conflicts = (await sql.query(
          `SELECT field_key, source_a_value, source_b_value, value_in_use
             FROM data_conflicts WHERE site_id=$1 AND status='open' AND field_key IN ('lat','lng')
              AND source_b_document=$2 AND created_by='chatgpt'`, [c.id, c.source])).rows;
        for (const k of ["lat", "lng"] as const) {
          const field = conflicts.find(r => r.field_key === k);
          if (!field || !(Math.abs(Number(field.source_a_value) - c.old[k]) < 1e-7) ||
              Number(field.source_b_value) !== c.point[k] || Number(field.value_in_use) !== c.point[k]) throw Error();
        }
      }
    });
    return answer(200, "verified");
  } catch {
    return answer(409, step);
  }
}
