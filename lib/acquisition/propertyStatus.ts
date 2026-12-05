import type { Sql } from "../actions/db";
import { automaticCensus } from "./locationStore";

/** Aggregate operator readback. Lookup counts are address revisions, not a census of current pins. */
export async function acquisitionPropertyStatus(sql: Sql, automatic = automaticCensus()) {
  const schema = await sql.query<{ ready: boolean }>(`
    SELECT to_regclass('acq_property_places') IS NOT NULL
       AND to_regclass('acq_property_links') IS NOT NULL
       AND to_regclass('acq_location_jobs') IS NOT NULL
       AND to_regclass('acq_location_lookups') IS NOT NULL AS ready`);
  if (!schema.rows[0].ready) return { ready: false, automatic };
  const { rows: [counts] } = await sql.query(`
    WITH jobs AS (
      SELECT count(*)::int AS backlog,
             count(*) FILTER (WHERE due_at <= now() AND ($1::boolean OR approved_address_hash IS NOT NULL))::int AS due,
             count(*) FILTER (WHERE attempts > 0 AND lease_id IS NULL)::int AS retrying
        FROM acq_location_jobs
    ), lookups AS (
      SELECT count(*) FILTER (WHERE state='matched')::int AS "matchedAddressRevisions",
             count(*) FILTER (WHERE state='ambiguous')::int AS "unmatchedAddressRevisions",
             max(checked_at) AS "lastLookupAt"
        FROM acq_location_lookups
    ), last_link AS (
      SELECT DISTINCT ON (acquisition_site_id) action FROM acq_property_links
       ORDER BY acquisition_site_id, revision DESC
    )
    SELECT jobs.*, lookups.*,
           (SELECT count(*)::int FROM acq_property_places) AS places,
           (SELECT count(*)::int FROM last_link WHERE action='link') AS "latestRecordedLinks"
      FROM jobs CROSS JOIN lookups`, [automatic]);
  return { ready: true, automatic, ...counts };
}
