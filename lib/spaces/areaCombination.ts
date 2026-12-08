import {areaCounts, assessedParcel, geometryKey, measuredComponentId, trialAreaRows, type AssessedParcel} from "./assessedMix";
import type {ScaleFrame} from "./fitCheck";
import {groundCheckedZones, groundRouteIds, groundRowRules} from "./groundEvidence";
import {usableOutline, type Assessment, type Point, type Zone} from "./options";
import {adjacentObstacles, compatible, containsPolygon, sketchCase, sketchRow, sliceDrawnRow, type ParcelCase, type RowSpec, type Sketch} from "./parcelLayout";

export type CombinationComponent = {id:string; area:string; rows:RowSpec[]; stalls:number; sketch:Sketch; trial:boolean};
type CatalogArea = {area:string; options:CombinationComponent[]; reason:string};
export type CombinationCatalog = {
  areas:CatalogArea[]; index:Map<string,CombinationComponent>; zones:Zone[]; frame:ScaleFrame; assessment:Assessment; cases:ParcelCase[];
};
export type CombinationResult = {
  valid:boolean; reason?:string; components:CombinationComponent[]; stalls:number; layout?:ParcelCase; sketch?:Sketch; matchedCase?:ParcelCase;
};
type Upgrade = {stalls:number; nextIds:string[]; reason:string};
export type CombinationChoice = {
  area:string; state:"included"|"add"|"replace"|"blocked"; stalls:number; conflicts:string[]; reason:string; nextIds?:string[]; upgrade?:Upgrade;
};

const emptySketch = ():Sketch => ({stalls:[],aisles:[]});
const scopedId = (area:string, geometry:string) => geometryKey([area,geometry]);
export function combinationIds(layout?:ParcelCase) {
  if (!layout?.componentIds) return [];
  return areaCounts(layout.rows).map(({area})=>scopedId(area,layout.componentIds![area]));
}

export function buildCombinationCatalog(zones:Zone[], frame:ScaleFrame, assessment:Assessment, cases:ParcelCase[], groups?:AssessedParcel["groups"]):CombinationCatalog {
  const checked = groundCheckedZones(assessment,zones);
  const rules = groundRowRules(assessment,zones);
  const candidates = (groups ?? assessedParcel(zones,frame,assessment).groups).flat();
  const areas:CatalogArea[] = [];
  const index = new Map<string,CombinationComponent>();
  const excluded=checked.filter(z=>z.kind==="clear").map(z=>z.points);
  for (const zone of checked) {
    if (areas.some(a=>a.area===zone.label)) continue;
    const area:CatalogArea = {area:zone.label,options:[],reason:""};
    areas.push(area);
    if (checked.filter(z=>z.label===zone.label).length!==1) area.reason="Several outlines share this name. Identify the intended footprint before combining rows.";
    else if (zone.fitHold==="footprint") area.reason="The footprint is on hold for measurement.";
    else if (zone.fitHold==="aisle") area.reason="The vehicle approach or aisle needs verification.";
    else if (zone.kind==="clear") area.reason="Keep this area open for access or operations.";
    else if (zone.useRight?.status==="unavailable") area.reason=zone.useRight.detail || "Use rights are unavailable for this area.";
    else if (assessment.status!=="reviewed" || !(frame.bounds || frame.metersPerPixel) || !usableOutline(zone.points)) area.reason="A reviewed, scaled footprint is needed to draw a row.";
    if (area.reason) {
      if (zone.fitHold && zone.check) area.reason += " "+zone.check;
      continue;
    }
    const corridors:Point[][] = zone.driveAisle && usableOutline(zone.driveAisle) ? [zone.driveAisle] : [];
    const add = (rows:RowSpec[],sketch:Sketch|null,trial:boolean) => {
      if (!sketch?.stalls.length) return;
      const id=scopedId(zone.label,measuredComponentId(assessment,zone,rows));
      if (index.has(id)) return;
      // An unfiled trial cannot invent an adjoining drive aisle outside the mapped access envelopes.
      if (trial && rows.some(r=>r.sharedAisle) && !sketch.aisles.every(lane =>
        containsPolygon(zone.points,lane) || corridors.some(corridor=>containsPolygon(corridor,lane)))) return;
      if (!trial) corridors.push(...sketch.aisles);
      const component={id,area:zone.label,rows,sketch,stalls:sketch.stalls.length,trial};
      index.set(id,component);
      area.options.push(component);
    };
    for (const candidate of cases) {
      const rows=candidate.rows.filter(r=>r.area===zone.label);
      if (rows.length===1) {
        const r=rows[0];
        const sketch=sketchRow(zone,frame,r.edge,r.angle,r.count,excluded,r.sharedAisle,adjacentObstacles(zone,checked),r.offset);
        if (sketch?.stalls.length===r.count && (r.offset===undefined || r.offset===sketch.firstSlot)) add(rows,sketch,false);
      } else if (rows.length) add(rows,sketchCase({...candidate,rows},checked,frame),false);
    }
    for (const pick of candidates) if (pick.rows[0]?.area===zone.label) add(pick.rows,pick.sketch,true);
    // The acquisition solver deliberately preserves filed row arrangements. The editor can also test other edges.
    if (assessment.parcelCases?.some(c=>c.rows.some(r=>r.area===zone.label)))
      for (const pick of trialAreaRows(zone,frame,checked,rules.get(zone.label))) add(pick.rows,pick.sketch,true);
    area.options.sort((a,b)=>b.stalls-a.stalls || Number(a.trial)-Number(b.trial));
    if (!area.options.length) area.reason="No row and vehicle aisle fit inside the current outline or its mapped access. Trace and verify a usable approach.";
  }
  return {areas,index,zones:checked,frame,assessment,cases};
}

