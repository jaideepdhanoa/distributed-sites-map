import { z } from "zod";

const label = z.string().trim().min(1).max(180);
const stalls = z.number().int().min(0).max(1000000);
const number = z.number().finite().min(0).max(1e12);
const day = z.iso.date();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const priceBases = ["Per stall per month","Per stall per day","Per stall per shift","Whole lot per month","Other"] as const;
const schedule = z.object({
  start:day, end:day.nullable(), days:z.array(z.number().int().min(0).max(6)).max(7),
  from:time.nullable(), until:z.union([time,z.literal("24:00")]).nullable(),
}).refine(s=>!s.end||s.end>=s.start,"The end date precedes the start date.")
  .refine(s=>(s.from===null&&s.until===null)||(s.from!==null&&s.until!==null&&s.from!==s.until),"Provide both shift times or leave both unknown.")
  .refine(s=>new Set(s.days).size===s.days.length,"A weekday occurs twice.");

const demand = z.object({
  type:z.literal("demand"), reference:label, depot:label, term:z.enum(["Ongoing","Seasonal"]),
  schedule, minimum:stalls.nullable(), maximum:stalls.nullable(), allocated:stalls.nullable(),
}).refine(d=>d.term==="Ongoing"||d.schedule.end!==null,"Seasonal demand needs an end date.")
  .refine(d=>d.minimum===null||d.maximum===null||d.maximum>=d.minimum,"Maximum demand must cover minimum demand.");
const offer = z.object({
  type:z.literal("offer"), depot:label, observed:stalls.nullable(), available:stalls.nullable(),
  access:schedule.nullable(), walkingMetres:number.nullable(), routeEvidence:z.enum(["Measured walking route","Estimate","Unknown"]),
  price:number.nullable(), currency:z.string().regex(/^[A-Z]{3}$/).nullable(), basis:z.enum(priceBases).nullable(),
  terms:z.string().trim().max(1500),
}).refine(o=>o.routeEvidence!=="Measured walking route"||o.walkingMetres!==null,"Enter the measured walking distance.")
  .refine(o=>o.price===null||(o.currency!==null&&o.basis!==null),"A quoted price needs a currency and basis.");
const comparison=z.object({
  type:z.literal("comparison"),depot:label,catchment:label,radiusMiles:number.positive(),
  price:number,currency:z.string().regex(/^[A-Z]{3}$/),basis:z.enum(priceBases),sampleSize:stalls.positive().nullable(),
});
export const parkingRecord=z.discriminatedUnion("type",[demand,offer,comparison]);
export type ParkingRecord=z.infer<typeof parkingRecord>;
export type ParkingDemand=z.infer<typeof demand>;
export type ParkingOffer=z.infer<typeof offer>;
type Schedule=z.infer<typeof schedule>;
const thresholds=z.object({preferred:number.nullable(),maximum:number.nullable()})
  .refine(t=>t.preferred===null||t.maximum===null||t.maximum>=t.preferred,"The upper limit is below the preferred value.");
export const marketParkingPolicy=z.object({
  name:label,source:z.url({protocol:/^https$/}),effective:day,owner:label,
  walkingMetres:thresholds.nullable(),price:thresholds.and(z.object({currency:z.string().regex(/^[A-Z]{3}$/),basis:z.enum(priceBases)})).nullable(),
});
export type ParkingPolicy=z.infer<typeof marketParkingPolicy>;
export type ParkingEvidence={entry:ParkingRecord;at:string;revision:number;caseId:string;source:string;owner:string;date:string};
const normalize=(s:string)=>s.trim().normalize("NFKC").toLowerCase().replace(/\s+/g," ");

