import type { Point, Zone } from "./options";
import type { RowSpec, Sketch } from "./parcelLayout";
import { AISLE_FT } from "./slots";

type GuideRow = Pick<RowSpec, "area"|"angle"|"count"|"sharedAisle">;
type GuideSketch = Sketch & { guideRows?: GuideRow[] };

/** Render-only row names. Never borrow a count from a different option. */
export function namedSketch(sketch: Sketch | null | undefined, rows?: GuideRow[]): GuideSketch | null {
  if (!sketch || !rows?.length || rows.length!==sketch.aisles.length ||
    rows.reduce((sum,r)=>sum+r.count,0)!==sketch.stalls.length) return sketch ?? null;
  return {...sketch,guideRows:rows};
}
const bank=(i:number)=>i<26?String.fromCharCode(65+i):String(i+1);
export function aisleLabel(row:GuideRow,index:number) {
  const feet=AISLE_FT[row.angle===90?"stalls_90":row.angle===60?"stalls_60":"stalls_45"];
  return bank(index)+" · "+feet+" ft "+(row.sharedAisle?"shared ":"")+"aisle";
}
export function zoneLabel(zone:Zone,sketch?:GuideSketch|null) {
  const label=zone.label.trim();
  if (zone.kind==="clear") return /keep[ -]clear/i.test(label) ? label : label+" · keep clear";
  const rows=(sketch?.guideRows ?? []).flatMap((r,i)=>r.area===zone.label?[bank(i)+" · "+r.count]:[]);
  return rows.length ? rows.join(" / ")+" · "+label : label;
}

type GuideKind = "approach" | "turn" | "clear" | "area" | "aisle" | "stall";
type GuideLabel = { kind: GuideKind; anchor: Point; title: string; text: string };
type Arrow = { center: Point; degrees: number };
type Box = { x: number; y: number; width: number; height: number };
export type LayoutGuideInput = {
  zones: Zone[];
  active?: string;
  sketch?: GuideSketch | null;
  project: (point: Point) => Point;
  viewport: Box;
  unit?: number;
};

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const center = (points: Point[]): Point => points.reduce<Point>(
  ([x,y],[u,v]) => [x+u/points.length,y+v/points.length], [0,0],
);
const finite = ([x,y]:Point) => Number.isFinite(x) && Number.isFinite(y);

export function filedApproach(sketch?: Sketch | null) {
  const route=sketch?.approach;
  if (!route || route.length<2 || !route.every(finite)) return [];
  const distinct=route.filter((point,i)=>!i || distance(point,route[i-1])>0);
  return distinct.length<2 ? [] : distinct;
}

/** Only annotate the active drawing. Never infer a route from a stall, gate or aisle. */
export function layoutAnnotations({ zones, active, sketch, project, viewport, unit=1 }: LayoutGuideInput) {
  const route=filedApproach(sketch).map(project);
  const arrows:Arrow[]=[];
  const turns:Point[]=[];
  const labels:GuideLabel[]=[];
  if (route.length) {
    labels.push({kind:"approach",anchor:route[0],title:"Start of proposed approach",text:"Proposed entry"});
    labels.push({kind:"approach",anchor:route[route.length-1],title:"Last traced point. Verify the return and exit.",text:"Check return"});
    for (let i=1; i<route.length; i++) {
      const a=route[i-1], b=route[i], c=route[i+1];
      const bearing=Math.atan2(b[1]-a[1],b[0]-a[0]);
      const length=distance(a,b);
      if (length>=18*unit) arrows.push({ center:center([a,b]), degrees:bearing*180/Math.PI });
      // A change in bearing is a check point, not a verified turn radius.
      if (!c || Math.min(length,distance(b,c))<6*unit) continue;
      const next=Math.atan2(c[1]-b[1],c[0]-b[0]);
      if (Math.cos(next-bearing)>Math.cos(Math.PI/9)) continue;
      turns.push(b);
      labels.push({kind:"turn",anchor:b,title:"Verify turning clearance",text:"Check turn"});
    }
  }
  const areaLabels:GuideLabel[]=[];
  for (const zone of zones) {
    if (zone.points.length<3) continue;
    const clear=zone.kind==="clear";
    const full=zoneLabel(zone,sketch);
    const text=full.length<=34 ? full : clear ? zone.label.slice(0,18)+"… · keep clear" : full.slice(0,32)+"…";
    const label:GuideLabel={kind:clear ? "clear" : "area",anchor:center(zone.points.map(project)),title:full,text};
    if (clear || zone.label===active || sketch?.guideRows?.some(row=>row.area===zone.label)) labels.push(label);
    else areaLabels.push(label);
  }
  for (const [i,aisle] of (sketch?.aisles ?? []).entries()) {
    const row=sketch?.guideRows?.[i];
    if (aisle.length>=3) labels.push({kind:"aisle",anchor:center(aisle.map(project)),title:row ? row.area+" · "+row.angle+"° · modeled width" : "Maneuvering space",text:row?aisleLabel(row,i):"Drive aisle"});
  }
  labels.push(...areaLabels);
  for (const [i,ring] of (sketch?.stalls ?? []).entries()) {
    const corners=ring.map(project);
    if (corners.length<3 || corners.some((p,j)=>distance(p,corners[(j+1)%corners.length])<13*unit)) continue;
    labels.push({kind:"stall",anchor:center(corners),title:"Modeled stall "+(i+1),text:String(i+1)});
  }

  // Collision checks use the same frame on the map and in the source SVG.
  const occupied:Box[]=[...route,...arrows.map(a=>a.center)].map(([x,y])=>({
    x:x-7*unit,y:y-7*unit,width:14*unit,height:14*unit,
  }));
  const placed:(GuideLabel & Box)[]=[];
  const {x:left,y:top,width:vw,height:vh}=viewport;
  for (const label of labels) {
    const [x,y]=label.anchor;
    if (!finite(label.anchor) || x<left || x>left+vw || y<top || y>top+vh) continue;
    const stall=label.kind==="stall";
    const width=(stall ? Math.max(12,label.text.length*6+3) : label.text.length*6.65+14)*unit;
    const height=(stall ? 12 : 19)*unit;
    if (width>vw) continue;
    for (const offset of stall ? [0] : [0,-1,1,-2,2,-3,3,-4,4]) {
      const bx=Math.max(left,Math.min(left+vw-width,x-width/2));
      const by=y-height/2+offset*(height+3*unit);
      if (by<top || by+height>top+vh) continue;
      if (occupied.some(b=>bx<b.x+b.width && bx+width>b.x && by<b.y+b.height && by+height>b.y)) continue;
      const rect={x:bx,y:by,width,height};
      occupied.push(rect);
      placed.push({...label,...rect});
      break;
    }
  }
  return { route, arrows, turns, labels:placed };
}
