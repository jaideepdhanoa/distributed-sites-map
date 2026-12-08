import { adjacentObstacles, compatible, sketchCase, sketchRow, sliceDrawnRow, type ParcelCase, type RowSpec, type Sketch } from "./parcelLayout";
import { groundCheckedZones, groundFootprintId, groundRouteIds, groundRowRules } from "./groundEvidence";
import { usableOutline, type Assessment, type Zone } from "./options";
import type { ScaleFrame } from "./fitCheck";

type Pick = { rows: RowSpec[]; sketch: Sketch; flags: number };
const outdoor = 1, ground = 2, bay = 4, shared = 8;
const uses = (zone: Zone) => zone.kind === "bay" ? bay : zone.kind === "ground" ? ground :
  ["vacuum","storage","apron"].includes(zone.kind) ? outdoor : 0;
const size = (p: Pick) => p.sketch.stalls.length;
function join(a: Pick, b: Pick): Pick {
  return { rows:[...a.rows,...b.rows], flags:a.flags|b.flags,
    sketch:{stalls:[...a.sketch.stalls,...b.sketch.stalls],aisles:[...a.sketch.aisles,...b.sketch.aisles]} };
}
function scenario(flags:number) {
  const names=[];
  if (flags & outdoor) names.push("outdoor conversion");
  if (flags & ground) names.push("paving");
  if (flags & bay) names.push("bay conversion");
  if (flags & shared && !(flags & bay)) names.push("shared aisle");
  return names.length ? "With "+names.join(" + ") : "Existing parking and pads";
}
function conditions(flags:number) {
  const notes=["Release the drawn space and preserve access."];
  if (flags & shared) notes.push("Assumes use of the adjoining drive aisle shown.");
  if (flags & outdoor) notes.push("Assumes the outdoor operation can give up this area.");
  if (flags & ground) notes.push("Assumes the ground can be paved and drained.");
  if (flags & bay) notes.push("Assumes the outlined bay footprint is refitted to clear the drawn positions, with openings and access on the drawn edge.");
  if (flags & (outdoor|ground|bay)) notes.push("Additional works and displaced income need pricing.");
  return notes.join(" ");
}
function choices(zone:Zone, frame:ScaleFrame, blocked:Zone["points"][], obstacles:Zone["points"][], filed:RowSpec[][], rule?:{limit:number;blockedEdges:Set<number>}) {
  const picks:Pick[]=[];
  const flags=uses(zone);
  function add(row:RowSpec) {
    if ((row.sharedAisle || zone.driveAisle) && rule?.blockedEdges.has(row.edge)) return;
    const count = Math.min(row.count, rule?.limit ?? Infinity);
    const sketch=sketchRow(zone,frame,row.edge,row.angle,count,blocked,row.sharedAisle,obstacles,row.offset);
    if (!sketch?.stalls.length || filed.length && sketch.stalls.length!==row.count ||
        row.offset!==undefined && sketch.firstSlot!==row.offset) return;
    const pick={rows:[{...row,count:sketch.stalls.length}],sketch,flags:flags|(row.sharedAisle ? shared : 0)};
    picks.push(pick);
    return pick;
  }
  // Preserve each filed case's compatible rows in this area as a choice, alongside its individual rows.
  if (filed.length) {
    for (const rows of filed) {
      let group=empty();
      for (const row of rows) {
        const pick=add(row);
        if (pick && compatible(group.sketch,pick.sketch)) group=join(group,pick);
      }
      if (rows.length>1 && group.rows.length===rows.length && size(group)<=(rule?.limit ?? Infinity)) picks.push(group);
    }
    return Array.from(new Map(picks.map(p=>[signature(p.rows),p])).values());
  }
  for (let edge=0;edge<zone.points.length;edge++) {
    if (zone.kind!=="bay") for (const angle of [90,60,45] as const) add({area:zone.label,edge,angle,count:100});
    add({area:zone.label,edge,angle:90,count:100,sharedAisle:true});
  }
  // Two facing rows can use a common aisle inside a large court.
  const singles=picks.filter(p=>!(p.flags & shared));
  for(let i=0;i<singles.length;i++) for (const other of singles.slice(i+1)) {
    const first=singles[i];
    if (first.rows[0].edge!==other.rows[0].edge && size(first)+size(other)<=(rule?.limit ?? Infinity) && compatible(first.sketch,other.sketch)) picks.push(join(first,other));
  }
  return picks;
}
// A long row can give up individual end stalls so a neighboring row or its approach fits.
function shortened(p:Pick):Pick[] {
  const length=p.sketch.stalls.length, result:Pick[]=[];
  for (let count=length-1;count>0;count--) for(let start=0;start+count<=length;start++)
    result.push({...sliceDrawnRow(p.rows[0],p.sketch,start,count),flags:p.flags});
  return result;
}
const empty=():Pick=>({rows:[],sketch:{stalls:[],aisles:[]},flags:0});
// Exact maximum over the enumerated alternatives, choosing at most one configuration per area.
function best(groups:Pick[][], allowed:number) {
  const options=groups.map(group=>group.filter(p=>(p.flags & ~allowed)===0)).filter(g=>g.length);
  const bound=Array<number>(options.length+1).fill(0);
  for (let i=options.length-1;i>=0;i--) bound[i]=bound[i+1]+size(options[i][0]);
  let winner=empty();
  function visit(at:number, taken:Pick) {
    if (size(taken)>size(winner)) winner=taken;
    if (at===options.length || size(taken)+bound[at]<=size(winner)) return;
    for (const p of options[at]) {
      if (size(taken)+size(p)+bound[at+1]<=size(winner)) break;
      if (compatible(taken.sketch,p.sketch)) visit(at+1,join(taken,p));
    }
    visit(at+1,taken);
  }
  visit(0,empty());
  return winner;
}

