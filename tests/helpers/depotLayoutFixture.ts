import type { DepotLayout } from "../../lib/acquisition/depotLayout";
import type { Point } from "../../lib/spaces/options";
export const box=(x:number,y:number,w:number,h:number):Point[]=>[[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
const ok={status:"documented",detail:"Recorded for the simultaneous design vehicle and operating window."} as const;
export const pending={status:"unresolved",detail:"Verify the operating rights on the lease exhibit."} as const;
export const baseRow={label:"Test parking",use:"parking",origin:[100,500],direction:"east",side:"right",positions:2,pitchCm:240,depthCm:330,aisleCm:240,
  connector:box(100,20,240,240),rights:ok,operationalFit:ok,sweptPath:ok} satisfies DepotLayout["rows"][number];
export const plan:DepotLayout={jobId:"f6a22727-a52b-442a-b0d6-437952bf263a",resultId:"7f251922-9a21-42f3-9c7d-54663f257716",page:1,
  basis:"dimensioned-plan",scaleBasis:"Fictional dimension line.",vehicle:"Example fleet vehicle",operatingPeriod:"Day shift",
  vehicleEnvelope:{widthCm:110,lengthCm:130,minPassageCm:150},footprint:box(0,0,2000,1500),protected:[{label:"Working shop",polygon:box(1200,0,300,900)}],gate:box(100,0,240,190),
  control:ok,circulation:ok,retainedOperations:ok,rows:[baseRow]};
