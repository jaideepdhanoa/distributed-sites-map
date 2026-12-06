import type { Sql } from "../actions/db";
import { automaticCensus } from "./locationStore";
import type { ResearchCategory } from "./propertyResearch";

type CoverageRow = {
  category: ResearchCategory;
  completed: number;
  withFindings: number;
  absent: number;
  reported: number;
  mapped: number;
  verified: number;
  disputed: number;
  open: number;
  candidateCountyParcel: number;
  withDocuments: number;
  withDirectDocument: number;
  withTextReference: number;
};

/** Count properties once per category and basis, including only complete, currently bound runs.
 * A finding can be open while a different finding in the same category has been verified. */
async function researchCoverage(sql: Sql) {
  const { rows } = await sql.query<CoverageRow>(`
    WITH fully_bound AS (
      SELECT r.id
      FROM acq_property_research_inputs q JOIN acq_property_research_runs r ON r.id=q.run_id
      GROUP BY r.id
      HAVING count(*)=cardinality(r.member_ids)
        AND bool_and(q.version=q.processed_version AND q.site_id=ANY(r.member_ids))
    ), completed AS (
      SELECT DISTINCT ON (r.place_id) r.place_id, r.report
      FROM fully_bound b JOIN acq_property_research_runs r ON r.id=b.id
      WHERE EXISTS (
        SELECT 1 FROM acq_research_eligible_referrals e WHERE e.site_id=ANY(r.member_ids)
      )
      ORDER BY r.place_id,r.checked_at DESC,r.id DESC
    ), document_coverage AS (
      SELECT c.place_id,
        bool_or(d->>'documentHref' IS NOT NULL) AS direct_document,
        bool_or(d->>'documentHref' IS NULL) AS text_reference
      FROM completed c
      CROSS JOIN LATERAL jsonb_array_elements(c.report->'sourceDocuments') d
      GROUP BY c.place_id
    ), evidence AS (
      SELECT c.place_id,g->>'key' AS category,
        bool_or(f->>'basis'='reported') AS reported, bool_or(f->>'basis'='mapped') AS mapped,
        bool_or(f->>'basis'='verified') AS verified, bool_or(f->>'basis'='disputed') AS disputed,
        bool_or(f->>'basis'='open') AS open,
        bool_or(f->>'kind'='county-parcel-candidate' AND f->>'basis'='mapped') AS county_candidate
      FROM completed c
      CROSS JOIN LATERAL jsonb_array_elements(c.report->'categories') g
      CROSS JOIN LATERAL jsonb_array_elements(g->'findings') f
      GROUP BY c.place_id,g->>'key'
    )
    SELECT d.category,
      (SELECT count(*) FROM completed)::int AS completed,
      (SELECT count(*) FROM document_coverage)::int AS "withDocuments",
      (SELECT count(*) FROM document_coverage WHERE direct_document)::int AS "withDirectDocument",
      (SELECT count(*) FROM document_coverage WHERE text_reference)::int AS "withTextReference",
      count(e.place_id)::int AS "withFindings",
      ((SELECT count(*) FROM completed)-count(e.place_id))::int AS absent,
      count(*) FILTER(WHERE e.reported)::int AS reported, count(*) FILTER(WHERE e.mapped)::int AS mapped,
      count(*) FILTER(WHERE e.verified)::int AS verified, count(*) FILTER(WHERE e.disputed)::int AS disputed,
      count(*) FILTER(WHERE e.open)::int AS open,
      count(*) FILTER(WHERE e.county_candidate)::int AS "candidateCountyParcel"
    FROM (VALUES ('parcel'),('imagery'),('access'),('power')) d(category)
    LEFT JOIN evidence e ON e.category=d.category GROUP BY d.category ORDER BY d.category`);
  const categories = rows.map(({ category, withFindings, absent, reported, mapped, verified, disputed, open }) =>
    ({ category, withFindings, absent, reported, mapped, verified, disputed, open }));
  return {
    completedProperties: rows[0].completed,
    sourceDocuments: {
      properties: rows[0].withDocuments,
      withDirectDocument: rows[0].withDirectDocument,
      withTextReference: rows[0].withTextReference,
    },
    candidateCountyParcels: rows.find(r => r.category === "parcel")!.candidateCountyParcel,
    categories,
  };
}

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
  const installed=await sql.query<{ready:boolean}>("SELECT to_regclass('acq_property_research_inputs') IS NOT NULL AS ready");
  if (!installed.rows[0].ready) return { ready: true, automatic, ...counts };
  const {rows:[research]}=await sql.query(`SELECT count(*)::int AS "enrolledReferrals",
    count(*) FILTER(WHERE q.version=q.processed_version AND q.run_id IS NOT NULL)::int AS "completedReferrals",
    count(*) FILTER(WHERE q.version>q.processed_version)::int AS "pendingReferrals",
    count(*) FILTER(WHERE q.version>q.processed_version AND q.attempts>0)::int AS "retryingReferrals",
    count(DISTINCT r.place_id) FILTER(WHERE q.version=q.processed_version)::int AS "currentCompletedPlaces",
    (SELECT count(*)::int FROM acq_property_research_runs) AS "totalRuns",max(r.checked_at) AS "lastCompletedAt"
    FROM acq_property_research_inputs q LEFT JOIN acq_property_research_runs r ON r.id=q.run_id`);
  return { ready: true, automatic, ...counts, research: { ...research, coverage: await researchCoverage(sql) } };
}