// A short row is anchored to a measured parent edge. Replay its exact offset instead of moving it to the next free slot.
function rowSlice(catalog:CombinationCatalog, parent:CombinationComponent, start:number, count:number):CombinationComponent|undefined {
  if (parent.rows.length!==1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(count) ||
      start<0 || count<1 || start+count>parent.stalls) return;
  if (start===0 && count===parent.stalls) return parent;
  const {rows,sketch}=sliceDrawnRow(parent.rows[0],parent.sketch,start,count);
  const zone=catalog.zones.find(z=>z.label===parent.area)!;
  const known=catalog.index.get(scopedId(parent.area,measuredComponentId(catalog.assessment,zone,rows)));
  return known ?? {id:parent.id+"~"+start+"~"+count,area:parent.area,rows,sketch,stalls:count,trial:true};
}
/** Shorten an existing component without moving the stalls at the retained end.
 * A previously sliced row keeps its original parent in the shareable map identifier. */
export function trimmedCombinationRow(catalog:CombinationCatalog, part:CombinationComponent, count:number, fromEnd=false) {
  const [root,offset] = part.id.split("~");
  const parent = catalog.index.get(root);
  if (!parent || count<1 || count>=part.stalls) return;
  const start = Number(offset || 0)+(fromEnd ? part.stalls-count : 0);
  return rowSlice(catalog,parent,start,count);
}
function readComponent(catalog:CombinationCatalog,id:string) {
  const known=catalog.index.get(id);
  if (known) return known;
  const match=/^([a-z0-9]+-[a-z0-9]+)~(\d{1,2})~(\d{1,3})$/.exec(id);
  const parent=match && catalog.index.get(match[1]);
  return parent && rowSlice(catalog,parent,Number(match![2]),Number(match![3])) || undefined;
}

function scope(c?:ParcelCase) {
  return JSON.stringify([c?.period || "all-hours",c?.approach ?? null,[...(c?.retainedAreas ?? [])].sort()]);
}
function sameIds(a:string[],b:string[]) {
  return a.length===b.length && a.every(id=>b.includes(id));
}

// Clip a filed approach segment against the open interior of a convex stall.
function crossesStall(a:Point,b:Point,ring:Point[]) {
  const side=Math.sign(ring.reduce((n,p,i)=>{const q=ring[(i+1)%ring.length];return n+p[0]*q[1]-q[0]*p[1];},0));
  let entry=0,exit=1;
  for(let i=0;i<ring.length;i++) {
    const p=ring[i],q=ring[(i+1)%ring.length];
    const distance=(v:Point)=>side*((q[0]-p[0])*(v[1]-p[1])-(q[1]-p[1])*(v[0]-p[0]))-1e-8;
    const from=distance(a),to=distance(b);
    if(from<=0 && to<=0) return false;
    if(from<=0) entry=Math.max(entry,from/(from-to));
    if(to<=0) exit=Math.min(exit,from/(from-to));
  }
  return exit-entry>1e-8;
}

function donorCases(catalog:CombinationCatalog, part:CombinationComponent) {
  const sources=catalog.cases.filter(c=>!c.system && c.rows.some(row=>row.area===part.area));
  const same=sources.filter(c=>combinationIds(c).includes(part.id));
  return same.length ? same : sources;
}

