import { isExcludedSite } from "../alerts/excluded";
import { inMapArea, milesBetween } from "../geoFilter";
import type { LocationPoint } from "./location";

type Coordinates=[number,number];
type GridKind="substation"|"line";
export type LocalGrid = {
  status:"mapped"|"no-local-features"|"unavailable";
  searchedMetres:number;
  features:{kind:GridKind;metres:number}[];
  snapshotAt:string|null;
  sourceUrl:string;
};

function coordinates(raw:unknown):raw is Coordinates {
  return Array.isArray(raw) && raw.length>=2 && Number.isFinite(raw[0]) && Number.isFinite(raw[1]) &&
    Math.abs(raw[0])<=180 && Math.abs(raw[1])<=90;
}
function line(raw:unknown):raw is Coordinates[] {
  return Array.isArray(raw) && raw.length>=2 && raw.every(coordinates);
}
function distanceToLine(path:Coordinates[],pin:LocationPoint) {
  // Project short segments onto the plane tangent at the property. Distance
  // to an interior segment can be much smaller than distance to its vertices.
  const lonScale=111320*Math.cos(pin.latitude*Math.PI/180);
  let nearest=Infinity;
  for(let i=1;i<path.length;i++) {
    const a=path[i-1], b=path[i];
    if (Math.abs(b[0]-a[0])>180) continue;
    const x=(a[0]-pin.longitude)*lonScale, y=(a[1]-pin.latitude)*110540;
    const dx=(b[0]-a[0])*lonScale, dy=(b[1]-a[1])*110540;
    const length=dx*dx+dy*dy;
    const t=length ? Math.max(0,Math.min(1,-(x*dx+y*dy)/length)) : 0;
    nearest=Math.min(nearest,Math.hypot(x+t*dx,y+t*dy));
  }
  return nearest;
}
function distanceToGeometry(geometry:{type?:string;coordinates?:unknown},point:LocationPoint):number {
  const raw=geometry.coordinates;
  if (geometry.type==="Point" && coordinates(raw)) return milesBetween(point.longitude,point.latitude,raw[0],raw[1])*1609.344;
  if (geometry.type==="LineString" && line(raw)) return distanceToLine(raw,point);
  if (geometry.type==="Polygon" && Array.isArray(raw) && raw.length && raw.every(ring=>line(ring) &&
      ring.length>=4 && ring[0][0]===ring.at(-1)![0] && ring[0][1]===ring.at(-1)![1])) {
    const rings=raw as Coordinates[][];
    const inside=(points:Coordinates[])=>inMapArea(point.longitude,point.latitude,{kind:"polygon",points});
    if (inside(rings[0]) && !rings.slice(1).some(inside)) return 0;
    return Math.min(...rings.map(ring=>distanceToLine(ring,point)));
  }
  return Infinity;
}

/** Grid snapshots are a partial OSM layer originally sampled around individual
 * submissions. Report selected nearest geometry, without transferring deal/site
 * labels, a neighbor's measured distances, available kW or routing claims. */
export function nearbyGrid(point:LocationPoint,raw:unknown,snapshotAt:string|null):LocalGrid {
  const result:LocalGrid={status:"unavailable",searchedMetres:4000,features:[],snapshotAt,sourceUrl:"https://www.openstreetmap.org/copyright"};
  if (!raw || typeof raw!=="object" || !("features" in raw) || !Array.isArray(raw.features)) return result;
  const nearest=new Map<GridKind,number>();
  for(const feature of raw.features) {
    const p=feature?.properties, g=feature?.geometry;
    if (!p || !g || p.label_only || p.quarantine || isExcludedSite(p.deal_id) || isExcludedSite(p.site_id)) continue;
    if (p.kind!=="substation" && p.kind!=="line") continue;
    const metres=distanceToGeometry(g,point);
    if(metres<=result.searchedMetres && metres < (nearest.get(p.kind) ?? Infinity)) nearest.set(p.kind,metres);
  }
  for (const kind of ["substation","line"] as const) {
    const metres=nearest.get(kind);
    if(metres!==undefined) result.features.push({kind,metres:Math.round(metres)});
  }
  result.status=result.features.length ? "mapped" : "no-local-features";
  return result;
}
