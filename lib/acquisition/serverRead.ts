import type { Sql } from "../actions/db";
import { InputError, stamp } from "../actions/text";
import type { AcquisitionDecision, AcquisitionSite, AcquisitionSource } from "./serverTypes";
import { depotSourceStageSql } from "./depotOfferPriority";
import { surveySchemaReady } from "./surveyRevisions";
import { reportedStatus, sourceLifecycle } from "./serverSummary";
import { parseReferralScope, referralProgram } from "./referralProgram";

import { projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";

export type SiteWindow = { after: string | null; limit: number; siteId?:string | null; actionable?:boolean };
const sourceProjection = `o.payload || jsonb_build_object(
  'sourceSystem',s.source_system,'sourceKey',s.source_key,'revision',o.revision,'actor',o.actor,'siteVersion',o.site_version,
  'address',o.payload->'address','sourceUrl',COALESCE(o.payload->>'sourceUrl',''),
  'sourceUpdatedAt',o.payload->'sourceUpdatedAt','isCurrent',s.current_revision=o.revision)`;
const decisionProjection = `jsonb_build_object(
  'decision',d.decision,'reason',d.reason,'owner',d.owner,'nextStep',d.next_step,
  'dueDate',d.due_date,'actor',d.actor,'at',d.decided_at,'version',d.version)`;

type SiteRow = {
  id: string; version: number; created_at: Date; updated_at: Date;
  sources: AcquisitionSource[]; history: AcquisitionDecision[];
  survey_source?:AcquisitionSource | null; survey_key?:string; survey_member?:string; survey_count?:number; survey_needs_review?:boolean;
  source_count: number; current_source_count: number; decision_count: number;
};

function offerIdentity(row: SiteRow) {
  const sources = row.survey_source ? [row.survey_source, ...row.sources.map(source =>
    source.sourceSystem==="gmail" && source.sourceKey===row.survey_key && source.isCurrent ? {...source,isCurrent:false} : source)] : row.sources;
  const current = sources.filter(source => source.isCurrent);
  // A dated correction may identify an earlier listing even when its observation
  // predates the original forward. Retain the original as a separate source.
  const primary = current.find(source => source.sourceSystem !== "manual")
    ?? current.find(source => source.recordKind === "lead") ?? current[0];
  const latest = row.history[0];
  const sourceStatus = reportedStatus(current);
  return {sources,current,primary,latest,sourceStatus};
}

function toSite(row: SiteRow, scope: ReturnType<typeof parseReferralScope>): AcquisitionSite {
  const {sources,current,primary,latest,sourceStatus}=offerIdentity(row);
  return {
    ...(row.survey_member ? {surveyPrimary:{latestSiteId:row.survey_member,originalSourceKey:row.survey_key!,reviewedSources:(row.survey_count ?? 0)+1,needsReview:row.survey_needs_review===true}} : {}),
    id: row.id, version: row.version, createdAt: stamp(row.created_at), updatedAt: stamp(row.updated_at),
    name: primary.siteName, market: primary.market,
    address: primary.address ?? current.find(source => source.address)?.address ?? null,
    uses: [...new Set(current.flatMap(source => source.uses))], recordKind: primary.recordKind,
    sourceStatus, sourceLifecycle: sourceLifecycle(sourceStatus),
    decision: latest?.decision ?? null, reason: latest?.reason ?? null, owner: latest?.owner ?? null,
    nextStep: latest?.nextStep ?? null, dueDate: latest?.dueDate ?? null,
    sources: sources.map(source => ({ ...source, reviewProgram: referralProgram(source, scope) })), history: row.history,
    sourceCount: row.source_count, currentSourceCount: row.current_source_count, decisionCount: row.decision_count,
  };
}

async function siteRows(sql: Sql, window?: SiteWindow, mode:"full"|"headers"|"connections"="full", project?:ProjectReview|null) {
  const headersOnly=mode!=="full";
  const connectionFields=mode==="connections"
    ? "'address',o.payload->>'address','sourceUpdatedAt',o.payload->>'sourceUpdatedAt'," : "";
  const projection=headersOnly ? `jsonb_build_object('sourceSystem',s.source_system,'sourceKey',s.source_key,
    'siteName',o.payload->>'siteName','market',o.payload->>'market','recordKind',o.payload->>'recordKind',
    ${connectionFields}
    'facts',jsonb_build_object('Status',COALESCE(${depotSourceStageSql("o.payload")},'')),'isCurrent',s.current_revision=o.revision)` : sourceProjection;
  const decisionFields=mode==="connections" ? "jsonb_build_object('decision',d.decision)"
    : headersOnly ? `jsonb_build_object('decision',d.decision,'owner',d.owner,'nextStep',d.next_step,'dueDate',d.due_date)` : decisionProjection;
  const projectJoin=project ? "CROSS JOIN (SELECT $6::text AS prefix,$7::text AS scope_key) grant_scope" : "";
  const scopedFilter=project ? " AND "+projectSitePredicate : "";
  // The application and empty additive migration may deploy independently.
  const grouped=!project && (window?.actionable || headersOnly) && await surveySchemaReady(sql);
  const memberFilter=grouped && !window?.siteId
    ? "AND NOT EXISTS (SELECT 1 FROM acq_survey_safe_links g WHERE g.incoming_id=acq_sites.id)" : "";
  const surveyColumns=grouped
    ? 'g.survey_source,g.primary_key AS survey_key,g.incoming_id AS survey_member,g.total AS survey_count,g.needs_review AS survey_needs_review,' : "";
  const surveyJoin=grouped ? `LEFT JOIN LATERAL (
    SELECT g.primary_key,g.incoming_id,count(*) OVER()::int AS total,
      NOT EXISTS(SELECT 1 FROM acq_survey_safe_links safe WHERE safe.id=g.id) AS needs_review,
      CASE WHEN original.current_revision=g.primary_revision THEN
        ${projection} || jsonb_build_object('surveySourceSiteId',g.incoming_id,'isCurrent',true) END AS survey_source
    FROM acq_survey_links g JOIN acq_sources original ON original.source_system='gmail'
      AND original.site_id=p.id AND original.source_key=g.primary_key
    JOIN acq_sources s ON s.source_system='gmail' AND s.source_key=g.incoming_key
    JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,g.incoming_revision)
    WHERE g.primary_id=p.id ORDER BY g.id DESC LIMIT 1
  ) g ON true` : "";
  const { rows } = await sql.query<SiteRow>(`
    WITH page AS (
      SELECT * FROM acq_sites WHERE ($1::uuid IS NULL OR id>$1) AND ($5::uuid IS NULL OR id=$5) ${memberFilter} ORDER BY id LIMIT $2
    )
    SELECT p.id,p.version,p.created_at,p.updated_at,e.sources,${surveyColumns}
      COALESCE(d.history,'[]'::jsonb) AS history,
      (SELECT count(*)::int FROM acq_sources s JOIN acq_observations o USING(source_system,source_key) WHERE s.site_id=p.id) AS source_count,
      (SELECT count(*)::int FROM acq_sources s WHERE s.site_id=p.id) AS current_source_count,
      (SELECT count(*)::int FROM acq_decisions d WHERE d.site_id=p.id) AS decision_count
    FROM page p
    ${projectJoin}
    ${surveyJoin}
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(data ORDER BY current DESC,nonmanual DESC,identified_manual DESC,source_at DESC,site_version DESC) AS sources FROM (
        SELECT ${projection} AS data,s.current_revision=o.revision AS current,s.source_system<>'manual' AS nonmanual,
          (s.source_system='manual' AND o.payload->>'recordKind'='lead') AS identified_manual,
          s.current_source_at AS source_at,o.site_version
        FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
        WHERE s.site_id=p.id AND ($3::int IS NULL OR s.current_revision=o.revision)
        ORDER BY current DESC,nonmanual DESC,identified_manual DESC,source_at DESC,o.site_version DESC LIMIT $3
      ) chosen
    ) e
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(data ORDER BY version DESC) AS history FROM (
        SELECT ${decisionFields} AS data,d.version FROM acq_decisions d
        WHERE d.site_id=p.id ORDER BY d.version DESC LIMIT $4
      ) chosen
    ) d
    WHERE e.sources IS NOT NULL ${scopedFilter} ORDER BY p.id`, [
    window?.after ?? null, window?.limit ?? null, window || headersOnly ? 4 : null, window || headersOnly ? 1 : null, window?.siteId ?? null,
    ...(project ? [projectUrlPrefix(project),projectKey(project)] : []),
  ]);
  return rows;
}

/** Read the same primary source, reviewed survey and decision as the map, without retrieving the private source texts. */
export async function acquisitionOfferHeaders(sql:Sql,project?:ProjectReview|null) {
  return (await siteRows(sql,undefined,"headers",project)).map(row=>{
    const {primary,latest,sourceStatus}=offerIdentity(row);
    return {id:row.id,latestSurveyId:row.survey_needs_review ? null : row.survey_member,
      name:primary.siteName,market:primary.market,recordKind:primary.recordKind,sourceStatus,sourceLifecycle:sourceLifecycle(sourceStatus),
      decision:latest?.decision ?? null,owner:latest?.owner ?? null,nextStep:latest?.nextStep ?? null,dueDate:latest?.dueDate ?? null};
  });
}

/** Private comparison only. Follow the same current sources and survey grouping as the worklist. */
export async function acquisitionConnectionHeaders(sql:Sql) {
  return (await siteRows(sql,undefined,"connections")).map(row=>{
    const {primary,current,latest,sourceStatus}=offerIdentity(row);
    // The reported status can come from a different source than the display name.
    const statusSource=sourceStatus ? current.find(source=>reportedStatus([source])===sourceStatus) : primary;
    return {
      id:row.id, name:primary.siteName, market:primary.market,
      address:primary.address ?? current.find(source=>source.address)?.address ?? null,
      sourceStatus, sourceUpdatedAt:statusSource?.sourceUpdatedAt ?? null, decision:latest?.decision ?? null,
      eligible:primary.recordKind==="lead" && !row.survey_needs_review,
    };
  });
}

/** Without a window, authorized internal reconciliation reads all source revisions. */
export async function listAcquisitionSites(sql: Sql, window?: SiteWindow): Promise<AcquisitionSite[]> {
  const rows=await siteRows(sql,window);
  const scope = parseReferralScope(process.env.ACQUISITION_US_INTERNAL_REFERRALS);
  return rows.map(row => toSite(row, scope));
}

export function boundedPage<T>(rows: T[], limit: number) {
  // Reserve room for the JSON envelope and browser credentials-independent headers.
  // A single accepted observation fits in one response even if all fact values are full.
  let bytes = 0;
  const items: T[] = [];
  for (const row of rows.slice(0, limit)) {
    const size = Buffer.byteLength(JSON.stringify(row));
    if (items.length && bytes + size > 1024 * 1024) break;
    items.push(row);
    bytes += size;
  }
  return { items, hasMore: rows.length > items.length };
}

type HistoryEntry = { sortVersion: number; kind: "source" | "decision"; data: AcquisitionSource | AcquisitionDecision };

export async function acquisitionDetail(sql: Sql, siteId: string, before: number | null, limit: number, project?: ProjectReview | null) {
  const scopeJoin = project ? "CROSS JOIN (SELECT $4::text AS prefix, $5::text AS scope_key) grant_scope" : "";
  const scopeFilter = project ? " AND " + projectSitePredicate : "";
  const { rows } = await sql.query<{version:number; entries:HistoryEntry[]}>(`
    SELECT p.version,COALESCE(events.entries,'[]'::jsonb) AS entries FROM acq_sites p
    ${scopeJoin}
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('sortVersion',v,'kind',kind,'data',data) ORDER BY v DESC) AS entries FROM (
        SELECT * FROM (
          SELECT o.site_version AS v, 'source' AS kind, ${sourceProjection} AS data
          FROM acq_sources s JOIN acq_observations o USING(source_system,source_key)
          WHERE s.site_id=p.id AND ($2::integer IS NULL OR o.site_version<$2)
          UNION ALL
          SELECT d.version, 'decision', ${decisionProjection} FROM acq_decisions d
          WHERE d.site_id=p.id AND ($2::integer IS NULL OR d.version<$2)
        ) both_kinds ORDER BY v DESC LIMIT $3
      ) chosen
    ) events WHERE p.id=$1${scopeFilter}`, [siteId, before, limit+1, ...(project ? [projectUrlPrefix(project),projectKey(project)] : [])]);
  if (!rows.length) throw new InputError("Acquisition property was not found.", 404);
  const { items, hasMore } = boundedPage(rows[0].entries,limit);
  const sources: AcquisitionSource[] = [];
  const history: AcquisitionDecision[] = [];
  const scope = parseReferralScope(process.env.ACQUISITION_US_INTERNAL_REFERRALS);
  for (const entry of items) {
    if (entry.kind === "source") {
      const source = entry.data as AcquisitionSource;
      sources.push({ ...source, reviewProgram: referralProgram(source, scope) });
    }
    else history.push(entry.data as AcquisitionDecision);
  }
  return { siteId, version:rows[0].version, sources, history, nextCursor:hasMore ? items[items.length-1].sortVersion : null };
}