function scopeConflict(catalog:CombinationCatalog, part:CombinationComponent, base?:ParcelCase) {
  if (base?.retainedAreas?.includes(part.area)) return "The starting layout keeps "+part.area+" operating. Choose a layout that releases it.";
  const donors=donorCases(catalog,part);
  if(donors.length && donors.every(c=>c.period && c.period!=="all-hours" && c.period!==(base?.period ?? "all-hours")))
    return "The filed operating window differs from this combination. Open the layout with that window.";
  if (base && combinationIds(base).includes(part.id)) return "";
  const retained=catalog.zones.filter(z=>base?.retainedAreas?.includes(z.label));
  if (retained.length) {
    const zone=catalog.zones.find(z=>z.label===part.area)!;
    const keep=retained.flatMap(z=>z.driveAisle ? [z.points,z.driveAisle] : [z.points]);
    const used=[...part.sketch.stalls,...part.sketch.aisles,...(zone.driveAisle ? [zone.driveAisle] : [])];
    if(!compatible({stalls:used,aisles:[]},{stalls:keep,aisles:[]})) return "The row or aisle crosses space reserved for a retained operation.";
    const routes=new Set(part.rows.flatMap(r=>groundRouteIds(catalog.assessment,zone,r.edge,catalog.zones)));
    if(retained.some(z=>z.points.some((_,edge)=>groundRouteIds(catalog.assessment,z,edge,catalog.zones).some(id=>routes.has(id)))))
      return "The row depends on the same approach as a retained operation.";
  }
  const route=base?.approach;
  if(route?.some((point,i)=>i>0 && part.sketch.stalls.some(stall=>crossesStall(route[i-1],point,stall))))
    return "Charging stalls would block the starting layout’s filed vehicle approach.";
  // A changed row still needs its filed entrance path.
  if(donors.length && donors.every(c=>c.approach?.length && c.approach.some((p,i,route)=>i>0 && part.sketch.stalls.some(stall=>crossesStall(route[i-1],p,stall)))))
    return "This arrangement would block every filed approach to the area.";
  return "";
}

// A donor's path must also remain available past every other selected area's stalls.
function donorRouteConflict(catalog:CombinationCatalog, parts:CombinationComponent[], base?:ParcelCase) {
  for (const owner of parts) {
    const donors=donorCases(catalog,owner).filter(c=>!c.period || c.period==="all-hours" || c.period===base?.period);
    if(!donors.length || donors.some(c=>!c.approach?.length)) continue;
    if(donors.every(c=>{
      const original=combinationIds(c);
      return parts.some(p=>!original.includes(p.id) && c.approach!.some((end,i,route)=>
        i>0 && p.sketch.stalls.some(stall=>crossesStall(route[i-1],end,stall))));
    })) return "The selected stalls would block the filed approach to "+owner.area+".";
  }
  return "";
}

export function resolveCombination(catalog:CombinationCatalog,ids:string[],base?:ParcelCase):CombinationResult {
  const invalid=(reason:string):CombinationResult=>({valid:false,reason,components:[],stalls:0});
  const parts:CombinationComponent[]=[];
  for (const id of ids) {
    const part=readComponent(catalog,id);
    if (!part) return invalid("A selected row is unavailable on the current drawing. Restore the starting layout or clear the combination.");
    if(parts.some(other=>other.area===part.area)) return invalid("Choose only one arrangement for each mapped area.");
    parts.push(part);
  }
  const exact=catalog.cases.filter(c=>sameIds(combinationIds(c),parts.map(p=>p.id)));
  // Opening a complete scoped layout is distinct from borrowing its operating window for a new mix.
  const basis=base ?? (exact.length && exact.every(c=>scope(c)===scope(exact[0])) ? exact[0] : undefined);
  for(let i=0;i<parts.length;i++) {
    const issue=scopeConflict(catalog,parts[i],basis);
    if(issue) return invalid(issue);
    if(parts.slice(0,i).some(other=>!compatible(parts[i].sketch,other.sketch)))
      return invalid("The selected stalls or drive aisles overlap.");
  }
  const routeIssue=donorRouteConflict(catalog,parts,basis);
  if(routeIssue) return invalid(routeIssue);
  const rows=parts.flatMap(p=>p.rows);
  const matching=exact.filter(c=>scope(c)===scope(basis));
  const terms=(c:ParcelCase)=>JSON.stringify([c.condition,c.conversionCost??null,c.lostAnnualCash??null]);
  const matchedCase=matching.find(c=>c===base) ?? (matching.length && matching.every(c=>terms(c)===terms(matching[0])) ? matching[0] : undefined);
  const layout:ParcelCase={name:"Personal combination",rows,
    condition:"Validate the selected areas, access, operating releases and conversion works together.",
    period:basis?.period,approach:basis?.approach,retainedAreas:basis?.retainedAreas};
  const sketch=rows.length ? sketchCase(layout,catalog.zones,catalog.frame) : emptySketch();
  if(!sketch) return invalid("The chosen rows cannot be redrawn together on the current footprint and aisles.");
  return {valid:true,components:parts,stalls:sketch.stalls.length,layout,sketch,matchedCase};
}