export function areaCounts(rows:RowSpec[]) {
  const parts=new Map<string,number>();
  for (const row of rows) parts.set(row.area,(parts.get(row.area)??0)+row.count);
  return Array.from(parts,([area,stalls])=>({area,stalls}));
}
/** An aerial establishes fit. Documented use covers both the stalls and the necessary vehicle access. */
export function layoutRights(rows: RowSpec[], zones: Zone[]) {
  let documented = 0, pending = 0;
  const checks = new Set<string>();
  for (const part of areaCounts(rows)) {
    const right = zones.find(z => z.label === part.area)?.useRight;
    if (right?.status === "documented") documented += part.stalls;
    else {
      pending += part.stalls;
      if (right?.detail) checks.add(right.detail);
    }
  }
  return {documented, pending, checks:[...checks]};
}
export function rightsSummary(rights: ReturnType<typeof layoutRights>) {
  if (!rights.pending) return "Use and access documented for all " + rights.documented;
  return (rights.documented ? rights.documented + " with documented use · " : "") + rights.pending + " pending use-rights validation";
}
// A case link keeps pointing at the same rows after names or display order change.
export function geometryKey(value: unknown) {
  const bytes=JSON.stringify(value);
  let a=2166136261, b=5381;
  for (let i=0;i<bytes.length;i++) {
    const n=bytes.charCodeAt(i);
    a=Math.imul(a^n,16777619);
    b=Math.imul(b,33)^n;
  }
  return (a>>>0).toString(36)+"-"+(b>>>0).toString(36);
}

const signature=(rows:RowSpec[])=>JSON.stringify(rows.map(r=>[r.area,r.edge,r.angle,r.count,!!r.sharedAisle,r.offset??0]).sort());

// Replay individual components of reviewed mixes. Exact component rows limit growth to
// those already drawn. A retained operation's own mapped drive lane is protected too.
function independentAreas(cases: ParcelCase[], zones: Zone[], frame: ScaleFrame, assessment: Assessment) {
  const result: ParcelCase[] = [];
  if (new Set(zones.map(zone => zone.label)).size !== zones.length) return result;
  const footprints = new Set(cases.map(c => signature(c.rows)));
  for (const parent of cases) {
    const parts = areaCounts(parent.rows);
    // A route or time window filed for the compound layout cannot be assigned to one row.
    if (parts.length < 2 || parent.approach?.length || parent.period) continue;
    for (const {area} of parts) {
      const selected = zones.find(zone => zone.label === area)!;
      if (!selected.driveAisle || !usableOutline(selected.driveAisle)) continue;
      const rows = parent.rows.filter(row => row.area === area);
      const footprint = signature(rows);
      if (footprints.has(footprint)) continue;
      const retained = zones.filter(zone => zone !== selected);
      // Do not infer a retained operating area's access from a blank patch on the image.
      if (retained.some(zone => !usableOutline(zone.points) || (zone.driveAisle && !usableOutline(zone.driveAisle)) ||
        (!["clear","ground","pad"].includes(zone.kind) && !zone.driveAisle))) continue;
      const routes = new Set(rows.flatMap(row => groundRouteIds(assessment, selected, row.edge, zones)));
      const sharedRoute = retained.some(zone => zone.points.some((_,edge) =>
        groundRouteIds(assessment, zone, edge, zones).some(route => routes.has(route))));
      if (sharedRoute) continue;
      const retainedAreas = retained.filter(zone => zone.kind !== "clear").map(zone => zone.label).sort();
      if (!retainedAreas.length) continue;
      const proposal: ParcelCase = {name:area+" only", rows, system:true, retainedAreas,
        condition:"Retain "+retainedAreas.join(", ")+". Can vehicles enter, turn and exit, including on any shared approach, while the retained areas operate? Check the parcel assessment and measure during operating hours. Price the works and displaced income for this area."};
      const sketch = sketchCase(proposal, zones, frame);
      const keepClear = retained.flatMap(zone => zone.driveAisle ? [zone.points,zone.driveAisle] : [zone.points]);
      // Treat the whole mapped access envelope as operating space, including lane-on-lane overlap.
      if (!sketch || !compatible({stalls:[...sketch.stalls,...sketch.aisles,selected.driveAisle],aisles:[]},
        {stalls:keepClear,aisles:[]})) continue;
      result.push(proposal);
      footprints.add(footprint);
    }
  }
  return result;
}

