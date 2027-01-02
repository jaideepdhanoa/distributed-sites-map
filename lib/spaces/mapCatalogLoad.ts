import { drawingRevision } from "./drawingRevision";
import { inspectionPaused } from "./inspectionPause";
import { currentPhotoChecks } from "./photoChecks";
import { pipelineFit } from "./pipelineFit";
import { pipelineTrack } from "../selection/pipelineTrack";
import { opportunityRegister } from "../selection/opportunityLoad";
import { actionsEnabled, withSql } from "@/lib/actions/db";
import type { Point } from "./options";
import { assessedCases } from "./assessedMix";
import { assessedLayouts } from "./assessmentLoad";
import { spaceIdentity } from "./spaceIdentity";
import { reconcileGroundEvidence } from "./groundEvidence";
import { mapZones, type MapSpaceSite, type OutlineNote, type SpaceCatalog } from "./mapCatalog";

type Deal = {
  properties?: Record<string, unknown>;
  geometry?: { type?: string; coordinates?: unknown } | null;
};

export async function mapCatalog(deals: Deal[], rows = assessedLayouts(), withCounts=false, observationsAvailable=true): Promise<SpaceCatalog> {
  const reviews=opportunityRegister()?.sites;
  const ids = rows.map(([id]) => id);
  let reviewsAvailable = true;
  let notes: OutlineNote[] = [];
  if (actionsEnabled() && ids.length) {
    try {
      notes = await withSql(
        async (sql) =>
          (
            await sql.query<OutlineNote>(
              `SELECT target_id, body FROM notes WHERE target_kind IN ('deal','site') AND target_id=ANY($1::text[])
          AND parent_id IS NULL AND deleted_at IS NULL AND body LIKE 'Space option review' || chr(10) || '%'
          ORDER BY created_at DESC, id DESC`,
              [ids],
            )
          ).rows,
      );
    } catch {
      reviewsAvailable = false;
    }
  }
  const indexed = new Map(deals.map((deal) => [String(deal.properties?.deal_id || deal.properties?.site_id || ""), deal]));
  const sites: MapSpaceSite[] = [];
  for (const [id, row] of rows) {
    if (!row?.image || row.status !== "reviewed" || !row.zones.some((zone) => zone.kind !== "clear"))
      continue;
    const { id: frameId, bounds, date, source, kind, width, height, metersPerPixel } = row.image;
    const deal = indexed.get(id);
    const props = deal?.properties;
    const cohort = props
      ? /off[ -]?market/i.test(String(props.stage))
        ? "off-market"
        : props.stage_group === "dropped"
          ? "dropped"
          : "active"
      : row.cohort;
    const location = deal?.geometry?.coordinates;
    const pin: Point | null =
      Array.isArray(location) && location.length === 2 && location.every(Number.isFinite)
        ? [location[0], location[1]]
        : null;
    const zones=mapZones(id,row,notes);
    const cases=withCounts && reviewsAvailable ? assessedCases(zones,row.image,row) : [];
    const ground = withCounts && reviewsAvailable ? reconcileGroundEvidence(row,zones,cases)?.summary : undefined;
    const counts=cases.filter(c=>c.system).map(c=>c.rows.reduce((n,r)=>n+r.count,0));
    const drawnMaximum=Math.max(0,...counts);
    const entry:MapSpaceSite={
      id,
      name: String(props?.name || props?.address || row.segment || id),
      market: spaceIdentity(id)?.market ?? "",
      cohort,pipelineTrack:pipelineTrack(reviews?.[id]?.primary.disposition),
      ...(inspectionPaused(reviews?.[id]?.primary) ? {inspectionPaused:true} : {}),
      revision: row.revision,
      frame: { id: frameId, bounds, date, source, kind, width, height, metersPerPixel },
      center: bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] : pin,
      zones, ...(row.photoChecks?.length ? {photoChecks:currentPhotoChecks(row,zones,reviewsAvailable && observationsAvailable)} : {}), ...(counts.length || (ground && ground.high > 0) ? {assessed:{stalls:ground?.low ?? counts[0],maximum:ground?.high ?? drawnMaximum,drawnMaximum,combinations:counts.length}} : {}),
    };
    if (withCounts && entry.photoChecks?.length && entry.assessed) {
      const fit=pipelineFit(entry,row,reviewsAvailable && observationsAvailable,row.recorded);
      entry.assessed={...entry.assessed,stalls:fit.groundFit?.low ?? fit.count ?? 0,maximum:fit.groundFit?.high ?? entry.assessed.maximum};
    }
    if (reviewsAvailable) entry.layoutRevision = drawingRevision(entry);
    sites.push(entry);
  }
  return { sites, reviewsAvailable };
}
