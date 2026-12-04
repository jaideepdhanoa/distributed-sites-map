import { z } from "zod";
import { uses } from "./caseReview";
export { uses as capacityUses };
export const capacityUnits = ["charging ports","service bays","parking spaces","vehicles"] as const;
const line = (max:number) => z.string().trim().min(1).max(max).refine(s=>!s.includes("\0"));
export const marketKey = (s:string) => s.trim().replace(/\s+/g," ").toLowerCase();
export const knownMarket = (s:string) => !["","unknown","unassigned","pending review","tbd"].includes(marketKey(s));
const evidence = {observedOn:z.iso.date(),owner:line(180),evidence:line(2000),
  source:z.url({protocol:/^https$/}).max(2000).refine(s=>{const u=new URL(s);return !u.username&&!u.password;})};
const quantity = z.number().int().min(0).max(1_000_000).nullable();
const revision = z.number().int().min(0).max(2147483646);
export const capacityCommand=z.discriminatedUnion("action",[
  z.strictObject({action:z.literal("requirement"),requirementId:z.uuid().optional(),expectedVersion:revision,
    market:line(120).refine(knownMarket),use:z.enum(uses),unit:z.enum(capacityUnits),needBy:z.iso.date(),
    quantity,status:z.enum(["active","withdrawn"]),...evidence}),
  z.strictObject({action:z.literal("allocation"),caseId:z.uuid(),requirementId:z.uuid(),expectedVersion:revision,
    role:z.enum(["lead","backup"]),status:z.enum(["confirmed","proposed","unknown","withdrawn"]),quantity,
    readyOn:z.iso.date().nullable(),alternativeGroup:line(180).nullable(),...evidence}),
]).refine(v=>v.action!=="allocation" || v.status!=="confirmed" || (v.quantity!==null && v.quantity>0),
  "Confirmed capacity requires a positive evidenced quantity.");
export type CapacityCommand = z.infer<typeof capacityCommand>;
type Req=Extract<CapacityCommand,{action:"requirement"}>;
type Alloc=Extract<CapacityCommand,{action:"allocation"}>;
export type RequirementRow=Omit<Req,"action"|"requirementId"|"expectedVersion"> & {
  id:string;version:number;confirmed:number;gap:number|null;countedCaseIds:string[];
};
export type PursuitRow={
  caseId:string;siteId:string;caseName:string;siteName:string;use:string;market:string;route:string;
  eligible:boolean;ineligibleReason:string|null;lastEvent:string|null;
};
export type AllocationRow=Omit<Alloc,"action"|"expectedVersion"> & {
  version:number;siteId:string;market:string;use:string;unit:string;credit:string;
};
export type UnassignedOpportunity={siteId:string;siteName:string;market:string;sourceStatus:string|null;eligibility:string};
export type PlanningReference={
  market:string;metric:string;sourceUnit:string;sourceUse:string;needBy:string;periodBasis:string;reportedGrossDemand:number|null;
  reportedSupply:number|null;reportedSupplyLabel:string;reportedGapSupplyMinusDemand:number|null;coverage:string;limitations:string[];
  source:{title:string;url:string;slide:number;lastModified:string;readOn:string;reportDataAsOf:string|null};
};
export type CapacityReport={asOf:string;start:string;end:string;requirements:RequirementRow[];pursuits:PursuitRow[];allocations:AllocationRow[];unassigned:UnassignedOpportunity[];references:PlanningReference[]};
export type RequirementInput=Omit<RequirementRow,"confirmed"|"gap"|"countedCaseIds">;
export type AllocationInput=Omit<AllocationRow,"credit">;
export const capacityQuery=z.strictObject({asOf:z.iso.date(),start:z.union([z.iso.date(),z.literal("")]),end:z.union([z.iso.date(),z.literal("")])})
  .refine(q=>!q.start||!q.end||q.start<=q.end,"The need-date window is invalid.");