/** Additional geometric trials preserve the recorded drive aisle, measured cap and blocked edges.
 * These candidates are for the personal editor only and do not change the system recommendation. */
export function trialAreaRows(zone: Zone, frame: ScaleFrame, zones: Zone[], rule?: {limit: number; blockedEdges: Set<number>}) {
  return choices(zone, frame, zones.filter(z => z.kind === "clear").map(z => z.points),
    adjacentObstacles(zone, zones), [], rule);
}

export type AssessedParcel = {cases: ParcelCase[]; groups: Pick[][]};

export function measuredComponentId(assessment: Assessment, zone: Zone, rows: RowSpec[]) {
  return geometryKey([assessment.image?.id, zone.kind, zone.points, zone.driveAisle,
    signature(rows.map(row => ({...row, area:""})))]);
}

export function assessedParcel(zones:Zone[], frame:ScaleFrame, assessment:Assessment):AssessedParcel {
  if (assessment.status!=="reviewed" || !(frame.bounds || frame.metersPerPixel)) return {cases:[], groups:[]};
  zones = groundCheckedZones(assessment, zones);
  const rules = groundRowRules(assessment, zones);
  const allowed = (c:ParcelCase) => !c.rows.some(r => (r.sharedAisle || zones.find(z => z.label === r.area)?.driveAisle) && rules.get(r.area)?.blockedEdges.has(r.edge))
    && areaCounts(c.rows).every(p => p.stalls <= (rules.get(p.area)?.limit ?? Infinity));
  const filed=(assessment.parcelCases??[]).filter(c=>allowed(c) && !c.rows.some(r=>zones.find(z=>z.label===r.area)?.useRight?.status==="unavailable") && sketchCase(c,zones,frame));
  const blocked=zones.filter(z=>z.kind==="clear").map(z=>z.points);
  const full=zones.filter(z=>z.kind!=="clear" && z.useRight?.status!=="unavailable" && !z.fitHold && zones.filter(other=>other.label===z.label).length===1)
    .map(z=>choices(z,frame,blocked,adjacentObstacles(z,zones),filed.map(c=>c.rows.filter(r=>r.area===z.label)).filter(rows=>rows.length),rules.get(z.label)))
    .filter(g=>g.length);
  const groups=full.map((group,i)=>{
    const neighbors=full.filter((_,j)=>j!==i).flat();
    const partial=group.flatMap(p=>p.rows.length===1 && size(p)>1 &&
      !filed.some(c=>c.rows.some(r=>r.area===p.rows[0].area)) &&
      neighbors.some(other=>!compatible(p.sketch,other.sketch)) ? shortened(p) : []);
    return [...group,...partial].sort((a,b)=>size(b)-size(a)||a.flags-b.flags);
  });
  const masks=[0,shared,outdoor,outdoor|shared,ground,ground|shared,bay|shared,
    outdoor|ground,outdoor|ground|shared,outdoor|bay|shared,ground|bay|shared,outdoor|ground|bay|shared];
  const available=groups.flat().reduce((n,p)=>n|p.flags,0);
  const byMask=new Map<number,Pick>();
  const result:ParcelCase[]=[];
  for (const mask of masks) {
    if (mask & ~available) continue;
    const mix=best(groups,mask);
    if (!size(mix) || [...byMask].some(([m,p])=>(m&mask)===m && size(p)>=size(mix))) continue;
    byMask.set(mask,mix);
    const exact=filed.find(c=>signature(c.rows)===signature(mix.rows));
    result.push({ ...exact,system:true,name:scenario(mix.flags),rows:mix.rows,
      condition:exact?.condition??conditions(mix.flags) });
  }
  // Keep original named cases and their economic terms addressable, including saved links.
  const originals = [...result,...filed];
  const cases = [...originals,...independentAreas(originals,zones,frame,assessment)].map(c => {
    const componentIds=Object.fromEntries(areaCounts(c.rows).map(({area})=>{
      const zone=zones.find(z=>z.label===area)!;
      const component = measuredComponentId(assessment, zone, c.rows.filter(row => row.area === area));
      return [area,component];
    }));
    const mask=c.rows.reduce((n,r)=>n|uses(zones.find(z=>z.label===r.area)!)|(r.sharedAisle?shared:0),0);
    const mixId=(c.system?"mix-":"filed-")+geometryKey([Object.values(componentIds).sort(),c.approach,
      ...(c.system?[]:[c.conversionCost,c.lostAnnualCash]),
      ...(c.retainedAreas ? [c.retainedAreas.map(area=>groundFootprintId(assessment,zones.find(z=>z.label===area)!)).sort()] : [])]);
    return {...c,mixId,componentIds,operatingScope:String(mask)};
  });
  return {cases, groups};
}

export function assessedCases(zones: Zone[], frame: ScaleFrame, assessment: Assessment): ParcelCase[] {
  return assessedParcel(zones,frame,assessment).cases;
}
