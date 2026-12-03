import {groundApproachId,groundFootprintId,groundRouteIds} from "./groundEvidence";
import {usableOutline,type Assessment,type Zone} from "./options";

/** Only a traced aisle tied to one explicit route can affect other areas using that same route. */
export function photoFields(assessment:Assessment,zones=assessment.zones) {
  const fields:{id:string;zone:Zone;route?:string}[]=zones.filter(z=>z.kind!=="clear").map(zone=>({id:groundFootprintId(assessment,zone),zone}));
  const routes=new Map<string,Map<string,Zone>>();
  for (const zone of zones) {
    if (!zone.driveAisle || !usableOutline(zone.driveAisle)) continue;
    const names=new Set(zone.points.flatMap((_,edge)=>{
      const ids=groundRouteIds(assessment,zone,edge,zones);
      return ids.filter(id=>zone.approaches?.some(a=>a.edge===edge && a.id===id) || id!==groundApproachId(zone,edge));
    }));
    if (names.size!==1) continue;
    const route=[...names][0];
    const lane:Zone={id:"approach-"+route,label:route,kind:"apron",points:zone.driveAisle};
    const key=groundFootprintId(assessment,lane);
    const geometry=routes.get(route) ?? new Map<string,Zone>();
    geometry.set(key,lane);routes.set(route,geometry);
  }
  for(const [route,shapes] of routes) if(shapes.size===1) {
    const [id,zone]=[...shapes][0];
    if(!fields.some(f=>f.id===id))fields.push({id,zone,route});
  }
  return fields;
}
