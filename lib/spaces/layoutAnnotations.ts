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
  mode?: GuideMode;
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

export type GuideMode = "clean" | "annotated" | "engineering";

function shortName(name:string) {
  const compact=name.trim()
    .replace(/^(?:(?:east|west|north|south)(?:[- ]cent(?:er|re))?|central|middle|end|cent(?:er|re)) (?:opening|bay|door) (?:of|in) (?:the )?/i,"")
    .replace(/(?:self[- ]serve|wash) bank$/i,"bays")
    .replace(/bay building$/i,"bays");
  return compact.charAt(0).toUpperCase()+compact.slice(1);
}

// Use the actual curb corners, not the screen distance between labels. A zoom change
// must never join separated courts, opposite sides of a lane or unrelated uses.
function banks(sketch:GuideSketch, zones:Zone[], project:LayoutGuideInput["project"]) {
  let start=0;
  const rows=(sketch.guideRows ?? []).map((row,i)=>{
    const stalls=sketch.stalls.slice(start,start+row.count).map(r=>r.map(project));
    start+=row.count;
    const name=shortName(row.area);
    const kind=zones.find(z=>z.label===row.area)?.kind;
    const lane=sketch.aisles[i].map(project);
    return {row,i,name,kind,lane,stalls};
  });
  type Row=typeof rows[number];
  function adjacent(a:Row,b:Row) {
    if (a.name!==b.name || a.kind!==b.kind || a.row.angle!==b.row.angle ||
        !!a.row.sharedAisle!==!!b.row.sharedAisle || a.lane.length<4 || b.lane.length<4) return false;
    const near=(x:Row,y:Row)=>{
      const last=x.stalls.at(-1), first=y.stalls[0];
      if (!last || !first || last.length<4 || first.length<4) return false;
      const limit=Math.min(distance(last[0],last[1]),distance(first[0],first[1]))*.95;
      return distance(last[1],first[0])<=limit && distance(last[2],first[3])<=limit &&
        distance(x.lane[1],y.lane[0])<=limit && distance(x.lane[2],y.lane[3])<=limit;
    };
    return near(a,b) || near(b,a);
  }
  const groups:Row[][]=[];
  for (const row of rows) {
    const group=[row];
    for (let i=groups.length-1;i>=0;i--) {
      if (groups[i].some(r=>adjacent(row,r))) group.push(...groups.splice(i,1)[0]);
    }
    groups.push(group.sort((a,b)=>a.i-b.i));
  }
  return groups;
}

// Aisles are convex quadrilaterals. Test both sets of edge normals, so a
// tilted drive or two lanes that only touch keep their own warnings.
function commonPavement(a:Point[],b:Point[]) {
  const separated=(ring:Point[])=>ring.some(([x,y],i)=>{
    const [u,v]=ring[(i+1)%ring.length];
    const side=([px,py]:Point)=>(px-x)*(v-y)-(py-y)*(u-x);
    const left=a.map(side),right=b.map(side);
    return Math.max(...left)<=Math.min(...right) || Math.max(...right)<=Math.min(...left);
  });
  return a.length>=3 && b.length>=3 && !separated(a) && !separated(b);
}

