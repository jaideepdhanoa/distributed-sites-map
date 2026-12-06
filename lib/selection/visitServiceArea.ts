import { coveredAreaDiagram, localBoundaryDiagram, type FleetAreaDiagram } from "./fleetAreaDiagram";
import { areaLabel } from "../areas";
import { milesBetween } from "../geoFilter";
import type { GeoFeature } from "../types";

type Coordinate = [number, number];
type Polygon = Coordinate[][];
export type VisitGeometryLayer = { features: readonly GeoFeature[] };
type Pin = {geometry?: {type?: string; coordinates?: unknown} | null; properties?: {
  deal_id?: unknown; site_id?: unknown; coord_status?: unknown; address?: unknown; name?: unknown; apn?: unknown; parcel_match?: unknown;
} | null};
export type VisitAreaMeasurement = {
  serviceArea: "inside" | "near_0_5" | "near_5_10" | "outside";
  serviceAreaDistanceMi: number;
  serviceAreaPolygon: string;
};

// These are the current fleet areas in the map catalog. Miami's R-099
// acquisition envelope and the later Las Vegas rings are separate layers.
const currentLayer: Record<string,string> = {PHX:"phx-service", LAS:"las-100", MIA:"mia-current"};
const degreesToMiles = 3958.8 * Math.PI / 180;
const epsilon = 1e-11;

function coordinate(value: unknown): value is Coordinate {
  return Array.isArray(value) && value.length >= 2 && Number.isFinite(value[0]) && Number.isFinite(value[1])
    && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
}

function ring(value: unknown): value is Coordinate[] {
  if (!Array.isArray(value) || value.length < 4 || !value.every(coordinate)) return false;
  const [x, y] = value[0], last = value[value.length - 1];
  if (last[0] !== x || last[1] !== y) return false;
  let area = 0;
  for (let i=1; i<value.length; i++) {
    const [ax, ay] = value[i-1], [bx, by] = value[i];
    area += (ax - x) * (by - y) - (ay - y) * (bx - x);
  }
  return Math.abs(area) > Number.EPSILON;
}

function polygon(value: unknown): value is Polygon {
  return Array.isArray(value) && value.length > 0 && value.every(ring);
}

function polygons(geometry: GeoFeature["geometry"]): Polygon[] | undefined {
  if (geometry?.type === "Polygon" && polygon(geometry.coordinates)) return [geometry.coordinates];
  if (geometry?.type === "MultiPolygon" && Array.isArray(geometry.coordinates)
    && geometry.coordinates.length && geometry.coordinates.every(polygon)) return geometry.coordinates;
}

function ringPosition([x, y]: Coordinate, vertices: Coordinate[]) {
  let inside = false;
  for (let i=1; i<vertices.length; i++) {
    const [ax, ay] = vertices[i-1], [bx, by] = vertices[i];
    if (x >= Math.min(ax,bx) - epsilon && x <= Math.max(ax,bx) + epsilon &&
        y >= Math.min(ay,by) - epsilon && y <= Math.max(ay,by) + epsilon &&
        Math.abs((x-ax)*(by-ay)-(y-ay)*(bx-ax)) <= epsilon * Math.hypot(bx-ax,by-ay)) return "boundary";
    if ((ay > y) !== (by > y) && x < ax + (bx-ax)*(y-ay)/(by-ay)) inside = !inside;
  }
  return inside ? "inside" : "outside";
}

function polygonPosition(point: Coordinate, [outer, ...holes]: Polygon) {
  const shell = ringPosition(point, outer);
  if (shell !== "inside") return shell;
  let onHoleEdge = false;
  for (const hole of holes) {
    const position = ringPosition(point, hole);
    if (position === "inside") return "outside";
    if (position === "boundary") onHoleEdge = true;
  }
  return onHoleEdge ? "boundary" : "inside";
}

function covers(point: Coordinate, shape: Polygon) {
  return polygonPosition(point, shape) !== "outside";
}

/** Classify exact ring edges separately so a pin on a shared lot line is never assigned to one parcel. */
export function positionInMappedPolygon(geometry: GeoFeature["geometry"], point: Coordinate) {
  if (!coordinate(point)) return;
  const shapes = polygons(geometry);
  if (!shapes) return;
  const positions = shapes.map(shape => polygonPosition(point, shape));
  if (positions.includes("inside")) return "inside";
  return positions.includes("boundary") ? "boundary" : "outside";
}