export type CapacityQuery=z.infer<typeof capacityQuery>;

export function requirementMatches(r:Pick<RequirementRow,"market"|"use"|"unit">,a:Pick<AllocationRow,"market"|"use"|"unit">) {
  return marketKey(r.market)===marketKey(a.market) && r.use===a.use && r.unit===a.unit;
}

export function calculateCapacity(query:CapacityQuery,requirements:RequirementInput[],pursuits:PursuitRow[],
  allocations:AllocationInput[],relatedSites:{left:string;right:string}[],unassigned:UnassignedOpportunity[]=[]):CapacityReport {
  // Explicit duplicate or unresolved identity reviews share a physical cluster.
  // No name/address similarity guess changes credit.
  const parents=new Map<string,string>();
  function physical(id:string):string {
    let root=id;
    while(parents.has(root)) root=parents.get(root)!;
    while(id!==root) {const next=parents.get(id)!;parents.set(id,root);id=next;}
    return root;
  }
  for(const pair of relatedSites) {
    const a=physical(pair.left),b=physical(pair.right);
    if(a!==b) parents.set(a,b);
  }
  const cases=new Map(pursuits.map(p=>[p.caseId,p]));
  const candidates=allocations.map(a=>{
    const p=cases.get(a.caseId);
    let credit="Confirmed lead";
    if (!p?.eligible) credit=p?.ineligibleReason||"Pursuit unavailable";
    else if (marketKey(p.market)!==marketKey(a.market)) credit="Source market mismatch";
    else if (a.status==="withdrawn") credit="Withdrawn";
    else if (a.role==="backup") credit="Backup";
    else if (a.status!=="confirmed") credit=a.status==="proposed"?"Proposed":"Unconfirmed";
    else if (a.quantity===null || a.quantity<=0) credit="Unknown quantity";
    else if (!a.readyOn) credit="Unknown ready date";
    return {...a,credit};
  });
  const physicalClaims=new Map<string,number>();
  const alternativeCases=new Map<string,Set<string>>();
  const physicalKey=(a:AllocationRow)=>JSON.stringify([physical(a.siteId),a.unit]);
  const alternativeKey=(a:AllocationRow)=>JSON.stringify([marketKey(a.market),marketKey(a.alternativeGroup||"")]);
  // A future-ready or undated confirmed lead still competes for the same physical
  // capacity. A reviewer must resolve conflicting lead choices before either counts.
  const competing=(a:AllocationRow)=>a.credit==="Confirmed lead"||a.credit==="Unknown ready date";
  for(const a of candidates.filter(competing)) {
    const pk=physicalKey(a);physicalClaims.set(pk,(physicalClaims.get(pk)||0)+1);
    if(a.alternativeGroup) {
      const k=alternativeKey(a), options=alternativeCases.get(k)||new Set<string>();
      options.add(a.caseId);alternativeCases.set(k,options);
    }
  }
  for(const a of candidates.filter(competing)) {
    if((physicalClaims.get(physicalKey(a))||0)>1) a.credit="Overlapping site capacity";
    else if(a.alternativeGroup && (alternativeCases.get(alternativeKey(a))?.size||0)>1) a.credit="Competing lead alternatives";
  }
  const targets=requirements.filter(r=>(!query.start||query.start<=r.needBy)&&(!query.end||r.needBy<=query.end)).map(r=>{
    const counted=r.status==="active"?candidates.filter(a=>a.credit==="Confirmed lead" && a.readyOn && a.readyOn<=r.needBy && requirementMatches(r,a)):[];
    const confirmed=counted.reduce((sum,a)=>sum+(a.quantity??0),0);
    return {...r,confirmed,gap:r.quantity===null||r.status==="withdrawn"?null:Math.max(0,r.quantity-confirmed),countedCaseIds:counted.map(a=>a.caseId)};
  });
  return {...query,requirements:targets,pursuits,allocations:candidates,unassigned,references:[]};
}