/** Only annotate the active drawing. Never infer a route from a stall, gate or aisle. */
export function layoutAnnotations({ zones, active, sketch, project, viewport, unit=1, mode="engineering" }: LayoutGuideInput) {
  const route=filedApproach(sketch).map(project);
  const arrows:Arrow[]=[];
  const turns:Point[]=[];
  const labels:GuideLabel[]=[];
  const detailed=mode==="engineering";
  const groups=sketch ? banks(sketch,zones,project) : [];
  if (!detailed) for (const group of groups) {
    const points=group.flatMap(g=>g.stalls.flat());
    if (!points.length) continue;
    const name=group[0].name;
    const count=group.reduce((n,g)=>n+g.row.count,0);
    labels.push({kind:"area",anchor:center(points),title:group.map(g=>g.row.area+" · "+g.row.count).join(", "),
      text:(name.length>21 ? name.slice(0,20).trimEnd()+"…" : name)+" · "+count});
  }
  if (route.length && mode!=="clean") {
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
      if (detailed) labels.push({kind:"turn",anchor:b,title:"Verify turning clearance",text:"Check turn"});
    }
  }
  const bankLabels:GuideLabel[]=[];
  const areaLabels:GuideLabel[]=[];
  for (const zone of zones) {
    if (zone.points.length<3) continue;
    const clear=zone.kind==="clear";
    if (!detailed && (groups.some(g=>g.some(r=>r.row.area===zone.label)) ||
      (zone.label!==active && !(mode==="annotated" && clear)))) continue;
    const full=zoneLabel(zone,sketch);
    const text=full.length<=34 ? full : clear ? zone.label.slice(0,18)+"… · keep clear" : full.slice(0,32)+"…";
    const label:GuideLabel={kind:clear ? "clear" : "area",anchor:center(zone.points.map(project)),title:full,text};
    if (clear || zone.label===active) labels.push(label);
    else if (sketch?.guideRows?.some(row=>row.area===zone.label)) bankLabels.push(label);
    else areaLabels.push(label);
  }
  if (mode==="annotated") {
    const drives:Point[][][]=[];
    for (const group of groups) {
      if (!group[0].row.sharedAisle) continue;
      const lanes=group.map(g=>g.lane).filter(lane=>lane.length>=3);
      if (!lanes.length) continue;
      for (let i=drives.length-1;i>=0;i--) {
        if (drives[i].some(a=>lanes.some(b=>commonPavement(a,b)))) lanes.push(...drives.splice(i,1)[0]);
      }
      drives.push(lanes);
    }
    for (const drive of drives) labels.push({kind:"aisle",anchor:center(drive.flat()),
      title:"Verify shared access at peak demand",text:"Check shared access"});
  }
  if (detailed) for (const [i,aisle] of (sketch?.aisles ?? []).entries()) {
    const row=sketch?.guideRows?.[i];
    const joined=row?.sharedAisle && groups.find(g=>g.length>1 && g.some(r=>r.i===i));
    if (joined) {
      if (joined[0].i===i) labels.push({kind:"aisle",anchor:center(joined.flatMap(g=>g.lane)),
        title:joined.map(g=>g.row.area).join(", ")+" · modeled shared width",
        text:joined.map(g=>bank(g.i)).join("/") + aisleLabel(row,i).slice(bank(i).length)});
      continue;
    }
    if (aisle.length>=3) labels.push({kind:"aisle",anchor:center(aisle.map(project)),title:row ? row.area+" · "+row.angle+"° · modeled width" : "Maneuvering space",text:row?aisleLabel(row,i):"Drive aisle"});
  }
  labels.push(...bankLabels,...areaLabels);
  if (detailed) for (const [i,ring] of (sketch?.stalls ?? []).entries()) {
    const corners=ring.map(project);
    if (corners.length<3 || corners.some((p,j)=>distance(p,corners[(j+1)%corners.length])<13*unit)) continue;
    labels.push({kind:"stall",anchor:center(corners),title:"Modeled stall "+(i+1),text:String(i+1)});
  }

  // Collision checks use the same frame on the map and in the source SVG.
  const occupied:Box[]=[...route,...arrows.map(a=>a.center)].map(([x,y])=>({
    x:x-7*unit,y:y-7*unit,width:14*unit,height:14*unit,
  }));
  // Keep captions off the drawing. Numbers alone may sit inside a stall.
  const protectedBoxes=(sketch ? [...sketch.stalls,...sketch.aisles] : []).filter(r=>r.length>=3).map(r=>{
    const points=r.map(project), xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    const x=Math.min(...xs),y=Math.min(...ys);
    return {x:x-unit,y:y-unit,width:Math.max(...xs)-x+2*unit,height:Math.max(...ys)-y+2*unit};
  });
  for (let i=1;i<route.length;i++) {
    const a=route[i-1],b=route[i],steps=Math.min(128,Math.ceil(distance(a,b)/(10*unit)));
    for (let j=1;j<steps;j++) occupied.push({x:a[0]+(b[0]-a[0])*j/steps-5*unit,
      y:a[1]+(b[1]-a[1])*j/steps-5*unit,width:10*unit,height:10*unit});
  }
  const placed:(GuideLabel & Box)[]=[];
  const {x:left,y:top,width:vw,height:vh}=viewport;
  for (const label of labels) {
    const [x,y]=label.anchor;
    if (!finite(label.anchor) || x<left || x>left+vw || y<top || y>top+vh) continue;
    const stall=label.kind==="stall";
    const width=(stall ? Math.max(12,label.text.length*6+3) : label.text.length*6.65+14)*unit;
    const height=(stall ? 12 : 19)*unit;
    if (width>vw) continue;
    const candidates:Point[]=[[0,0]];
    if (!stall) for (let step=1;step<=4;step++) {
      const dy=step*(height+3*unit);
      candidates.push([0,-dy],[0,dy]);
      if (sketch) {
        const dx=width/2+step*23*unit;
        candidates.push([-dx,0],[dx,0]);
      }
    }
    // A zoomed-in row may fill most of the frame. Use the nearest free margin
    // around its footprint when the normal small offsets cannot clear it.
    if (!stall && protectedBoxes.length) {
      const gaps:Point[]=[];
      for (const b of protectedBoxes) {
        if (x>=b.x && x<=b.x+b.width) gaps.push([0,b.y-y-height/2-unit],[0,b.y+b.height-y+height/2+unit]);
        if (y>=b.y && y<=b.y+b.height) gaps.push([b.x-x-width/2-unit,0],[b.x+b.width-x+width/2+unit,0]);
      }
      candidates.push(...gaps.filter(([dx,dy])=>Math.hypot(dx,dy)<=160*unit)
        .sort(([a,b],[c,d])=>Math.hypot(a,b)-Math.hypot(c,d)));
    }
    for (const [dx,dy] of candidates) {
      const bx=Math.max(left,Math.min(left+vw-width,x-width/2+dx));
      const by=y-height/2+dy;
      if (by<top || by+height>top+vh) continue;
      const overlaps=(b:Box)=>bx<b.x+b.width && bx+width>b.x && by<b.y+b.height && by+height>b.y;
      if (occupied.some(overlaps) || (!stall && protectedBoxes.some(overlaps))) continue;
      const rect={x:bx,y:by,width,height};
      occupied.push(rect);
      placed.push({...label,...rect});
      break;
    }
  }
  return { route, arrows, turns, labels:placed };
}