// Minimize spherical miles to the linear lon/lat segment defined by GeoJSON.
// Short edges far from the pin are skipped using the triangle inequality.
type NearestEdge = { point:Coordinate; ring:Coordinate[]; index:number };
function distanceToArea(point: Coordinate, shapes: Polygon[], update?: (edge:NearestEdge)=>void) {
  let best = Infinity;
  for (const shape of shapes) for (const boundary of shape) {
    let startMiles = milesBetween(point[0],point[1],boundary[0][0],boundary[0][1]);
    for (let i=1; i<boundary.length; i++) {
      const [x,y] = boundary[i-1], [bx,by] = boundary[i], dx=bx-x, dy=by-y;
      const endMiles = milesBetween(point[0],point[1],bx,by);
      if (startMiles < best) {
        best = startMiles;
        update?.({point:boundary[i-1],ring:boundary,index:i});
      }
      if (endMiles < best) {
        best = endMiles;
        update?.({point:boundary[i],ring:boundary,index:i});
      }
      const pathBound = degreesToMiles * (Math.abs(dx)+Math.abs(dy));
      const lowerBound = Math.max(startMiles,endMiles) - pathBound;
      startMiles = endMiles;
      if (lowerBound >= best) continue;
      const at = (t:number) => milesBetween(point[0],point[1],x+t*dx,y+t*dy);
      let lo=0, hi=1;
      for (let step=0; step<38; step++) {
        const third=(hi-lo)/3;
        if (at(lo+third) <= at(hi-third)) hi-=third;
        else lo+=third;
      }
      const t=(lo+hi)/2, distance=at(t);
      if (distance<best) {
        best=distance;
        update?.({point:[x+t*dx,y+t*dy],ring:boundary,index:i});
      }
    }
  }
  return best;
}

function normalizedApn(value: unknown) {
  if (typeof value !== "string" || !/^[\da-z]+(?:[.\s-]+[\da-z]+)*$/i.test(value.trim())) return "";
  const key=value.replace(/[^a-z0-9]/gi,"").toUpperCase();
  return /\d/.test(key) ? key : "";
}

function reliablePoint(feature: Pin | undefined, city:string, parcels?: VisitGeometryLayer): Coordinate | undefined {
  const coordinates = feature?.geometry?.coordinates;
  if (feature?.geometry?.type !== "Point" || !coordinate(coordinates) || (!coordinates[0] && !coordinates[1])) return;
  const props = feature.properties;
  const status = String(props?.coord_status ?? "").trim().toLowerCase();
  if (!status || /centroid|unverified|unknown|approximate|failed|unlocated|city only/.test(status) ||
    /address (?:to come|after nda|(?:is )?(?:withheld|unknown|undisclosed|unconfirmed))|(?:withheld|undisclosed) (?:street )?address/i.test([props?.address,props?.name].join(" "))) return;
  if (["verified", "parcel point"].includes(status)) return coordinates;
  const listing = status === "listing" || status === "from listing";
  if (listing && /\b\d{1,7}[a-z]?\s+[a-z]/i.test(String(props?.address ?? ""))) return coordinates;
  if (!listing && !["geocoded", "linked site", "known"].includes(status)) return;
  // A generic geocoder status carries no precision. A county parcel obtained
  // by querying this very pin is circular evidence; require the APN match.
  const id=props?.deal_id || props?.site_id, apn=normalizedApn(props?.apn);
  if (id && apn && props?.parcel_match === "parcel number" && parcels?.features.some(f=>f.properties?.site_id === id && f.properties.city === city &&
      normalizedApn(f.properties.county_apn) === apn &&
      f.properties.role === "parcel" && f.properties.match === "parcel number" &&
      polygons(f.geometry)?.some(shape=>covers(coordinates,shape)))) return coordinates;
}

function operatingShapes(areas: VisitGeometryLayer | undefined, city: string) {
  const id = currentLayer[city];
  if (!id || !areas) return;
  const shapes: Polygon[] = [];
  let hasArea = false;
  for (const f of areas.features) {
    if (f?.properties?.city !== city) continue;
    const main = f.properties.id === id;
    // Some Vegas exports split core and ring 100 into separate geometries.
    // The core alone cannot establish the full current operating extent.
    if (!main && !(city === "LAS" && f.properties.id === "las-core")) continue;
    if (f.geometry?.type === "LineString" || f.geometry?.type === "MultiLineString") continue;
    const components = polygons(f.geometry);
    if (!components) return;
    shapes.push(...components);
    if (main) hasArea = true;
  }
  return hasArea ? shapes : undefined;
}

export function measureVisitServiceArea(areas: VisitGeometryLayer | undefined, city: string, feature: Pin | undefined,
  parcels?: VisitGeometryLayer): VisitAreaMeasurement | undefined {
  const point = reliablePoint(feature,city,parcels);
  return point ? measureOperatingAreaAtPin(areas,city,point) : undefined;
}

/** Measures only the mapped coordinate against the current fleet boundary.
 * Callers supply their own pin precision, evidence and operating decision. */
