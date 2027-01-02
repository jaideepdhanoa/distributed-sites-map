import { outlineId } from "./outlineAnchor";
import { readReview } from "./optionReview";
import type { VisitAnalysis } from "./visitAnalysis";
import type { Aerial, Assessment, Point, Zone } from "./options";

export type MapZone = Zone & { edited: boolean };
export type MapSpaceSite = {
  /** A separate drawing can be viewed without creating a shared outline or fit. */
  studyOnly?: true;
  studyBaseImage?: string | null;
  fieldStudy?: { layouts: number; maximum: number | null };
  inspectionPaused?:boolean;
  browserReview?:import("./browserGround").BrowserGroundSummary;
  photoChecks?:import("./photoChecks").PhotoCheck[];
  id: string;
  name: string;
  market: string;
  pipelineTrack?:import("../selection/pipelineTrack").PipelineTrack;
  cohort: Assessment["cohort"];
  /** Source assessment version for imagery, notes and traced routes. */
  revision: string;
  /** Version of the resolved drawing including reviewed outline edits. */
  layoutRevision?: string;
  frame: Pick<Aerial, "id" | "bounds" | "kind" | "source" | "date" | "width" | "height" | "metersPerPixel">;
  center: Point | null;
  assessed?: {stalls:number; maximum:number; drawnMaximum?:number; combinations:number};
  zones: MapZone[];
};
/** Standalone studies and earlier catalogs have only an assessment revision. */
export function mapDrawingRevision(site: Pick<MapSpaceSite, "layoutRevision" | "revision">) {
  return site.layoutRevision ?? site.revision;
}

export type SpaceCatalog = {
  sites: MapSpaceSite[];
  reviewsAvailable: boolean;
  gaps?: Record<string, { name: string; reason: string }>;
};

/** Recheck both source anchors when a detail response arrives after the catalog.
 * The isolated frame exists in this viewer only. Never hand it to the editor. */
export function mapDetail(site: MapSpaceSite, row?: Assessment, analysis?: VisitAnalysis):
  { row: Assessment; analysis?: VisitAnalysis } | undefined {
  if (!row || row.revision !== site.revision) return;
  if (!site.studyOnly) return row.image?.id === site.frame.id ? { row, analysis } : undefined;
  if (!analysis?.studyImage || analysis.studyImage.id !== site.frame.id ||
      analysis.revision !== row.revision || analysis.frameId !== row.image?.id ||
      site.studyBaseImage !== (row.image?.id ?? null)) return;

  const cases = analysis.cases.filter(item => item.zones);
  if (!cases.length) return;
  const initial = cases.find(item => item.id === analysis.initial) ??
    cases.find(item => item.route?.status !== "conflict") ?? cases[0];
  return {
    row: {
      revision: row.revision, cohort: row.cohort, segment: row.segment, summary: row.summary,
      status: "hold", baseline: "unconfirmed", recorded: null, zones: [], image: analysis.studyImage,
    },
    analysis: { ...analysis, initial: initial.id, cases, native: [], frameId: analysis.studyImage.id },
  };
}
export type OutlineNote = { target_id: string; body: string };

/** Notes arrive newest first. A replacement source starts with its own geometry. */
export function mapZones(site: string, row: Assessment, notes: OutlineNote[]): MapZone[] {
  const edits = new Map<string,Point[]>();
  const validations = new Map<string,{right:NonNullable<Zone["useRight"]>; points?:Point[]}>();
  for (const note of notes) {
    if (note.target_id !== site) continue;
    const review = readReview({body:note.body, deleted:false, parentId:null});
    if (!review || review.frame !== row.image?.id) continue;
    const key = "outline:" + review.option + ":" + review.area;
    if (!validations.has(key) && review.revision===row.revision && review.useRight)
      validations.set(key,{right:{status:review.useRight.status,detail:"See the recorded area review for evidence."},points:review.points});
    if (review.points && !edits.has(key)) edits.set(key,review.points);
  }
  return row.zones.map(zone => {
    const points = edits.get(outlineId(zone));
    const moved = !!points && JSON.stringify(points) !== JSON.stringify(zone.points);
    const validation = validations.get(outlineId(zone));
    const matches = validation && JSON.stringify(validation.points ?? zone.points) === JSON.stringify(points ?? zone.points);
    const rights = matches ? validation.right : moved && (validation || zone.useRight)
      ? {status:"unconfirmed" as const,detail:"Check that the recorded rights cover the edited footprint and its drive aisle."} : zone.useRight;
    return {...zone, points:points || zone.points, edited:Boolean(points), ...(rights ? {useRight:rights} : {})};
  });
}

export function spacesMapHref(site?: string, outline?: string) {
  const params = new URLSearchParams({ spaces: "1" });
  if (site) params.set("spaceSite", site);
  if (outline) params.set("spaceArea", outline);
  return "/?" + params.toString();
}
