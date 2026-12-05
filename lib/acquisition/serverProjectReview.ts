import type { SessionUser } from "../session";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { canViewAcquisition } from "./serverMembership";
import type { AcquisitionSite } from "./serverTypes";

export type ProjectReview = { workspaceId: string; projectId: string };

export function configuredReviewProject(): (ProjectReview & {reviewers:string[]}) | null {
  const raw = process.env.ACQUISITION_ASANA_PROJECT_REVIEW;
  if (!raw) return null;
  try {
    const config = JSON.parse(raw);
    if (typeof config.workspaceId === "string" && /^[0-9]{1,32}$/.test(config.workspaceId) &&
        typeof config.projectId === "string" && /^[0-9]{1,32}$/.test(config.projectId) &&
        Array.isArray(config.reviewers) && config.reviewers.every((id:unknown) => typeof id === "string"))
      return { workspaceId:config.workspaceId, projectId:config.projectId, reviewers:config.reviewers };
  } catch { /* Invalid configuration carries no authority. */ }
  return null;
}

export function acquisitionProjectReview(user: SessionUser): ProjectReview | null {
  if (!canViewAcquisition(user) || user.actionRole === "viewer") return null;
  const config=configuredReviewProject();
  return config?.reviewers.includes(user.u) ? {workspaceId:config.workspaceId,projectId:config.projectId} : null;
}

export const projectKey = (scope: ProjectReview) => scope.workspaceId + "/" + scope.projectId;
export const projectUrlPrefix = (scope: ProjectReview) =>
  "https://app.asana.com/1/" + scope.workspaceId + "/project/" + scope.projectId + "/task/";

// p is the candidate site; grant_scope holds parameterized identity values. All
// prior observations and decisions count, even after a source has been revised.
export const projectSitePredicate = `
  EXISTS (SELECT 1 FROM acq_source_summaries a WHERE a.site_id=p.id AND a.source_system='asana')
  AND EXISTS (SELECT 1 FROM acq_sources s JOIN acq_observations o USING(source_system,source_key) WHERE s.site_id=p.id)
  AND NOT EXISTS (
    SELECT 1 FROM acq_sources s LEFT JOIN acq_observations o USING(source_system,source_key)
    WHERE s.site_id=p.id AND (
      s.source_system <> 'asana' OR s.source_key !~ '^[0-9]{1,32}$'
      OR (o.payload->>'recordKind') IS DISTINCT FROM 'lead'
      OR COALESCE(o.payload->>'sourceUrl','') NOT IN
        (grant_scope.prefix || s.source_key, grant_scope.prefix || s.source_key || '/')
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM acq_decisions d WHERE d.site_id=p.id AND d.project_review_scope IS DISTINCT FROM grant_scope.scope_key
  )`;

async function scopedVersions(sql: Sql, ids: string[], scope: ProjectReview) {
  if (!ids.length) return new Map<string,number>();
  const result = await sql.query<{id:string;version:number}>(`
    SELECT p.id,p.version FROM acq_sites p
    CROSS JOIN (SELECT $2::text AS prefix,$3::text AS scope_key) grant_scope
    WHERE p.id=ANY($1::uuid[]) AND ${projectSitePredicate}`, [ids,projectUrlPrefix(scope),projectKey(scope)]);
  return new Map(result.rows.map(row => [row.id,row.version]));
}

export async function projectSiteVersion(sql:Sql, id:string, scope:ProjectReview) {
  return (await scopedVersions(sql,[id],scope)).get(id);
}

export async function qualifyProjectSummaries(sql: Sql, sites: AcquisitionSite[], scope: ProjectReview) {
  const versions = await scopedVersions(sql,sites.map(site => site.id),scope);
  return sites.map(site => {
    const version = versions.get(site.id);
    return version === undefined ? site : { ...site,version,projectReview:true as const };
  });
}

// Take the site lock, then read lineage again to observe any import that completed
// while waiting. Invoke this before receipt replay as well as fresh writes.
export async function authorizeProjectDecision(sql: Sql, siteId: string, scope: ProjectReview) {
  await sql.query("SELECT id FROM acq_sites WHERE id=$1 FOR UPDATE", [siteId]);
  if (!(await scopedVersions(sql,[siteId],scope)).has(siteId))
    throw new InputError("Acquisition property was not found.",404);
}