// Find contiguous runs that leave every selected stall and drive aisle in place. Only shorten the new row.
function shorterAdditions(catalog:CombinationCatalog, option:CombinationComponent, selected:CombinationComponent[]) {
  if(option.rows.length!==1 || option.stalls<2) return [];
  const runs:CombinationComponent[]=[];
  let start=0;
  const finish=(end:number) => {
    if(end<=start || end-start===option.stalls) return;
    const run=rowSlice(catalog,option,start,end-start);
    if(run) runs.push(run);
  };
  for(let i=0;i<option.stalls;i++) {
    const slot=sliceDrawnRow(option.rows[0],option.sketch,i,1);
    if(selected.some(p=>!compatible(p.sketch,slot.sketch))) {finish(i);start=i+1;}
  }
  finish(option.stalls);
  return runs;
}

export function combinationChoices(catalog:CombinationCatalog,ids:string[],base?:ParcelCase):CombinationChoice[] {
  const current=resolveCombination(catalog,ids,base);
  return catalog.areas.map(area=>{
    const blocked=(reason:string):CombinationChoice=>({area:area.area,state:"blocked",stalls:0,conflicts:[],reason});
    if(!current.valid || area.reason) return blocked(current.reason || area.reason);
    const included=current.components.find(p=>p.area===area.area);
    const others=current.components.filter(p=>p!==included);
    let addition:CombinationComponent|undefined;
    let swap:{part:CombinationComponent; removed:CombinationComponent[]; loss:number}|undefined;
    let issue="";
    function consider(part:CombinationComponent) {
      const conflict=scopeConflict(catalog,part,base);
      if(conflict) {issue ||= conflict; return;}
      const removed=others.filter(p=>!compatible(p.sketch,part.sketch) || donorRouteConflict(catalog,[p,part],base));
      const routeIssue=donorRouteConflict(catalog,[...others.filter(p=>!removed.includes(p)),part],base);
      if(routeIssue) {issue ||= routeIssue;return;}
      if(!removed.length) {
        if(!addition || part.stalls>addition.stalls || part.stalls===addition.stalls && addition.trial && !part.trial) addition=part;
        return;
      }
      const loss=removed.reduce((n,p)=>n+p.stalls,0);
      if(!swap || removed.length<swap.removed.length || removed.length===swap.removed.length &&
          (part.stalls-loss>swap.part.stalls-swap.loss || part.stalls-loss===swap.part.stalls-swap.loss && loss<swap.loss))
        swap={part,removed,loss};
    }
    for(const option of area.options) {
      if(addition && option.stalls<=addition.stalls) break;
      consider(option);
      if(!addition || option.stalls>addition.stalls) {
        for(const shorter of shorterAdditions(catalog,option,others)) consider(shorter);
      }
    }
    const reason=(p:CombinationComponent)=>p.trial ? "Conditional field-check trial. Verify pavement edges, curbs or landscaping, continuous vehicle access and the operating release." : "Uses a drawn row arrangement. Confirm access and the operating release.";
    if(included) {
      const choice:CombinationChoice={area:area.area,state:"included",stalls:included.stalls,conflicts:[],
        reason:reason(included),nextIds:others.map(p=>p.id)};
      if(addition && addition.stalls>included.stalls) choice.upgrade={stalls:addition.stalls,nextIds:[...others.map(p=>p.id),addition.id],reason:reason(addition)};
      return choice;
    }
    if(addition) return {area:area.area,state:"add",stalls:addition.stalls,conflicts:[],reason:reason(addition),nextIds:[...ids,addition.id]};
    if(swap) {
      const change=swap as {part:CombinationComponent;removed:CombinationComponent[];loss:number};
      return {area:area.area,state:"replace",stalls:change.part.stalls,conflicts:change.removed.map(p=>p.area),
        nextIds:[...others.filter(p=>!change.removed.includes(p)).map(p=>p.id),change.part.id],
        reason:"The proposed row conflicts with the stalls, aisle or filed approach for "+change.removed.map(p=>p.area).join(", ")+". "+reason(change.part)};
    }
    return blocked(issue || "The current arrangement leaves no compatible row and aisle.");
  });
}
