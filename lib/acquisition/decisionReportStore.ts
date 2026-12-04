import { z } from "zod";
import type { Sql } from "@/lib/actions/db";
import type { AcquisitionDecision } from "./serverTypes";

export const reportQuery = z.object({
  start: z.iso.date(), end: z.iso.date(), afterSite: z.uuid().nullable(), afterVersion: z.coerce.number().int().positive().nullable(),
}).refine(q => q.start <= q.end && Boolean(q.afterSite) === Boolean(q.afterVersion), "Choose a valid period and cursor.");

export type ReportEvent = AcquisitionDecision & { siteId: string };

export async function readDecisionPeriod(sql: Sql, query: z.infer<typeof reportQuery>) {
  const { rows } = await sql.query<ReportEvent>(`SELECT site_id AS "siteId",version,decision,reason,owner,next_step AS "nextStep",
    to_char(due_date,'YYYY-MM-DD') AS "dueDate", actor, to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
    FROM acq_decisions
    WHERE decided_at >= ($1::date::timestamp AT TIME ZONE 'UTC') AND decided_at < (($2::date+1)::timestamp AT TIME ZONE 'UTC')
      AND ($3::uuid IS NULL OR (site_id,version) > ($3::uuid,$4::int))
    ORDER BY site_id,version LIMIT 101`, [query.start,query.end,query.afterSite,query.afterVersion]);
  const events = rows.slice(0,100);
  const last = events.at(-1);
  const next = rows.length > 100 && last ? { siteId:last.siteId, version:last.version } : null;
  return { events, next };
}
