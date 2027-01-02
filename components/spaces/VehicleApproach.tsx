import type { RouteTrial } from "@/lib/spaces/assessmentLoad";
import { filedApproach } from "@/lib/spaces/layoutAnnotations";
import type { Point } from "@/lib/spaces/options";
import type { Sketch } from "@/lib/spaces/parcelLayout";

export const pathInk = "#0d3138";
export const pathColor = "#69f5d8";
export const conflictColor = "#ff9779";
export const parcelColor = "#ffdb54";

export type ApproachDetails = {
  route?: RouteTrial;
  parcel?: readonly Point[];
  pin?: number | null;
  onPin?: (index:number)=>void;
};

/** A branch is an independent trace. Never draw a connector to another path. */
export function approachLines(sketch?: Sketch | null, route?: RouteTrial) {
  const main = filedApproach(sketch);
  if (!main.length || !sketch) return [];
  const branches = (route?.branches ?? []).map(approach => filedApproach({...sketch, approach}));
  return [main, ...branches.filter(path => path.length)];
}

// Space arrows by distance along the projected path. Smooth turns can have
// hundreds of vertices without a single segment long enough for an arrow.
function directions(points: Point[], unit: number) {
  const lengths = points.slice(1).map(([x,y],i) => Math.hypot(x-points[i][0], y-points[i][1]));
  const total = lengths.reduce((sum,d) => sum+d, 0);
  if (!Number.isFinite(total) || unit<=0 || total<14*unit) return [];
  const spacing = total / Math.max(1, Math.round(total/(76*unit)));
  const arrows: {x:number; y:number; angle:number}[] = [];
  let next = spacing/2;
  for (const [i,length] of lengths.entries()) {
    if (!length) continue;
    const [x,y]=points[i], dx=points[i+1][0]-x, dy=points[i+1][1]-y;
    for (; next<length; next+=spacing) {
      arrows.push({x:x+dx*next/length, y:y+dy*next/length, angle:Math.atan2(dy,dx)*180/Math.PI});
    }
    next-=length;
  }
  return arrows;
}

/** The geographic map already paints its centerlines in the map style. */
export function VehicleApproach({lines,route,parcel,project,unit=1,map=false,guide=true}: ApproachDetails & {
  lines: Point[][]; project:(p:Point)=>Point; unit?:number; map?:boolean; guide?:boolean;
}) {
  const blocked=route?.status==="conflict", accent=blocked ? conflictColor : pathColor;
  const points=(line:Point[])=>line.map(p=>p.join(",")).join(" ");
  return <>
    {parcel && parcel.length>=3 && <polygon pointerEvents="none" points={points(parcel.map(project))}
      fill="none" stroke={parcelColor} strokeLinejoin="round" strokeWidth={2*unit}>
      <title>Approximate study parcel</title>
    </polygon>}
    {lines.length>0 && <g pointerEvents="none" data-testid="vehicle-approach" data-status={route?.status ?? "filed"}>
    <title>{blocked ? "Access conflict" : "Proposed vehicle approach"}</title>
    {route?.obstacles?.map((ring,i)=><polygon key={i} points={points(ring.map(project))}
      stroke={conflictColor} strokeWidth={unit} fill="#ea724f" fillOpacity={.35}/>)}
    {route?.band && <polygon points={points(route.band.map(project))}
      stroke={accent} strokeWidth={unit} fill={blocked ? "#ea724f" : "#078e77"} fillOpacity={.24}/>}
    {lines.map((line,index)=>{
      const path=line.map(project);
      return <g key={index}>
        {!map && <g fill="none" strokeLinejoin="round">
          <path d={"M"+points(path)} stroke={pathInk} strokeWidth={6*unit} aria-hidden="true"/>
          <polyline points={points(path)} stroke={accent} strokeWidth={3*unit} strokeDasharray={8*unit+" "+4*unit}/>
        </g>}
        {guide && index===0 && path.length>1 && <g data-testid="route-endpoints">
          <circle cx={path[0][0]} cy={path[0][1]} r={5*unit} stroke={pathInk} strokeWidth={2*unit} fill={accent}>
            <title>Start of proposed approach</title>
          </circle>
          <rect x={path[path.length-1][0]-5*unit} y={path[path.length-1][1]-5*unit} width={10*unit} height={10*unit}
            stroke={pathInk} strokeWidth={2*unit} fill={blocked ? conflictColor : "white"}>
            <title>{blocked ? "Blocked path" : "End of trace · Verify exit"}</title>
          </rect>
        </g>}
        {guide && directions(path,unit).map(({x,y,angle},i)=>
          <path key={i} d="M-7 -7 L8 0 L-7 7 L-4 0 Z" transform={"translate("+x+" "+y+") rotate("+angle+") scale("+unit+")"}
            fill={accent} stroke={pathInk} strokeWidth={1.6} strokeLinejoin="round">
            <title>Proposed approach direction</title>
          </path>)}
      </g>;
    })}
    </g>}
  </>;
}

/** Keep the letter tied to the same check in the inspector at every zoom. */
export function ApproachPins({route,pin,onPin,project,unit=1}: ApproachDetails & {
  project:(p:Point)=>Point; unit?:number;
}) {
  if (!route || !onPin) return null;
  const centers:Point[]=[];
  return <>{route.checks.map(({p,title},i)=>{
    const [ax,ay]=project(p);
    let x=ax, y=ay;
    // A short leader keeps checks at the same curb individually selectable.
    for (let step=0;step<24 && centers.some(([u,v])=>Math.hypot(x-u,y-v)<44*unit);step++) {
      const angle=step*Math.PI/4, offset=48*unit*(1+Math.floor(step/8));
      x=ax+Math.cos(angle)*offset;
      y=ay+Math.sin(angle)*offset;
    }
    centers.push([x,y]);
    const letter=String.fromCharCode(65+i), selected=pin===i;
    return <g key={i} role="button" tabIndex={0} data-approach-pin={i} aria-label={letter+" · "+title}
      aria-pressed={selected} style={{cursor:"pointer",pointerEvents:"all",touchAction:"manipulation"}}
      onMouseDown={e=>e.stopPropagation()} onTouchStart={e=>e.stopPropagation()}
      onClick={e=>{e.stopPropagation();onPin(i);}}
      onKeyDown={e=>{
        if (e.key==="Enter" || e.key===" ") {e.preventDefault();e.stopPropagation();onPin(i);}
      }}>
      <title>{title}</title>
      {(x!==ax || y!==ay) && <line x1={ax} y1={ay} x2={x} y2={y} stroke={pathInk} strokeWidth={2*unit} pointerEvents="none"/>}
      <circle cx={x} cy={y} r={22*unit} fill="transparent" />
      <circle cx={x} cy={y} r={(selected ? 16 : 13)*unit} stroke={pathInk} strokeWidth={2*unit} fill={selected ? pathColor : "white"}/>
      <text x={x} y={y} textAnchor="middle" dominantBaseline="central" fontFamily="system-ui, sans-serif" fontWeight={700}
        fontSize={13*unit} fill={pathInk}>{letter}</text>
    </g>;
  })}</>;
}
