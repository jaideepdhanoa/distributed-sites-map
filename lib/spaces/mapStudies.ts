import type { RouteTrial, VisitStudy } from "./assessmentLoad";
import type { MapSpaceSite, SpaceCatalog } from "./mapCatalog";
import type { Point } from "./options";
import { spaceIdentity } from "./spaceIdentity";
import type { SpaceAssessment, SpaceSite } from "./spacePortfolio";
import { visitAnalysis } from "./visitAnalysis";

type Entry = Pick<SpaceSite, "id" | "kind" | "name" | "geometry" | "cohort" | "pipelineTrack" | "inspectionPaused"> &
  { assessment: SpaceAssessment | null };
type Sources = {
  current: boolean;
  studyFor(id: string): VisitStudy | null | undefined;
  routesFor(id: string): RouteTrial[] | null | undefined;
};

/** Map discovery only. Do not add trial zones, prices or counts to the portfolio
 * or to the native catalog consumed by the solver and outline editor. */
export function withMapStudies(catalog: SpaceCatalog, entries: Entry[], sources: Sources): SpaceCatalog {
  const sites = new Map(catalog.sites.map(site => [site.id, site]));
  const gaps: NonNullable<SpaceCatalog["gaps"]> = {};
  const current = catalog.reviewsAvailable && sources.current;
  for (const entry of entries) {
    const { id, name } = entry;
    const identity = spaceIdentity(id);
    if (entry.kind !== "pipeline" || identity?.kind !== "pipeline") continue;
    const native = sites.get(id);
    const row = entry.assessment?.row;
    const study = current && row ? sources.studyFor(id) : undefined;
    if (row && study) {
      const routes = sources.routesFor(id);
      // Use exactly the detail view's revision, rights, footprint and approach
      // checks. Counts describe drawings, never a verified or priced fit.
      const analysis = visitAnalysis({
        includeNative: false, current, row, edited: native?.zones, study: { ...study, pricing: undefined },
        routes, browser: null, checks: [],
      });
      const image = analysis.studyImage;
      const trials = analysis.cases.filter(item => item.zones);
      if (image && trials.length) {
        const counts = trials.flatMap(item => {
          if (routes === null || item.route?.status === "conflict" ||
              (!item.route && routes?.some(route => route.mixId === item.id))) return [];
          return [item.drawing.rows.reduce((sum, r) => sum + r.count, 0)];
        });
        const fieldStudy = { layouts: trials.length, maximum: counts.length ? Math.max(...counts) : null };
        if (native) {
          sites.set(id, { ...native, fieldStudy });
          continue;
        }
        const { id: frameId, bounds, date, source, kind, width, height, metersPerPixel } = image;
        const coords = entry.geometry?.coordinates;
        const center: Point | null = bounds ? [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2] :
          Array.isArray(coords) && coords.length === 2 && coords.every(Number.isFinite) ? [coords[0], coords[1]] : null;
        const site: MapSpaceSite = {
          id, name, market: identity.market, cohort: entry.cohort, pipelineTrack: entry.pipelineTrack,
          inspectionPaused: entry.inspectionPaused, revision: row.revision, center,
          frame: { id: frameId, bounds, date, source, kind, width, height, metersPerPixel },
          studyOnly: true, studyBaseImage: row.image?.id ?? null, fieldStudy, zones: [],
        };
        sites.set(id, site);
        continue;
      }
    }
    if (native) continue;
    const reason = !current ? "Current outline or field reviews could not be loaded. Try again." :
      !row ? "No assessment is available for this site." :
      study === null ? "The filed study could not be validated. Check the source drawing." :
      study ? "The filed study no longer matches the current assessment or has no usable drawing." :
      row.status === "hold" ? "The assessment is on hold. Review the site evidence before using a layout." :
      !row.image || row.status === "needs-image" ? "A reviewed site image is needed before a layout can be shown." :
      "No reviewed parking or conversion area is available on the current image.";
    gaps[id] = { name, reason };
  }
  return { ...catalog, sites: [...sites.values()], gaps };
}