export function measureOperatingAreaAtPin(areas: VisitGeometryLayer | undefined, city: string, point: Coordinate, draw=false): (VisitAreaMeasurement & { diagram?:FleetAreaDiagram }) | undefined {
  if (!coordinate(point) || !Array.isArray(areas?.features)) return;
  const shapes = operatingShapes(areas,city);
  if (!shapes) return;
  const inside = shapes.some(shape => covers(point,shape));
  const nearest:{edge?:NearestEdge}={};
  const miles = inside ? 0 : distanceToArea(point,shapes,draw ? edge=>{nearest.edge=edge;} : undefined);
  if (!Number.isFinite(miles)) return;
  // Apply the five- and ten-mile gates before display rounding. The tolerance
  // is less than two micrometers and only absorbs floating point equality noise.
  const serviceArea = inside ? "inside" : miles <= 5 + 1e-9 ? "near_0_5" : miles <= 10 + 1e-9 ? "near_5_10" : "outside";
  const result:VisitAreaMeasurement={serviceArea, serviceAreaDistanceMi:miles, serviceAreaPolygon:areaLabel(currentLayer[city])};
  if (!draw) return result;
  if (inside) return {...result,diagram:coveredAreaDiagram(point,shapes)};
  const edge=nearest.edge;
  return edge ? {...result,diagram:localBoundaryDiagram(point,edge.point,edge.ring,edge.index)} : result;
}

export type VisitFrameAreaMeasurement = Omit<VisitAreaMeasurement, "serviceAreaDistanceMi"> & {
  serviceAreaDistanceRangeMi: [number, number];
};

// An upper bound on the spherical length of *any* linear lon/lat segment
// with these deltas: integrate the spherical metric using its greatest
// parallel radius over the latitude interval.
function segmentLimit(a:Coordinate,b:Coordinate) {
  const nearestEquator=a[1]*b[1]<=0 ? 0 : Math.min(Math.abs(a[1]),Math.abs(b[1]));
  return degreesToMiles*Math.hypot(b[1]-a[1],(b[0]-a[0])*Math.cos(nearestEquator*Math.PI/180));
}

function boundaryBounds(center:Coordinate, shapes:Polygon[]) {
  let upper = distanceToArea(center,shapes);
  let lower = upper;
  const to = ([x,y]:Coordinate) => milesBetween(center[0],center[1],x,y);
  function bound(a:Coordinate,b:Coordinate,da:number,db:number,depth:number) {
    const length = segmentLimit(a,b);
    // For any point on the segment the sum of its two along-edge distances
    // is at most length. The triangle inequality then gives this lower bound.
    const lo = Math.max(0,(da+db-length)/2);
    if (lo >= upper-0.0001 || depth >= 22) {
      lower = Math.min(lower,lo);
      return;
    }
    const mid:Coordinate=[(a[0]+b[0])/2,(a[1]+b[1])/2], dm=to(mid);
    upper=Math.min(upper,dm);
    bound(a,mid,da,dm,depth+1);
    bound(mid,b,dm,db,depth+1);
  }
  for(const shape of shapes) for(const boundary of shape) {
    let da=to(boundary[0]);
    for(let i=1;i<boundary.length;i++) {
      const db=to(boundary[i]);
      bound(boundary[i-1],boundary[i],da,db,0);
      da=db;
    }
  }
  return {lower:Math.min(lower,upper),upper};
}

/** W/N/E/S is the native georeferenced image convention. A frame identifies
 * a range of locations, not a pin. Accept a band only if the whole frame fits.
 */
export function measureVisitFrameArea(areas:VisitGeometryLayer|undefined, city:string,
  bounds:readonly number[]):VisitFrameAreaMeasurement|undefined {
  if (bounds.length !== 4) return;
  const [west,north,east,south]=bounds;
  if (!coordinate([west,north]) || !coordinate([east,south]) || west>=east || south>=north) return;
  const diagonal=segmentLimit([west,north],[east,south]);
  const shapes=operatingShapes(areas,city);
  if (!shapes) return;
  const center:Coordinate=[(west+east)/2,(south+north)/2];
  const boundary=boundaryBounds(center,shapes);
  // Every point in the rectangle is within this rigorous upper distance of
  // the center. One-dimensional boundary samples alone would miss small holes
  // or isolated service islands contained entirely by the frame.
  const radius=diagonal/2+1e-8;
  if (boundary.lower<=radius || !Number.isFinite(boundary.upper)) return;
  const polygon=areaLabel(currentLayer[city]);
  if (shapes.some(shape=>covers(center,shape))) {
    return {serviceArea:"inside",serviceAreaPolygon:polygon,serviceAreaDistanceRangeMi:[0,0]};
  }
  const lo=boundary.lower-radius, hi=boundary.upper+radius;
  const serviceArea = hi<=5 ? "near_0_5" : lo>5 && hi<=10 ? "near_5_10" : lo>10 ? "outside" : undefined;
  return serviceArea ? {serviceArea,serviceAreaPolygon:polygon,serviceAreaDistanceRangeMi:[lo,hi]} : undefined;
}