export function parkingCriteria(value:number|null, rule:{preferred:number|null;maximum:number|null}|null) {
  if(value===null||!rule||(rule.maximum===null&&rule.preferred===null)) return "Unknown";
  if(rule.maximum!==null&&value>rule.maximum) return "Over maximum";
  if(rule.preferred!==null&&value<=rule.preferred) return "Within preferred range";
  if(rule.maximum!==null) return "Within maximum";
  return "Above preferred range";
}
export function parkingPolicyForMarket(raw:string|undefined,markets:string[]):ParkingPolicy|null {
  if(!raw||new Set(markets.map(normalize)).size!==1)return null;
  try {
    const matches=Object.entries(JSON.parse(raw) as Record<string,unknown>).filter(([k])=>normalize(k)===normalize(markets[0]));
    if(matches.length!==1)return null;
    const parsed=marketParkingPolicy.safeParse(matches[0][1]);
    return parsed.success?parsed.data:null;
  } catch{return null;}
}
const byTime=(a:ParkingEvidence,b:ParkingEvidence)=>a.date.localeCompare(b.date)||a.at.localeCompare(b.at)||a.caseId.localeCompare(b.caseId)||a.revision-b.revision;
export function currentParking(evidence:ParkingEvidence[]) {
  const demands=new Map<string,ParkingEvidence&{entry:ParkingDemand}>();
  const offers=new Map<string,ParkingEvidence&{entry:ParkingOffer}>();
  const comparables=new Map<string,ParkingEvidence&{entry:z.infer<typeof comparison>}>();
  let supply:(ParkingEvidence&{entry:ParkingOffer})|null=null;
  for(const e of [...evidence].sort(byTime)){
    if(e.entry.type==="demand")demands.set(normalize(e.entry.reference),{...e,entry:e.entry});
    else if(e.entry.type==="comparison"){
      const q=e.entry;
      comparables.set(JSON.stringify([normalize(q.depot),normalize(q.catchment),q.radiusMiles,q.currency,q.basis]),{...e,entry:q});
    } else {
      const offer={...e,entry:e.entry};
      if(e.entry.available!==null||e.entry.observed!==null||e.entry.access!==null)supply=offer;
      offers.set(normalize(e.entry.depot),offer);
    }
  }
  return {demands:[...demands.values()],offers:[...offers.values()],comparables:[...comparables.values()],supply};
}
const dayMs=86400000;
const minutes=(s:string)=>Number(s.slice(0,2))*60+Number(s.slice(3));
const stamp=(s:string)=>Date.parse(s+"T00:00:00Z");
function activeDate(schedule:Schedule,date:number){
  return date>=stamp(schedule.start)&&(!schedule.end||date<=stamp(schedule.end))&&
    (!schedule.days.length||schedule.days.includes(new Date(date).getUTCDay()));
}
function windows(s:Schedule,date:number):[number,number][] {
  const out:[number,number][]=[];
  if(!s.from||!s.until||!s.days.length)return out;
  const from=minutes(s.from),end=minutes(s.until),overnight=end<from;
  if(activeDate(s,date))out.push([from,overnight?1440:end]);
  if(overnight&&activeDate(s,date-dayMs)&&end>0)out.push([0,end]);
  return out;
}
export function parkingCoverage(evidence:ParkingEvidence[],from:string,to:string) {
  const first=stamp(from),last=stamp(to);
  if(!Number.isFinite(first)||!Number.isFinite(last)||last<first||last-first>365*dayMs)return null;
  const {demands,supply}=currentParking(evidence);
  let high=0,low=0,assigned=0,short=0,over=0,open=0,partialDemand=false,partialAllocation=false,partialAccess=false;
  const unplaced=new Set<string>();
  let scheduled=false;
  let tightest:{date:string;from:number;until:number;references:string[];uncovered:number}|null=null;
  for(let date=first;date<=last;date+=dayMs){
    const events=demands.map(d=>{
      const shift=windows(d.entry.schedule,date);
      const s=d.entry.schedule;
      if((!s.from||!s.until||!s.days.length)&&date>=stamp(s.start)&&(!s.end||date<=stamp(s.end))){
        unplaced.add(d.entry.reference);
      }
      return {entry:d.entry,shift};
    }).filter(x=>x.shift.length);
    const access=supply?.entry.access||null;
    const opening=access?windows(access,date):[];
    const times=[...new Set([0,1440,...opening.flat(),...events.flatMap(e=>e.shift.flat())])].sort((a,b)=>a-b);
    for(let n=0;n<times.length-1;n++){
      const time=times[n],live=events.filter(e=>e.shift.some(([s,t])=>s<=time&&time<t));
      if(!live.length)continue;
      scheduled=true;
      const requestedMin=live.reduce((v,d)=>v+(d.entry.minimum??0),0);
      const requestedMax=live.reduce((v,d)=>v+(d.entry.maximum??d.entry.minimum??0),0);
      const allocated=live.reduce((v,d)=>v+(d.entry.allocated??0),0);
      // An excess assignment for one shift cannot satisfy somebody else's unassigned demand.
      const matched=live.reduce((v,d)=>v+Math.min(d.entry.maximum??d.entry.minimum??0,d.entry.allocated??0),0);
      partialDemand ||= live.some(d=>d.entry.minimum===null||d.entry.maximum===null);
      partialAllocation ||= live.some(d=>d.entry.allocated===null);
      high=Math.max(high,requestedMax);low=Math.max(low,requestedMin);assigned=Math.max(assigned,allocated);
      if(supply?.entry.available==null||!access?.from||!access?.until||!access.days.length){partialAccess=true;continue;}
      const available=opening.some(([s,t])=>s<=time&&time<t)?supply.entry.available:0;
      short=Math.max(short,requestedMax-available);
      over=Math.max(over,allocated-available);
      // Count coverage once against the whole property's pool, across overlapping shifts and pursuits.
      const uncovered=Math.max(0,requestedMax-Math.min(available,matched));
      open=Math.max(open,uncovered);
      if(uncovered>0&&(!tightest||uncovered>tightest.uncovered)){
        tightest={date:new Date(date).toISOString().slice(0,10),from:time,until:times[n+1],
          references:live.map(d=>d.entry.reference),uncovered};
      }
    }
  }
  return {scheduled,tightest,low,high,assigned,short,over,open,partialDemand,partialAllocation,partialAccess,unplaced:[...unplaced]};
}
