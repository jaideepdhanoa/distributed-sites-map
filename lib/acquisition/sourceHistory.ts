import type { Sql } from "../actions/db";

export type SheetHistoricalEvidence = {
  kind: string;
  sourceUrl: string;
  revision: string;
  observedAt: string;
  match: string;
  fields: Record<string,string>;
};

// Caller must authorize access to private acquisition sources before invoking.
export async function getSiteSourceHistory(sql: Sql, siteId: string) {
  const { rows } = await sql.query<SheetHistoricalEvidence>(
    `SELECT DISTINCT e.evidence_id, e.kind,e.source_url AS "sourceUrl",e.revision,
        e.observed_at AS "observedAt",l.match,e.fields
     FROM acq_sources s JOIN acq_sheet_history_links l ON l.source_key=s.source_key AND l.source_system=s.source_system
     JOIN acq_sheet_history e USING(evidence_id)
     WHERE s.site_id=$1 AND l.match='unique-address-match'
     ORDER BY "observedAt" DESC,e.evidence_id`, [siteId]);
  const pending = await sql.query<{n:number}>(
    `SELECT COUNT(DISTINCT l.evidence_id)::int AS n FROM acq_sources s
     JOIN acq_sheet_history_links l ON l.source_key=s.source_key AND l.source_system=s.source_system
     WHERE s.site_id=$1 AND l.match='multiple-address-matches'`,[siteId]);
  return {history:rows.map(({kind,sourceUrl,revision,observedAt,match,fields}) =>
    ({kind,sourceUrl,revision,observedAt,match,fields})),candidatesNeedingReview:pending.rows[0].n};
}
