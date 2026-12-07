import clip from "polygon-clipping";
import { z } from "zod";
import { compatible } from "../spaces/parcelLayout";
import type { Point } from "../spaces/options";
import type { AssessmentUse } from "./useAssessment";

const text = z.string().trim().min(1).max(600).refine(value=>!value.includes("\0"));
const coordinate = z.number().int().min(-1_000_000).max(1_000_000);
const length = z.number().int().positive().max(100_000);
const point = z.tuple([coordinate, coordinate]);
const turn = (a:Point,b:Point,c:Point) => (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
function onSegment(a:Point,b:Point,p:Point) {
  return turn(a,b,p)===0 && [0,1].every(i=>Math.min(a[i],b[i])<=p[i] && p[i]<=Math.max(a[i],b[i]));
}
function crosses(a:Point,b:Point,c:Point,d:Point) {
  return onSegment(a,b,c)||onSegment(a,b,d)||onSegment(c,d,a)||onSegment(c,d,b)||
    Math.sign(turn(a,b,c))*Math.sign(turn(a,b,d))<0 && Math.sign(turn(c,d,a))*Math.sign(turn(c,d,b))<0;
}
function simpleRing(ring:Point[]) {
  const n=ring.length;
  if (new Set(ring.map(p=>p.join(","))).size!==n) return false;
  for(let i=0;i<n;i++) {
    const a=ring[i],b=ring[(i+1)%n],c=ring[(i+2)%n];
    if(onSegment(a,b,c)||onSegment(b,c,a)) return false;
    for(let j=i+2;j<n;j++) if((j+1)%n!==i && crosses(a,b,ring[j],ring[(j+1)%n])) return false;
  }
  return ring.some((p,i)=>turn(ring[0],p,ring[(i+1)%n])!==0);
}
const polygon=z.array(point).min(3).max(32).refine(simpleRing,"Trace a simple polygon without repeated corners.");
const check=z.strictObject({status:z.enum(["documented","unresolved","unavailable"]),detail:text});
const row=z.strictObject({
  label:text,use:z.enum(["parking","service","charging"]),origin:point,direction:z.enum(["east","west","north","south"]),
  side:z.enum(["left","right"]),positions:z.number().int().min(1).max(160),pitchCm:length,depthCm:length,aisleCm:length,
  connector:polygon.optional(),sweptPath:check.optional(),rights:check,operationalFit:check,kwPerPosition:z.number().positive().max(10000).optional(),
});
export const depotLayout=z.strictObject({
  jobId:z.uuid(),resultId:z.uuid(),page:z.number().int().min(1).max(5000),
  basis:z.enum(["measured-survey","dimensioned-plan","illustrative"]),scaleBasis:text,vehicle:text,operatingPeriod:text,
  vehicleEnvelope:z.strictObject({widthCm:length,lengthCm:length,minPassageCm:length}).refine(v=>v.minPassageCm>=v.widthCm).optional(),
  footprint:polygon,protected:z.array(z.strictObject({label:text,polygon})).max(24),gate:polygon.optional(),
  netChargingSupply:z.strictObject({kw:z.number().min(0).max(1_000_000),evidence:text}).optional(),
  control:check,circulation:check,retainedOperations:check,rows:z.array(row).min(1).max(16),
}).refine(p=>new Set(p.rows.map(r=>r.label)).size===p.rows.length && p.rows.reduce((sum,r)=>sum+r.positions,0)<=240,"Use distinct row names and at most 240 proposed positions per scenario.");
export type DepotLayout=z.infer<typeof depotLayout>;
type Row=DepotLayout["rows"][number];
type Outcome="supported"|"conditional"|"excluded";
type Slot={outline:Point[];outcome:Outcome};
const disjoint=(a:Point[],b:Point[])=>[0,1].some(i=>Math.max(...a.map(p=>p[i]))<Math.min(...b.map(p=>p[i])) || Math.max(...b.map(p=>p[i]))<Math.min(...a.map(p=>p[i])));
const overlaps=(a:Point[],b:Point[])=>!disjoint(a,b) && clip.intersection([a],[b]).length>0;
const inside=(a:Point[],boundary:Point[])=>!clip.difference([a],[boundary]).length;
// A single corner cannot be driven through. Shared access must join along a segment or area.
function sharedEdge(a:Point[],b:Point[]) {
  let longest=0;
  for(const [i,p] of a.entries()) for(const [j,q] of b.entries()) {
    const r=a[(i+1)%a.length],s=b[(j+1)%b.length];
    if(turn(p,r,q)!==0 || turn(p,r,s)!==0) continue;
    const dx=r[0]-p[0],dy=r[1]-p[1],length=Math.hypot(dx,dy);
    const along=(v:Point)=>((v[0]-p[0])*dx+(v[1]-p[1])*dy)/length;
    const c=along(q),d=along(s);
    longest=Math.max(longest,Math.min(length,Math.max(c,d))-Math.max(0,Math.min(c,d)));
  }
  return longest;
}
function connected(a:Point[],b:Point[]) {
  return !disjoint(a,b) && (overlaps(a,b) || sharedEdge(a,b)>0);
}
// For aligned rectangular corridors the join must admit the design width. More complex
// swept paths retain their reviewed notes and stay conditional until a width check is modeled.
function rectangularJoin(a:Point[],b:Point[],minimum:number):boolean|null {
  function bounds(shape:Point[]) {
    if(shape.length!==4 || !shape.every((p,i)=>p[0]===shape[(i+1)%4][0] || p[1]===shape[(i+1)%4][1])) return null;
    const xs=shape.map(p=>p[0]),ys=shape.map(p=>p[1]);
    return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
  }
  const p=bounds(a),q=bounds(b);
  if(!p || !q) return null;
  const x=Math.min(p[2],q[2])-Math.max(p[0],q[0]),y=Math.min(p[3],q[3])-Math.max(p[1],q[1]);
  return [p,q].every(r=>Math.min(r[2]-r[0],r[3]-r[1])>=minimum) && Math.min(x,y)>=0 && Math.max(x,y)>=minimum;
}
function draw(row:Row) {
  const [dx,dy]={east:[1,0],west:[-1,0],north:[0,-1],south:[0,1]}[row.direction];
  const side=row.side==="left"?1:-1;
  const at=(along:number,depth:number):Point=>[row.origin[0]+dx*along+dy*depth*side,row.origin[1]+dy*along-dx*depth*side];
  const rect=(start:number,end:number,depth:number)=>[at(start,0),at(end,0),at(end,depth),at(start,depth)];
  return {stalls:Array.from({length:row.positions},(_,i)=>rect(i*row.pitchCm,(i+1)*row.pitchCm,row.depthCm)),
    aisles:[rect(0,row.positions*row.pitchCm,-row.aisleCm),...(row.connector?[row.connector]:[])]};
}
export function reviewDepotLayout(plan:DepotLayout) {
  const sketches=plan.rows.map(draw);
  const blocked=(shape:Point[])=>!inside(shape,plan.footprint)||plan.protected.some(p=>overlaps(shape,p.polygon));
  const chargingRows=plan.rows.filter(row=>row.use==="charging");
  const chargingDemand=chargingRows.every(row=>row.kwPerPosition!==undefined)
    ? chargingRows.reduce((sum,row)=>sum+row.kwPerPosition!*row.positions,0) : null;
  const rows=plan.rows.map((row,index)=>{
    const sketch=sketches[index],aisle=sketch.aisles[0];
    const reasons=new Set<string>();
    const checks=[plan.control,plan.circulation,plan.retainedOperations,row.rights,row.operationalFit,...(row.sweptPath?[row.sweptPath]:[])];
    for(const c of checks) if(c.status!=="documented") reasons.add(c.detail);
    let excluded=checks.some(c=>c.status==="unavailable");
    let conditional=checks.some(c=>c.status==="unresolved") || plan.basis==="illustrative";
    if(!row.sweptPath) {
      conditional=true;reasons.add("Verify a vehicle-specific swept path through entry, maneuver, working position and exit.");
    }
    const envelope=plan.vehicleEnvelope;
    if(!envelope) {
      conditional=true;reasons.add("Measure the vehicle envelope and the required clear passage width.");
    } else if(row.pitchCm<envelope.widthCm || row.depthCm<envelope.lengthCm || row.aisleCm<envelope.minPassageCm) {
      excluded=true;reasons.add("The proposed position or aisle is smaller than the design vehicle requirement.");
    }
    if(row.use==="charging") {
      if(chargingDemand===null || !plan.netChargingSupply) {
        conditional=true;reasons.add("Obtain the coincident charger load and committed supply after service and existing users.");
      } else if(chargingDemand>plan.netChargingSupply.kw) {
        excluded=true;reasons.add("The simultaneous charging load exceeds the documented net supply for this mix.");
      }
    }
    if(plan.basis==="illustrative") reasons.add("Verify the plan scale and the proposed position dimensions by measurement.");
    if(sketch.aisles.some(blocked)) {excluded=true;reasons.add("The aisle or approach leaves the study footprint or crosses a protected area.");}
    if(!plan.gate || !row.connector) {conditional=true;reasons.add("Trace the continuous approach between the site gate and the row aisle.");}
    else if(blocked(plan.gate)||!connected(plan.gate,row.connector)||!connected(row.connector,aisle)) {
      excluded=true;reasons.add("The drawn gate and route do not provide a continuous clear approach to this aisle.");
    }
    else if(envelope) {
      const mouth=sharedEdge(plan.gate,plan.footprint);
      if(mouth===0) {conditional=true;reasons.add("Trace the connection from the site perimeter to the gate, including any setback.");}
      else if(mouth<envelope.minPassageCm) {excluded=true;reasons.add("The gate opening at the site perimeter is narrower than the required clear passage.");}
      const joins=[rectangularJoin(plan.gate,row.connector,envelope.minPassageCm),rectangularJoin(row.connector,aisle,envelope.minPassageCm)];
      if(joins.includes(false)) {excluded=true;reasons.add("The gate or approach junction is too narrow for the design vehicle.");}
      if(joins.includes(null)) {conditional=true;reasons.add("Check the clear width through the non-rectangular approach on a measured swept path.");}
    }
    // All rows describe concurrent operations. Where positions conflict with another row's route,
    // withhold both the position and the route it obstructs. An alternative mix needs its own review.
    if(sketches.some((other,j)=>j!==index && !compatible({stalls:[],aisles:sketch.aisles},{stalls:other.stalls,aisles:[]}))) {
      excluded=true;reasons.add("Another proposed position blocks this row’s aisle or approach.");
    }
    const slots:Slot[]=sketch.stalls.map(outline=>{
      const obstructed=blocked(outline)||!!plan.gate && overlaps(outline,plan.gate)||
        !!row.connector && overlaps(outline,row.connector)||sketches.some((other,j)=>j!==index && !compatible({stalls:[outline],aisles:[]},other));
      if(obstructed) reasons.add("A proposed position falls outside the footprint or conflicts with a protected area, position or vehicle route.");
      return {outline,outcome:excluded||obstructed?"excluded":conditional?"conditional":"supported"};
    });
    return {label:row.label,use:row.use,aisle,connector:row.connector,rights:row.rights,operationalFit:row.operationalFit,
      pitchCm:row.pitchCm,depthCm:row.depthCm,aisleCm:row.aisleCm,slots,reasons:[...reasons]};
  });
  const counts=(use:AssessmentUse)=>{
    const slots=rows.filter(row=>row.use===use).flatMap(row=>row.slots);
    return slots.length?{supported:slots.filter(s=>s.outcome==="supported").length,conditional:slots.filter(s=>s.outcome==="conditional").length,excluded:slots.filter(s=>s.outcome==="excluded").length}:null;
  };
  return {rows,counts:{parking:counts("parking"),service:counts("service"),charging:counts("charging")}};
}
