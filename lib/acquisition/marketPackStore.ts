import { z } from "zod";
import type { Sql } from "../actions/db";
import { knownMarket, marketKey } from "./capacity";
import { readCapacityAtCutoff } from "./capacityStore";
import { marketCapacitySlice, type MarketPack, type PackSource, type PackDecision, type PackFlow } from "./marketPack";

export const marketPackQuery = z.object({
  market: z.string().trim().min(1).max(120).refine(s=>knownMarket(s) && !s.includes("\0")),
  start: z.iso.date(), end: z.iso.date(),
}).refine(q=>q.start<=q.end && q.end<=new Date().toISOString().slice(0,10));

const databaseMarket = (expr: string) => "lower(regexp_replace(trim(" + expr + "), '[[:space:]]+', ' ', 'g'))";
const windowStart = "($1::date::timestamp AT TIME ZONE 'UTC')";
const windowEnd = "(($2::date+1)::timestamp AT TIME ZONE 'UTC')";

// The current pointer can move backwards to an older source revision. Its append-only
// binding stream, rather than MAX(revision) or a source's claimed date, records what
// was actually visible before the evidence cutoff.
const states = `WITH period AS (SELECT $1::date AS starts, $2::date AS ends), latest AS (
  SELECT DISTINCT ON(source_system,source_key) source_system,source_key,revision
    FROM acq_capacity_source_bindings WHERE recorded_at < ${windowEnd}
    ORDER BY source_system,source_key,recorded_at DESC,sequence DESC
), visible AS (
  SELECT s.site_id,o.source_system,o.source_key,o.payload,true AS certified FROM latest b
    JOIN acq_sources s USING(source_system,source_key) JOIN acq_observations o USING(source_system,source_key,revision)
    WHERE o.received_at < ${windowEnd}
  UNION ALL
  (SELECT DISTINCT ON (p.source_system,p.source_key) s.site_id,p.source_system,p.source_key,p.payload,false AS certified
    FROM acq_observations p JOIN acq_sources s USING(source_system,source_key)
    WHERE p.received_at < ${windowEnd} AND NOT EXISTS (SELECT 1 FROM latest b WHERE b.source_system=p.source_system AND b.source_key=p.source_key)
    ORDER BY p.source_system,p.source_key,p.site_version DESC)
), rows AS (
  SELECT *,${databaseMarket("payload->>'market'")} AS market, payload->>'recordKind' AS kind FROM visible
), site_scope AS (
  SELECT site_id, (array_agg(payload->>'siteName' ORDER BY (kind='lead' AND certified) DESC,(source_system='manual'),source_key))[1] AS name,
    bool_and(certified AND (
      (kind='lead' AND coalesce(market=$3,false)) OR
      (kind='unresolved' AND (market=$3 OR coalesce(market,'') IN ('','unknown','unassigned','pending review','tbd')))
    )) AS eligible FROM rows GROUP BY site_id
    HAVING bool_or(market=$3 AND kind='lead')
)`;

export async function readMarketPack(sql:Sql,q:z.infer<typeof marketPackQuery>):Promise<MarketPack> {
  const args=[q.start,q.end,marketKey(q.market)];
  await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const {rows:statuses}=await sql.query<PackSource>(states+`
      SELECT source_system AS system,
        (SELECT trim(v) FROM jsonb_each_text(COALESCE(payload->'facts','{}')) AS f(k,v)
          WHERE lower(trim(k))='status' AND trim(v)<>'' ORDER BY k LIMIT 1) AS status,count(*)::int AS count
      FROM rows WHERE market=$3 AND kind='lead' AND certified GROUP BY 1,2 ORDER BY 1,2`,args);
    const {rows:coverage}=await sql.query<{unresolved:number;uncertified:number;conflictingMarket:number}>(states+`
      SELECT (SELECT count(*)::int FROM rows WHERE market=$3 AND kind='unresolved' AND certified) AS unresolved,
        (SELECT count(*)::int FROM rows WHERE market=$3 AND kind<>'example' AND NOT certified) AS uncertified,
        (SELECT count(*)::int FROM site_scope WHERE NOT eligible) AS "conflictingMarket"`,args);
    const {rows:decisions}=await sql.query<PackDecision>(states+`
      SELECT site_id AS "siteId",s.name,d.version,to_char(decided_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
        decision,owner,next_step AS next FROM acq_decisions d JOIN site_scope s USING(site_id)
        WHERE eligible AND decided_at>=${windowStart} AND decided_at<${windowEnd} ORDER BY decided_at,site_id,version`,args);
    const {rows:flows}=await sql.query<PackFlow>(`WITH bindings AS (
      SELECT b.*,lag(sequence) OVER (PARTITION BY source_system,source_key ORDER BY recorded_at,sequence) AS previous
      FROM acq_capacity_source_bindings b WHERE recorded_at<${windowEnd}
    ) SELECT b.source_system AS system,count(*) FILTER(WHERE previous IS NULL)::int AS "firstBindings",
        count(*) FILTER(WHERE previous IS NOT NULL)::int AS revisions
      FROM bindings b JOIN acq_observations o USING(source_system,source_key,revision)
      WHERE b.recorded_at>=${windowStart} AND o.received_at<${windowEnd}
        AND o.payload->>'recordKind'='lead' AND ${databaseMarket("o.payload->>'market'")}=$3
      GROUP BY b.source_system ORDER BY b.source_system`,args);
    const capacity=await readCapacityAtCutoff(sql,{asOf:q.end,start:"",end:""});
    const result={...q,provisional:q.end===new Date().toISOString().slice(0,10),...coverage[0],
      statuses,flows,decisions,...marketCapacitySlice(capacity,q.market)};
    await sql.exec("COMMIT");
    return result;
  } catch(error) {await sql.exec("ROLLBACK");throw error;}
}
