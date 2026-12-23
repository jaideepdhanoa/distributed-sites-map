import type {Row} from "./types";

export const markets = ["Phoenix","Las Vegas","Miami","Singapore","Other"];
export const measures = ["charging","fdr","parking"];
export const months = Array.from({length:25},(_,i)=>new Date(Date.UTC(2026,11+i,1)).toISOString().slice(0,7));
export const stages = ["Dropped","On Hold","Shortlist Backup","Shortlist Pursuit","LOI Pursuit","Lease Negotiation","Contracted","Other"];
export const groupStages = ["Operating","Contracted","Construction","Permitting","Pipeline",...stages.filter(s=>s!=="Contracted")];
export const siteTypes = ["Pit Stop","Service Center","Service Center + Pit Stop","Depot","FD&R / Staging","Offhail","Public Charging","Defleet","Temporary Charging","Alteration - Additional Stalls","Validation","Other"];
export const numericFields = ["chargingQty","fdrQty","parkingQty","stallCount","offhailQty","employeeQty","additionalQty","confidence"];
export const siteFields = [
  "address","market","siteType","stage","provider","dealStructure","waymoReview","health","priority","mooveLead","owner",
  ...numericFields,"utility","powerStatus","costPerCharger","nextStep","dueDate","keyRisk","riskCategory","riskLevel",
  "mitigation","targetLoi","targetLease","fdobQuarter","fdob","ldoo","closedDate","closeReason","revisitBy","notes","operational"
];
export const privateSiteFields = ["provider","dealStructure","waymoReview","mooveLead","owner","costPerCharger","nextStep",
  "keyRisk","mitigation","closeReason","notes","referralId","caseId"];

export function demandId(market:string,measure:string){return "need:"+market+":"+measure}
export function defaultConfidence(stage:string) {
  switch(stage) {
    case "Dropped": case "On Hold": return 0;
    case "Operating": return 100;
    case "Contracted": return 85;
    case "Lease Negotiation": return 35;
    default: return 5;
  }
}

// Planning quantities only. Formal confirmed capacity remains in the acquisition register.
// Never infer a month from a quarter, rewrite a delivery status, or add the site total again.
export function forecast(rows:Row[],market:string,month:string) {
  const active=rows.filter(r=>!r.fields.archived && r.fields.market===market);
  const raw=active.find(r=>r.kind==="demand"&&r.fields.measure==="charging")?.fields[month];
  const demand=typeof raw==="number"?raw:null;
  const sites=new Map(rows.filter(r=>r.kind==="site").map(r=>[r.id,r.fields]));
  let operating=0,contracted=0,pipeline=0,weighted=0,unknown=0;
  for(const r of active) {
    if(r.kind!=="group" || !r.fields.enabled) continue;
    const f=r.fields, qty=f[month], stage=f.stage;
    if(typeof qty!=="number" || qty<=0) continue;
    if(stage==="Operating"){operating+=qty;continue;}
    const site=sites.get(String(f.siteId));
    if([stage,site?.stage].some(s=>s==="Dropped"||s==="On Hold") || site?.archived) continue;
    if(stage==="Contracted"){contracted+=qty;continue;}
    pipeline+=qty;
    const confidence=f.confidence??site?.confidence;
    if(typeof confidence==="number") weighted+=qty*confidence/100;
    else unknown++;
  }
  return {gross:operating+contracted+pipeline,weighted:operating+contracted+weighted,operating,contracted,pipeline,unknown,demand};
}
