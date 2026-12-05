import type { Sql } from "../actions/db";
import { milesBetween } from "../geoFilter";
import type { LocationPoint } from "./location";
import { readLocations } from "./locationStore";
import type { ProjectReview } from "./serverProjectReview";

export type MapLocation = {id:string;point:LocationPoint|null;basis:"Source pin"|"Address match"|"Reviewed property link"|"Location disputed"|"Needs location review"|"Lookup pending"|"Unlocated"|"Summary only"};

export async function portfolioLocations(sql:Sql,ids:string[],fullAccess:boolean,project:ProjectReview|null):Promise<MapLocation[]> {
  const visible=new Map<string,MapLocation>();
  if (!fullAccess) {
    const summaries=await sql.query<{site_id:string}>("SELECT DISTINCT site_id FROM acq_source_summaries WHERE site_id=ANY($1::uuid[])",[ids]);
    for (const row of summaries.rows) visible.set(row.site_id,{id:row.site_id,point:null,basis:"Summary only"});
  }
  if (fullAccess || project) {
    for (const {id,dossier} of await readLocations(sql,ids,project)) {
      const basis=dossier.status==="source-pin" ? "Source pin" : dossier.status==="geocoded" ? "Address match" :
        dossier.status==="needs-review" ? (dossier.conflictingSources ? "Location disputed" : "Needs location review") : dossier.status==="pending" ? "Lookup pending" : "Unlocated";
      visible.set(id,{id,point:dossier.point,basis});
    }
  }
  return [...visible.values()];
}

export function applyLinkedPins(locations:MapLocation[],links:Map<string,LocationPoint>) {
  return locations.map((row):MapLocation=>{
    const link=links.get(row.id);
    if (!link || row.basis==="Location disputed" || row.basis==="Summary only") return row;
    if (!row.point) return {...row,point:link,basis:"Reviewed property link"};
    const separation=milesBetween(row.point.longitude,row.point.latitude,link.longitude,link.latitude);
    return separation>0.06214 ? {...row,point:null,basis:"Location disputed"} : row;
  });
}
