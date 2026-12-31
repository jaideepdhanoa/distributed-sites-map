import { z } from "zod";
import { browserDecisionViewSetKey, browserViewKey, type BrowserGroundReview } from "./browserGround";
import { photoFields } from "./photoFields";
import { usableOutline, type Assessment, type Zone } from "./options";

// An inspection area may be an entrance, exclusion or a working row. It never
// supplies geometry, dimensions, release rights or inputs to the cost model.
const register=z.array(z.object({
  id:z.string().regex(/^area-[a-f0-9]{16}$/),label:z.string().trim().min(1).max(240),
  kind:z.enum(["Access","Parking","Vacuum","Working area","Open ground","Boundary","Frontage","Equipment"]),
  sightings:z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(500),
}).strict()).max(500);
export type InspectionArea={id:string;label:string;kind:string;keys:string[]};

export function inspectionAreas(source:unknown, review:BrowserGroundReview|null):InspectionArea[] {
  if (review?.status!=="inspected" || !source) return [];
  const result=register.safeParse(source);
  if (!result.success) return [];
  const ids=new Set<string>(), assigned=new Set<string>();
  const cameras=new Map<string,string>(), unique=new Set<string>();
  for (const view of review.views) {
    const key=browserViewKey(view);
    if (unique.has(key)) return [];
    unique.add(key);
    cameras.set(browserDecisionViewSetKey([view]),key);
  }
  const areas:InspectionArea[]=[];
  for (const {sightings,...area} of result.data) {
    if (ids.has(area.id)) return [];
    ids.add(area.id);
    const keys:string[]=[];
    for (const hash of sightings) {
      if (assigned.has(hash)) return [];
      assigned.add(hash);
      const key=cameras.get(hash);
      if (key) keys.push(key);
    }
    if (keys.length) areas.push({...area,keys});
  }
  return areas;
}

// Recover historical references for display only. A reused label or a nearby
// camera cannot carry a link forward after the drawing or a field edit changes.
export function inspectionIndex(areas:InspectionArea[],review:BrowserGroundReview|null,
    row:Assessment|undefined,zones:Zone[],current:boolean,linked:Set<string>) {
  const seen=new Set(areas.flatMap(a=>a.keys));
  const references:Record<string,string[]>=Object.create(null);
  const outlines=new Set(linked);
  const views=review?.status==="inspected" ? review.views.map(browserViewKey) : [];
  if (row && current && row.status==="reviewed" && row.image && row.image.kind!=="site-photo") {
    const fields=photoFields(row,zones);
    for (const {binding,viewKey} of review?.decisionFindings ?? []) {
      if (!binding || binding.layoutRevision!==row.revision || views.filter(v=>v===viewKey).length!==1) continue;
      const matches=fields.filter(f=>f.id===binding.footprint);
      if (matches.length!==1 || matches[0].route) continue;
      const zone=matches[0].zone, id=zone.id || zone.label;
      if (!usableOutline(zone.points) || zones.filter(z=>(z.id || z.label)===id).length!==1) continue;
      const keys=references[id]??=[];
      if (!keys.includes(viewKey)) keys.push(viewKey);
      outlines.add(viewKey);
    }
  }
  return {areas,references,withoutDrawing:views.filter(k=>!outlines.has(k)),
    unassigned:views.filter(k=>!seen.has(k) && !outlines.has(k)),
    referenceOnly:views.filter(k=>outlines.has(k) && !linked.has(k))};
}