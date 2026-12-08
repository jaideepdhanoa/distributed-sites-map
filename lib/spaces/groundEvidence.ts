import { z } from "zod";
import { isPanoUrl } from "../photos";
import { outlineId } from "./outlineAnchor";
import type { Assessment, Zone } from "./options";
import type { ParcelCase } from "./parcelLayout";

const text = (limit: number) => z.string().trim().min(1).max(limit);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const time = Date.parse(value + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}, "Enter a valid calendar date.");
const imageDate = z.union([date, z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/)]);
function navigationSource(source: {kind:string; reference:string}) {
  return source.kind === "street-view" || /(?:maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.[a-z.]+|(?:www\.)?google\.[a-z.]+\/maps)(?:[/?#\s]|$)/i.test(source.reference);
}
function licensedViewReference(reference:string) {
  try {
    const url = new URL(reference);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    if (url.hostname === "maps.app.goo.gl") return /^\/[\w-]+$/.test(url.pathname);
    return navigationSource({kind:"other",reference}) ? isPanoUrl(reference) : true;
  } catch { return false; }
}
const sourceSchema = z.object({
  kind: z.enum(["street-view", "site-photo", "field-measurement", "site-plan", "operator", "lease", "other"]),
  reference: text(1200), date:imageDate, permission: z.enum(["permitted", "reference-only"]),
  permissionBasis: text(600).optional(),
}).refine(source => source.kind === "street-view" || date.safeParse(source.date).success, "Enter a valid calendar date.")
  .refine(source => !navigationSource(source) || source.kind === "street-view" || source.permission === "reference-only",
    "Use the licensed street imagery source type to record a permitted Google observation.")
  .refine(source => source.kind !== "street-view" || source.permission !== "permitted" || licensedViewReference(source.reference),
    "Provide an HTTPS link to the observed image or panorama.")
  .refine(source => source.permission !== "permitted" || !["street-view", "site-photo"].includes(source.kind)
  || !!source.permissionBasis, "Record the permission basis for image use.");
const count = z.number().int().min(0).max(1000);
export const groundObservationSchema = z.object({
  id: text(160), area: text(160), areaId: text(200).optional(),
  revision: z.string().regex(/^(?:[a-f0-9]{12}|unassessed)$/), frame: z.string().regex(/^[a-f0-9]{16}$/).optional(),
  footprint: z.string().regex(/^geo-[a-f0-9]{16}$/).optional(),
  source: sourceSchema, finding: z.enum(["candidate", "supports", "obstruction", "unavailable"]), detail: text(1200),
  stalls: z.tuple([count, count]).refine(([low, high]) => low <= high).optional(),
  access: z.enum(["confirmed", "conditional", "blocked"]).optional(),
  control: z.enum(["confirmed", "conditional", "blocked"]).optional(),
  operations: z.enum(["released", "conditional", "retained"]).optional(),
  approach: text(240).optional(), edge:z.number().int().min(0).max(39).optional(), period: text(160).optional(), supersedes: z.array(text(160)).max(100).optional(),
}).refine(row => row.edge === undefined || !!row.approach, "Name the shared approach attached to this edge.")
  .refine(row => row.source.kind !== "street-view" || row.source.permission !== "permitted" ||
    !(row.stalls || row.access || row.control || row.operations || row.period || row.approach || row.edge !== undefined),
    "Record the visible condition. Measurements, access rights and operating commitments require a supporting source.")
  .refine(row => row.revision !== "unassessed" || row.finding === "candidate", "Trace the area before reporting a conclusion.");
export const groundEvidenceSchema = z.object({ observations: z.array(groundObservationSchema).max(2000) });
export type GroundObservation = z.infer<typeof groundObservationSchema>;
export type GroundEvidence = z.infer<typeof groundEvidenceSchema>;
export type GroundFit = { status: "verified" | "conditional" | "hold"; low: number; high: number; checks: string[]; period?:string; windowLow?:number; openArea?:boolean };

export function groundApproachId(zone: Zone, edge: number) {
  return zone.approaches?.find(a => a.edge === edge)?.id ?? (zone.id || outlineId(zone)) + "/edge/" + edge;
}

/** Use geographic coordinates when registered. A scale-only image still needs the original frame. */
export function groundFootprintId(assessment: Assessment, zone: Zone) {
  const bounds = assessment.image?.bounds;
  const coords = (points?: Zone["points"]) => points?.map(([x,y]) => bounds
    ? [Math.round((bounds[0]+(bounds[2]-bounds[0])*x/100)*1e7),Math.round((bounds[1]+(bounds[3]-bounds[1])*y/100)*1e7)]
    : [x,y]);
  const identity = bounds ? "geographic" : [assessment.image?.id,assessment.image?.width,assessment.image?.height,assessment.image?.metersPerPixel];
  const bytes = JSON.stringify([identity,zone.id ?? outlineId(zone),zone.kind,coords(zone.points),coords(zone.driveAisle),zone.approaches]);
  let first = 2166136261, second = 5381;
  for (let i=0;i<bytes.length;i++) {
    first = Math.imul(first ^ bytes.charCodeAt(i),16777619);
    second = Math.imul(second,33) ^ bytes.charCodeAt(i);
  }
  return "geo-" + [first,second].map(value => (value>>>0).toString(16).padStart(8,"0")).join("");
}

function unique(values: string[]) { return [...new Set(values)]; }
function fit(low: number, high: number, checks: string[]): GroundFit {
  return {status: high === 0 ? "hold" : low === high ? "verified" : "conditional", low, high, checks:unique(checks)};
}
function matches(note: GroundObservation, zone: Zone) {
  return note.areaId ? note.areaId === (zone.id || outlineId(zone)) : note.area === zone.label;
}
function live(note: GroundObservation, assessment: Assessment, zones: Zone[]) {
  if (note.revision === "unassessed") return false;
  const matched = zones.filter(z => matches(note,z));
  if (matched.length !== 1) return false;
  if (note.footprint) return note.footprint === groundFootprintId(assessment,matched[0]);
  return note.revision === assessment.revision && (!note.frame || note.frame === assessment.image?.id) && !changedOutline(matched[0],assessment);
}
function activeEvidence(assessment: Assessment) {
  const rows = assessment.groundEvidence?.observations ?? [];
  const sameAnchor = (a: GroundObservation, b: GroundObservation) => a.revision === b.revision && a.frame === b.frame
    && a.footprint === b.footprint && (a.areaId ?? a.area) === (b.areaId ?? b.area) && (a.approach === b.approach || (a.edge !== undefined && a.edge === b.edge));
  // Each source may correct its own evidence. Independent conflicting accounts remain visible.
  const byId = new Map<string, GroundObservation[]>();
  for (const row of rows) for (const previous of row.supersedes ?? []) {
    const replacements = byId.get(previous) ?? [];
    replacements.push(row);
    byId.set(previous, replacements);
  }
  return rows.filter(row => !byId.get(row.id)?.some(other => other.id !== row.id
    && !row.supersedes?.includes(other.id) && sameAnchor(other, row)
    && other.source.kind === row.source.kind && other.source.reference === row.source.reference
    && other.source.permission === row.source.permission && other.source.date >= row.source.date));
}
/** Evidence the inspector can attribute to this exact current footprint and its registered approaches. */
export function currentAreaEvidence(assessment: Assessment, zone: Zone, zones: Zone[]) {
  return activeEvidence(assessment).filter(note => note.source.permission === "permitted" && !navigationSource(note.source)
    && matches(note, zone) && live(note, assessment, zones));
}
function registeredRoutes(zone: Zone, edge: number, notes: GroundObservation[]) {
  const filed = zone.approaches?.filter(route => route.edge === edge).map(route => route.id) ?? [];
  const observed = notes.filter(n => matches(n,zone) && n.edge === edge && n.approach && n.source.permission === "permitted"
    && !navigationSource(n.source) && ["field-measurement","site-plan","operator","lease"].includes(n.source.kind));
  const ids = unique([...filed,...observed.map(n => n.approach!)]);
  return ids.length ? ids : [groundApproachId(zone,edge)];
}

/** The same named route can be assigned to two different mapped edges by dated field or operating records. */
export function groundRouteIds(assessment: Assessment, zone: Zone, edge: number, zones: Zone[] = assessment.zones) {
  if (!Number.isInteger(edge) || !zone.points[edge]) return [];
  return registeredRoutes(zone,edge,activeEvidence(assessment).filter(n => live(n,assessment,zones)));
}

/** A verified operating document may establish rights while the ground itself still needs inspection. */
export function hasGroundCoverage(assessment: Assessment, zone: Zone): boolean {
  if (zone.kind === "clear" || !assessment.image || changedOutline(zone,assessment)) return false;
  const direct = activeEvidence(assessment).some(note =>
    matches(note,zone) && live(note,assessment,assessment.zones) && note.source.permission === "permitted"
    && ((!navigationSource(note.source) && date.safeParse(note.source.date).success &&
      (note.source.kind === "field-measurement" || note.source.kind === "operator" ||
       (note.source.kind === "site-photo" && !!note.source.permissionBasis))) ||
      (note.source.kind === "street-view" && !!note.source.permissionBasis && note.finding !== "unavailable" &&
       imageDate.safeParse(note.source.date).success)));
  if (direct) return true;
  const exact = assessment.zones.filter(z => z.label === zone.label);
  if (exact.length !== 1) return false;
  const visual = assessment.groundReview;
  return !!visual?.findings.some(finding => finding.area === zone.label && finding.effect !== "unlocated"
    && visual.photos.some(photo => photo.src === finding.photo && date.safeParse(photo.date).success
      && (photo.permission === "licensed" || photo.permission === "team_owned")));
}

/** A later, footprint-matched field measurement can settle an earlier photographic concern. */
export function laterAreaVisit(assessment:Assessment, zone:Zone, captured:string, zones:Zone[]) {
  return activeEvidence(assessment).some(n => live(n,assessment,zones) && matches(n,zone) && !n.approach &&
    positive(n) && n.source.kind === "field-measurement" && n.source.date > captured && !!n.stalls);
}

export function laterRouteVisit(assessment:Assessment, route:string, captured:string, zones:Zone[]) {
  return activeEvidence(assessment).some(n=>live(n,assessment,zones) && positive(n) && n.approach===route && n.access==="confirmed"
    && n.source.kind==="field-measurement" && n.source.date>captured);
}

function negative(row: GroundObservation) {
  if (row.source.permission !== "permitted" || navigationSource(row.source)) return false;
  const physical = row.source.kind === "field-measurement" || row.source.kind === "site-plan";
  const rights = row.source.kind === "lease" || row.source.kind === "operator";
  // A retained revenue-producing operation remains a possible conversion scenario.
  return (physical && (row.finding === "obstruction" || row.finding === "unavailable" || row.access === "blocked"))
    || (rights && (row.finding === "unavailable" || row.control === "blocked" || row.access === "blocked"));
}
function positive(row: GroundObservation) {
  return row.finding === "supports" && row.source.permission === "permitted" && !navigationSource(row.source);
}
function changedOutline(zone: Zone, assessment: Assessment) {
  const original = assessment.zones.find(z => zone.id ? z.id === zone.id : z.label === zone.label);
  return !original || JSON.stringify(original.points) !== JSON.stringify(zone.points)
    || JSON.stringify(original.driveAisle) !== JSON.stringify(zone.driveAisle);
}
function visualObstruction(row: Assessment, area: string) {
  return row.groundReview?.findings.some(f => f.area === area && f.effect === "obstruction");
}

/** Preserve blocked footprints as geometry obstacles, so other compatible rows can be recomputed. */
export function groundCheckedZones(assessment: Assessment, zones: Zone[]): Zone[] {
  const notes = activeEvidence(assessment).filter(row => live(row, assessment,zones));
  if (!notes.length && !assessment.groundReview?.findings.length) return zones;
  return zones.map(zone => {
    if (zone.kind === "clear") return zone;
    const blocked = notes.some(row => matches(row, zone) && !row.approach && negative(row));
    return blocked ? {...zone, kind: "clear", fitHold:"footprint"} : zone;
  });
}

/** Limits apply to the sum of rows inside one physical area, including facing rows. */
export function groundRowRules(assessment: Assessment, zones: Zone[]) {
  const evidence = activeEvidence(assessment).filter(note => live(note, assessment,zones));
  const rules = new Map<string, {limit: number; blockedEdges: Set<number>}>();
  for (const zone of zones) {
    const notes = evidence.filter(note => matches(note, zone));
    const measured = notes.filter(n => positive(n) && !n.approach && n.stalls && ["field-measurement", "site-plan"].includes(n.source.kind));
    const limit = Math.min(Infinity, ...measured.map(n => n.stalls![1]));
    const blockedEdges = new Set<number>();
    zone.points.forEach((_, edge) => {
      const routes = registeredRoutes(zone,edge,evidence);
      if (evidence.some(n => n.approach && routes.includes(n.approach) && negative(n))) blockedEdges.add(edge);
    });
    if (limit < Infinity || blockedEdges.size) rules.set(zone.label, {limit, blockedEdges});
  }
  return rules;
}

function evaluate(assessment: Assessment, zones: Zone[], proposal: ParcelCase, evidence: GroundObservation[]): GroundFit {
  const checks: string[] = [];
  let low = 0, high = 0, windowLow = 0;
  const period = proposal.period || "all-hours";
  const current = evidence.filter(n => live(n, assessment, zones));
  const areas = unique(proposal.rows.map(r => r.area));
  for (const area of areas) {
    const candidates = zones.filter(z => z.label === area && z.kind !== "clear");
    const zone = candidates[0];
    if (candidates.length !== 1 || zone.fitHold || zone.useRight?.status === "unavailable")
      return fit(0, 0, [area + ": redraw the footprint or resolve its obstruction."]);
    const rows = proposal.rows.filter(r => r.area === area);
    const rowStalls = rows.reduce((total, row) => total + row.count, 0);
    const approachIds = new Set(rows.filter(r => r.sharedAisle || zone.driveAisle).flatMap(r => registeredRoutes(zone,r.edge,current)));
    const notes = current.filter(n => n.approach ? approachIds.has(n.approach) : matches(n, zone));
    const blocked = notes.filter(negative);
    if (blocked.length) return fit(0, 0, blocked.map(n => area + ": " + n.detail));
    const duplicates = notes.filter(n => notes.some(other => n.id === other.id && JSON.stringify(n) !== JSON.stringify(other)));
    if (duplicates.length) return fit(0, 0, [area + ": reconcile conflicting versions of the same observation."]);
    // Claims about a specific approach cannot establish area-wide rights or the count for another row.
    const proof = notes.filter(positive);
    const whole = proof.filter(n => !n.approach);
    const measured = whole.filter(n => n.stalls && ["field-measurement", "site-plan"].includes(n.source.kind));
    const lower = measured.length ? Math.max(...measured.map(n => n.stalls![0])) : 0;
    const upper = measured.length ? Math.min(...measured.map(n => n.stalls![1])) : rowStalls;
    if (lower > upper) return fit(0, 0, [area + ": reconcile the conflicting measured counts."]);
    if (rowStalls > upper) return fit(0, 0, [area + ": redraw the selected row within the measured limit of " + upper + "."]);
    const rightsSource = (n:GroundObservation) => n.source.kind === "lease" || n.source.kind === "operator";
    const accessSource = (n:GroundObservation) => rightsSource(n) || n.source.kind === "site-plan" || n.source.kind === "field-measurement";
    const coversPeriod = (n:GroundObservation) => n.period === "all-hours" || n.period === period;
    const rights = whole.some(n => rightsSource(n) && n.control === "confirmed" && coversPeriod(n));
    const operations = whole.some(n => rightsSource(n) && n.operations === "released" && coversPeriod(n));
    const shared = rows.filter(r => r.sharedAisle);
    const access = shared.length
      ? shared.every(r => {
        const routes = registeredRoutes(zone,r.edge,current);
        return routes.length === 1 && proof.some(n => n.approach === routes[0] && rightsSource(n) && n.access === "confirmed" && coversPeriod(n));
      })
      : whole.some(n => accessSource(n) && n.access === "confirmed" && coversPeriod(n));
    const changed = changedOutline(zone, assessment) && !measured.some(n => n.footprint === groundFootprintId(assessment,zone));
    const caveats = notes.filter(n => n.finding === "obstruction" || n.operations === "retained" || n.control === "blocked" || n.access === "blocked");
    if (visualObstruction(assessment,area)) checks.push(area + ": verify the ground-image obstruction and redraw if necessary.");
    if (caveats.length) checks.push(...caveats.map(n => area + ": " + n.detail));
    if (changed) checks.push(area + ": match the ground evidence to the revised outline.");
    if (!measured.length || lower < rowStalls) checks.push(area + ": measure the drawable stalls and usable aisle.");
    if (!access) checks.push(area + (shared.length ? ": document the specific shared aisle and its operating hours." : ": confirm the entry and drive aisle."));
    if (!rights) checks.push(area + ": establish control of the charging spaces.");
    if (!operations) checks.push(area + ": validate release at peak use and across operating hours.");
    high += rowStalls;
    if (access && rights && operations && !changed && !caveats.length && !visualObstruction(assessment,area)) {
      windowLow += Math.min(lower,rowStalls);
      if (period === "all-hours") low += Math.min(lower,rowStalls);
    }
  }
  if (period !== "all-hours") {
    checks.push("Validate charging access outside the documented " + period + " window.");
    return {...fit(low,high,checks),period,windowLow};
  }
  return fit(low, high, checks);
}

/** Scope both the access survey and the operating agreement to the same released/retained arrangement. */
function retainedUseDocumented(proposal: ParcelCase, assessment: Assessment, zones: Zone[]) {
  const selected = zones.find(zone=>zone.label===proposal.rows[0]?.area);
  const retained = zones.filter(zone=>proposal.retainedAreas?.includes(zone.label));
  if (!selected || !retained.length || retained.length !== proposal.retainedAreas?.length) return false;
  const notes = activeEvidence(assessment).filter(n=>live(n,assessment,zones));
  if (retained.some(zone=>notes.some(n=>matches(n,zone) && negative(n)))) return false;
  const positiveAccess = notes.filter(n=>!n.approach && positive(n) && n.access==="confirmed" && date.safeParse(n.source.date).success);
  const sameDocument = (a: GroundObservation, b: GroundObservation) => a.source.kind===b.source.kind
    && a.source.reference===b.source.reference && a.source.date===b.source.date;
  const period = proposal.period ?? "all-hours";
  const surveyed = positiveAccess.filter(n => n.source.kind==="field-measurement" || n.source.kind==="site-plan");
  const count = proposal.rows.reduce((total,row)=>total+row.count,0);
  const independentPath = surveyed.some(n => matches(n,selected) && (n.stalls?.[0] ?? 0)>=count &&
    retained.every(zone=>surveyed.some(other=>matches(other,zone) && sameDocument(n,other))));
  const agreements = positiveAccess.filter(n => (n.source.kind==="operator" || n.source.kind==="lease")
    && (n.period==="all-hours" || n.period===period));
  return independentPath && agreements.some(n=>matches(n,selected) && n.operations==="released" && n.control==="confirmed" &&
    retained.every(zone=>agreements.some(other=>matches(other,zone) && sameDocument(n,other) && other.operations==="retained")));
}

export function independentAreaFit(proposal: ParcelCase, evaluated?: GroundFit, assessment?: Assessment, zones?: Zone[]): GroundFit | undefined {
  if (!proposal.retainedAreas?.length || evaluated?.status === "hold") return evaluated;
  if (evaluated?.low && assessment && zones && retainedUseDocumented(proposal,assessment,zones)) return evaluated;
  return fit(0, evaluated?.high ?? proposal.rows.reduce((sum,row)=>sum+row.count,0),
    [proposal.condition, ...(evaluated?.checks ?? [])]);
}

/** Each case comes from the polygon/aisle solver. Alternative cases compete; their counts never add. */
export function reconcileGroundEvidence(assessment: Assessment, zones: Zone[] = assessment.zones, cases: ParcelCase[] = []) {
  const notes = activeEvidence(assessment).filter(n => n.source.permission === "permitted" && !navigationSource(n.source));
  const visuals = assessment.groundReview?.findings ?? [];
  if (!notes.length && !visuals.length) return undefined;
  const checks: string[] = [];
  for (const note of notes) {
    const targets = zones.filter(zone => matches(note, zone));
    if (!live(note, assessment,zones) || targets.length !== 1)
      checks.push(note.area + ": " + (note.finding === "candidate" ? "locate and trace this candidate on a calibrated parcel image." : "match this evidence to the current parcel, area and image."));
    else if (negative(note)) checks.push(note.area + ": " + note.detail);
  }
  for (const view of visuals) {
    if (view.effect !== "candidate" || !zones.some(z => z.label === view.area)) checks.push(view.area + ": " + view.observation);
  }
  const evaluated = cases.map(proposal => {
    const evaluated = evaluate(assessment, zones, proposal, notes);
    return independentAreaFit(proposal, evaluated, assessment, zones) ?? evaluated;
  });
  const summary = fit(Math.max(0, ...evaluated.map(r => r.low)), Math.max(0, ...evaluated.map(r => r.high)),
    [...checks, ...evaluated.flatMap(r => r.checks)]);
  const conflicts = zones.some(z => {
    const local = notes.filter(n => matches(n,z) && live(n,assessment,zones));
    const measured = local.filter(n => !n.approach && positive(n) && n.stalls && ["field-measurement","site-plan"].includes(n.source.kind));
    return measured.length > 1 && Math.max(...measured.map(n => n.stalls![0])) > Math.min(...measured.map(n => n.stalls![1]));
  });
  if (conflicts) summary.checks = unique([...summary.checks,"Resolve conflicting ground measurements before a site-wide conclusion."]);
  summary.openArea = conflicts || notes.some(n => !live(n,assessment,zones) || (n.finding === "candidate" && !notes.some(proof => positive(proof) && !!proof.stalls && proof.area === n.area && live(proof,assessment,zones))) || n.finding === "obstruction" && !negative(n))
    || visuals.some(f => f.effect !== "candidate" || !zones.some(z => z.label === f.area));
  if (!summary.openArea) delete summary.openArea;
  if (!evaluated.length && !summary.checks.length) summary.checks.push("Obtain a calibrated drawing of the stalls and vehicle approach.");
  return {summary, cases:evaluated};
}
