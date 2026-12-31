import type { Point, Zone } from "./options";
import type { Sketch } from "./parcelLayout";

type GuideKind = "approach" | "turn" | "clear" | "area" | "aisle" | "stall";
type GuideLabel = { kind: GuideKind; anchor: Point; title: string; text: string };
type Arrow = { center: Point; degrees: number };
type Box = { x: number; y: number; width: number; height: number };
export type LayoutGuideInput = {
  zones: Zone[];
  active?: string;
  sketch?: Sketch | null;
  project: (point: Point) => Point;
  viewport: Box;
  unit?: number;
};

const distance = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1]);
const center = (points: Point[]): Point => points.reduce<Point>(
  ([x,y],[u,v]) => [x+u/points.length,y+v/points.length], [0,0],
);
const finite = ([x,y]:Point) => Number.isFinite(x) && Number.isFinite(y);

function protectedArea(label:string) {
  if (/\b(queue|stacking)\b/i.test(label)) return "Queue · keep clear";
  if (/\bexit\b/i.test(label)) return "Exit · keep clear";
  if (/\b(entrance|entry)\b/i.test(label)) return "Entry · keep clear";
  if (/\bbypass\b/i.test(label)) return "Bypass · keep clear";
  return "Keep clear";
}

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
    const short=zone.label.length>23 ? zone.label.slice(0,22).trimEnd()+"…" : zone.label;
    const text=clear ? protectedArea(zone.label) : short;
    const label:GuideLabel={kind:clear ? "clear" : "area",anchor:center(zone.points.map(project)),title:zone.label,text};
    if (clear || zone.label===active) labels.push(label);
    else areaLabels.push(label);
  }
  for (const aisle of sketch?.aisles ?? []) {
    if (aisle.length>=3) labels.push({kind:"aisle",anchor:center(aisle.map(project)),title:"Maneuvering space",text:"Drive aisle"});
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
    for (const offset of stall ? [0] : [0,-1,1,-2,2]) {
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
