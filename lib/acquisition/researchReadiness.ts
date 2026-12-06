import type { Sql } from "../actions/db";

/** The migration commits atomically; probe its objects before planning a 054-only query. */
export async function propertyResearchInstalled(sql:Sql) {
  const {rows:[row]}=await sql.query<{installed:boolean}>(`SELECT
    to_regclass('acq_property_research_inputs') IS NOT NULL AND
    to_regclass('acq_property_research_runs') IS NOT NULL AS installed`);
  return row.installed;
}
