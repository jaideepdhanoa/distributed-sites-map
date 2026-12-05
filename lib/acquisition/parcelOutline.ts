export type ParcelOutline = {path:string;apn:string;county:string;snapshotAt:string|null};

function parcelId(value:unknown) {
  return typeof value==="string" ? value.toUpperCase().replace(/[^A-Z0-9]/g,"") : "";
}

function insideEarth(point:unknown):point is [number,number] {
  return Array.isArray(point) && point.length>=2 && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
    Math.abs(point[0])<=180 && Math.abs(point[1])<85;
}

/** Make an offline, north-up preview from the same county polygon the map displays.
 * A neighboring parcel and an address-only hit do not establish a boundary. */
export function parcelOutline(raw:unknown, identities:{id:string;apn:string}[],snapshotAt:string|null):ParcelOutline|null {
  if(!raw || typeof raw!=="object" || !("features" in raw) || !Array.isArray(raw.features)) return null;
  for(const {id,apn} of identities) {
    const key=parcelId(apn);
    if(!key) continue;
    const matches=raw.features.filter(f=>f?.properties?.site_id===id && f.properties.role==="parcel" &&
      f.properties.match==="parcel number" && parcelId(f.properties.apn)===key);
    if(matches.length!==1) continue;
    const feature=matches[0], geom=feature.geometry;
    const polygons=geom?.type==="Polygon"?[geom.coordinates]:geom?.type==="MultiPolygon"?geom.coordinates:null;
    if(!Array.isArray(polygons) || !polygons.length || !polygons.every(poly=>Array.isArray(poly) && poly.length)) continue;
    const rings=polygons.flat(1);
    if(!rings.every((ring):ring is [number,number][]=>Array.isArray(ring) && ring.length>=4 && ring.every(insideEarth) &&
      ring[0][0]===ring[ring.length-1][0] && ring[0][1]===ring[ring.length-1][1])) continue;
    const points=rings.flat();
    if(points.length>16000) continue;
    let west=180,east=-180,south=90,north=-90;
    for(const [lon,lat] of points) {west=Math.min(west,lon);east=Math.max(east,lon);south=Math.min(south,lat);north=Math.max(north,lat);}
    if(east<=west || north<=south || east-west>2 || north-south>2) continue;
    const cos=Math.cos((north+south)*Math.PI/360);
    const width=(east-west)*cos,height=north-south,scale=Math.min(268/width,146/height);
    const left=(300-width*scale)/2,top=(174-height*scale)/2;
    const path=rings.map(ring=>ring.map(([lon,lat],i)=>(i?"L":"M")+(left+(lon-west)*cos*scale).toFixed(2)+","+(top+(north-lat)*scale).toFixed(2)).join("")+"Z").join("");
    return {path,apn:String(feature.properties.apn),county:typeof feature.properties.county==="string"?feature.properties.county:"",snapshotAt};
  }
  return null;
}
