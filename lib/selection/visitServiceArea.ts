import { areaLabel } from "../areas";
import { milesBetween } from "../geoFilter";
import type { GeoFeature } from "../types";

type Coordinate = [number, number];
type Polygon = Coordinate[][];
export type VisitGeometryLayer = { features: readonly GeoFeature[] };
type Pin = {geometry?: {type?: string; coordinates?: unknown} | null; properties?: {
  deal_id?: unknown; site_id?: unknown; coord_status?: unknown; address?: unknown; name?: unknown;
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

function covers(point: Coordinate, [outer, ...holes]: Polygon) {
  const shell = ringPosition(point, outer);
  if (shell !== "inside") return shell === "boundary";
  return !holes.some(hole => ringPosition(point,hole) === "inside");
}

// Minimize spherical miles to the linear lon/lat segment defined by GeoJSON.
// Short edges far from the pin are skipped using the triangle inequality.
function distanceToArea(point: Coordinate, shapes: Polygon[]) {
  let best = Infinity;
  for (const shape of shapes) for (const boundary of shape) {
    let startMiles = milesBetween(point[0],point[1],boundary[0][0],boundary[0][1]);
    for (let i=1; i<boundary.length; i++) {
      const [x,y] = boundary[i-1], [bx,by] = boundary[i], dx=bx-x, dy=by-y;
      const endMiles = milesBetween(point[0],point[1],bx,by);
      best = Math.min(best,startMiles,endMiles);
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
      best = Math.min(best,at((lo+hi)/2));
    }
  }
  return best;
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
  const id=props?.deal_id || props?.site_id;
  if (id && parcels?.features.some(f=>f.properties?.site_id === id && f.properties.city === city &&
      f.properties.role === "parcel" && f.properties.match === "parcel number" &&
      polygons(f.geometry)?.some(shape=>covers(coordinates,shape)))) return coordinates;
}

export function measureVisitServiceArea(areas: VisitGeometryLayer | undefined, city: string, feature: Pin | undefined,
  parcels?: VisitGeometryLayer): VisitAreaMeasurement | undefined {
  const id = currentLayer[city];
  if (!id || !areas) return;
  const point = reliablePoint(feature,city,parcels);
  if (!point) return;
  const shapes: Polygon[] = [];
  let hasArea = false;
  for (const f of areas.features) {
    if (f.properties?.city !== city) continue;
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
  if (!hasArea) return;
  const inside = shapes.some(shape => covers(point,shape));
  const miles = inside ? 0 : distanceToArea(point,shapes);
  if (!Number.isFinite(miles)) return;
  // Apply the five- and ten-mile gates before display rounding. The tolerance
  // is less than two micrometers and only absorbs floating point equality noise.
  const serviceArea = inside ? "inside" : miles <= 5 + 1e-9 ? "near_0_5" : miles <= 10 + 1e-9 ? "near_5_10" : "outside";
  return {serviceArea, serviceAreaDistanceMi:miles, serviceAreaPolygon:areaLabel(id)};
}
