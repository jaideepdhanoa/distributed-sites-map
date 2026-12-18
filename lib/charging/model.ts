import { annualRecovery, costPerCompletedCharge } from "./costPerCharge";
import { headlineLayout } from "./headlineLayout";
import { acquisitionPrice } from "../selection/acquisitionPrice";
import type { DealProps } from "../types";

export { annualRecovery };

export const modelVersion = "site-parity/1";
export const groups = ["Layout and opening", "Power and throughput", "Staffing", "Conversion and cash", "Deal and depot"] as const;
type Group = typeof groups[number];
function field(label: string, group: Group, max = 1e10, min = 0) { return {label, group, min, max}; }
export const fields = {
  stalls:field("Usable stalls",groups[0],200), days:field("Operating days per year",groups[0],365),
  weekdayHours:field("Required charging hours per weekday",groups[2],24), weekendHours:field("Required charging hours per weekend day",groups[2],24),
  hostWeek:field("Host coverage hours per weekday",groups[2],24), hostEnd:field("Host coverage hours per weekend day",groups[2],24),
  ownWeek:field("Moove coverage hours per weekday",groups[2],24), ownEnd:field("Moove coverage hours per weekend day",groups[2],24),
  posts:field("Attendants per staffed shift",groups[2],100), wage:field("Moove loaded cost per attendant-hour ($)",groups[2]),
  hostFee:field("Host fee or backfill per covered hour ($)",groups[2]),
  supply:field("Available service after upgrades (kW)",groups[1]), load:field("Existing coincident peak load (kW)",groups[1]),
  charger:field("Delivered charger power per stall (kW)",groups[1]), energy:field("Delivered energy per session (kWh)",groups[1]),
  dwell:field("Minutes occupying stall per session",groups[1]), efficiency:field("Grid-to-vehicle efficiency (%)",groups[1],100),
  uptime:field("Charging availability (%)",groups[1],100), demand:field("Fleet sessions needed per staffed hour",groups[1]),
  peak:field("Required peak shift length (hours)",groups[1],24), peakCover:field("Staffed hours overlapping the peak",groups[1],24),
  energyRate:field("Electricity ($/kWh from grid)",groups[1]), demandRate:field("Demand charge ($/kW per month)",groups[1]),
  build:field("Charging build cost ($)",groups[3]), upgrade:field("Utility upgrade cost ($)",groups[3]),
  conversion:field("Additional conversion works ($ once)",groups[3]), interruption:field("One-time interruption loss ($)",groups[3]),
  cash:field("Operating cash retained before displacement ($/year)",groups[3],1e10,-1e10), loss:field("Additional displaced margin ($/year)",groups[3]),
  fixed:field("Annual charging upkeep, insurance and supervision ($)",groups[3]), tax:field("Annual tax on infrastructure (%)",groups[3],100),
  ask:field("Purchase price ($)",groups[4]), rent:field("Monthly rent ($)",groups[4]), floorTerms:field("Lowest attainable purchase price or monthly rent ($)",groups[4]), assetCap:field("Independent asset-value cap ($)",groups[4]),
  rate:field("Cost of capital (%)",groups[4],100), closing:field("Purchase closing costs (%)",groups[4],100),
  years:field("Analysis horizon / lease term (years)",groups[4],100), depot:field("Comparable depot cost ($/charge)",groups[4]),
  billedPeak:field("Incremental billed peak demand (kW)",groups[1]), temporary:field("Monthly temporary spend actually displaced ($)",groups[0]),
  shortfall:field("Unserved fleet sessions per day before depot opens",groups[0]),
};
export type Key = keyof typeof fields;
export type Evidence = {status:"assumed"|"quoted"|"verified"; source:string; date:string; url?:string; reviewer?:string};
export type Inputs = {
  ranking?: import("./merit").RankingInputs;
  values:Record<Key,number|null>; evidence:Partial<Record<Key,Evidence>>;
  sourceValues?:Partial<Record<Key,{value:number|null;evidence:Evidence}>>;
  mixId?:string; layout:string; rights:"unknown"|"controlled"|"unavailable"; rightsSource:string; rightsDate:string;
  comparable:boolean; sensitivityPct:number; terms:"purchase"|"lease"; comparator:"workbook"|"local"; energyScope:"excluded"|"included";
  openEarly:string; openLate:string; depotDate:string; allOptionsReviewed:boolean; siteMaximumStalls?:number; peakDay:"weekday"|"weekend"; temporaryEnd:string; temporarySource:string;
};
export const keys = Object.keys(fields) as Key[];
export type Assumptions = Partial<Record<"charges"|"unitBuild"|"attendant"|"perPost"|"kw"|"fixed"|"insurance"|"perCharger"|"ports"|"upgrade"|"tax"|"hostHours"|"escalation",number|null>>;
export const amounts = (n:number|null, digits = 0) => n == null ? "Unknown" : n.toLocaleString("en-US",{style:"currency",currency:"USD",minimumFractionDigits:digits,maximumFractionDigits:digits});
export function initialCase(d: Partial<DealProps>, preferred?:import("./preliminary").LayoutCost):Inputs {
  const w=d.purchase?.inputs, a=d.purchase?.assumptions, ref=a?.charging;
  const prices = acquisitionPrice(d);
  // Legacy restricted property offers can prefill a draft. Explicitly scoped
  // non-property quotes never supply a purchase price. Reviewed layouts below
  // keep their own filed terms.
  const legacyOffer = !d.asking_price_scope && !prices.conflict && prices.primary?.kind === "restricted" &&
    !/business only|leasehold/i.test(d.selectionResearch?.scope ?? "") ? prices.primary.value : null;
  const values = Object.fromEntries(keys.map(k=>[k,null])) as Inputs["values"];
  const assessed=d.chargingSpace;
  const source=preferred ?? headlineLayout(d.charging?.preliminary,d.charging?.utility?.key,d.charging?.decisionFootprint);
  const mix=source ?? assessed?.layouts?.[0];
  const stalls=assessed ? (mix?.stalls ?? assessed.count) : w?.fit ?? d.bays_that_fit ?? w?.stalls ?? null;
  Object.assign(values,{stalls, days:365, hostWeek:0,hostEnd:0,ownWeek:24,ownEnd:24,weekdayHours:24,weekendHours:24,
    hostFee:0, posts:stalls!=null && ref?.perPost ? Math.ceil(stalls/ref.perPost) : null,
    wage:ref?.attendant!=null ? ref.attendant/(365*24) : null, charger:ref?.kw ?? null,
    conversion:mix?.conversionCost??0,interruption:0,loss:mix?.lostAnnualCash??0, ask:prices.comparable ?? legacyOffer,
    cash:w?.cash ?? null,assetCap:w?.landCap ?? null,build:ref?.unitBuild!=null && stalls!=null ? stalls*ref.unitBuild : null,
    tax:ref?.tax!=null ? ref.tax*100:null,rate:a?.capital!=null ? a.capital*100:null,closing:a?.closing!=null ? a.closing*100:null,
    years:a?.horizon ?? null, depot:a?.hub!=null && ref?.charges ? costPerCompletedCharge(a.hub, ref.charges) : null});
  if(source) Object.assign(values,{cash:source.ledger.inputs.cash,conversion:source.ledger.inputs.conversion,loss:source.ledger.inputs.displaced,upgrade:source.ledger.inputs.upgrade,
    ...(source.ledger.terms==="purchase"?{ask:source.ledger.inputs.price}:{rent:source.ledger.inputs.price,ask:null})});
  const evidence:Inputs["evidence"]={};
  for(const key of keys) if(values[key]!=null) {
    const planning=(["days","hostWeek","hostEnd","ownWeek","ownEnd","weekdayHours","weekendHours","hostFee","conversion","interruption","loss"] as Key[]).includes(key);
    evidence[key]={status:"assumed",source:planning?"Planning assumption":key==="ask" && d.selectionResearch ? d.selectionResearch.basis : "Workbook screening input",date:planning?"":(key==="ask"?d.selectionResearch?.reviewedOn:"") || w?.checked || ""};
  }
  if (assessed && stalls!=null) evidence.stalls={status:"assumed",source:mix?.condition.split(". ")[0] ?? assessed.basis.slice(0,400),date:""};
  const ledger = source?.ledger;
  if (values.ask != null) {
    const fact = prices.primary;
    const matched = fact?.value === values.ask && (!ledger || ledger.priceBasis === fact?.label);
    evidence.ask = {
      status:matched && fact && (fact.origin === "planning" || (fact.origin === "research" && /^Public /i.test(d.selectionResearch?.basis ?? ""))) && fact.source && fact.date && ["property","restricted"].includes(fact.kind) ? "quoted" : "assumed",
      source:(ledger?.priceBasis || fact?.label || "Purchase assumption").slice(0,400),
      url:((ledger ? ledger.source : fact?.source) || "").startsWith("https://") ? (ledger ? ledger.source : fact?.source) || undefined : undefined,
      date:(ledger ? ledger.date : fact?.date) || "",
    };
  }
  if (source?.ledger.hypothetical) evidence.stalls={status:"assumed",source:source.condition.slice(0,400),date:""};
  return {values,evidence,sourceValues:{},mixId:mix?.mixId,layout:mix?.condition.split(". ")[0] ?? (assessed ? assessed.basis.slice(0,240) : "Workbook footprint"),rights:"unknown",rightsSource:"",rightsDate:"",comparable:false,sensitivityPct:10,terms:source?.ledger.terms??"purchase",comparator:"workbook",energyScope:"excluded",openEarly:"",openLate:"",depotDate:"",allOptionsReviewed:false,peakDay:"weekday",temporaryEnd:"",temporarySource:""};
}
export const decisions=["Evidence needed","Verify a condition","Reprice","Advance diligence","Suggest drop"] as const;
export type Decision=typeof decisions[number];
export type CalculationLine = {label:string; keys:Key[]; value:number|null; excluded?:boolean};
export type CalculationTrace = {annual:CalculationLine[]; throughput:CalculationLine[]; total:number|null; hours:number|null; perHour:number|null};
export function verifiedZeroFit(c:Inputs) {
  const stalls=c.evidence.stalls;
  return c.values.stalls===0 && c.allOptionsReviewed && stalls?.status==="verified" && Boolean(stalls.source.trim() && stalls.date);
}
export function calculate(c:Inputs, trace?:CalculationTrace) {
  const v=c.values, missing:string[]=[];
  function need(key:Key, positive=false) {
    const x=v[key];
    if(x===null || !Number.isFinite(x) || (positive && x<=0)) {missing.push(fields[key].label);return 0;}
    return x;
  }
  const hours=(host:number,own:number,required:number)=>Math.min(required,host+own);
  const week=need("weekdayHours"),end=need("weekendHours"),hostWeek=need("hostWeek"),hostEnd=need("hostEnd"),ownWeek=need("ownWeek"),ownEnd=need("ownEnd");
  const days=need("days",true), coveredWeek=hours(hostWeek,ownWeek,week),coveredEnd=hours(hostEnd,ownEnd,end);
  if(hostWeek+ownWeek>week || hostEnd+ownEnd>end) missing.push("Align host and Moove coverage with the required hours");
  const operatingHours=days*(5*coveredWeek+2*coveredEnd)/7;
  const delivered=need("energy",true), efficiency=need("efficiency",true)/100, stalls=need("stalls"),supply=need("supply"),siteLoad=need("load"),charger=need("charger",true);
  const kw=Math.min(Math.max(0,supply-siteLoad)*efficiency,stalls*charger);
  const dwell=need("dwell",true), demand=need("demand"), uptime=need("uptime")/100;
  const stallLimit=stalls*60/dwell*uptime, powerLimit=kw/delivered*uptime;
  const perHour=Math.min(demand,stallLimit,powerLimit);
  const throughputKnown=missing.length===0;
  const sessions=throughputKnown?operatingHours*perHour:null;
  const peakHours=v.peak!=null && v.peakCover!=null ? Math.min(v.peak,v.peakCover,c.peakDay==="weekend"?coveredEnd:coveredWeek) : null;
  const peakSessions=throughputKnown && peakHours!=null ? Math.floor(peakHours*perHour) : null;
  const hostAnnual=days*(5*hostWeek+2*hostEnd)/7;
  const ownAnnual=days*(5*ownWeek+2*ownEnd)/7;
  const labor=(ownAnnual ? ownAnnual*need("posts",true)*need("wage") : 0)+(hostAnnual ? hostAnnual*need("hostFee") : 0);
  const rate=need("rate")/100, term=need("years",true);
  const recovery=annualRecovery(rate,term);
  const capital=need("build")+need("upgrade")+need("conversion"), interruption=need("interruption");
  const retained=need("cash")-need("loss"), fixed=need("fixed"),tax=need("tax")/100;
  const utility=c.energyScope==="included" ? (sessions??0)*delivered/efficiency*need("energyRate") + need("billedPeak")*12*need("demandRate") : 0;
  const perSessionEnergy=c.energyScope==="included" && efficiency>0 && v.energyRate!=null ? delivered*v.energyRate/efficiency:0;
  const investment=(capital+interruption)*recovery, infrastructureTax=capital*tax;
  const beforeProperty=investment+infrastructureTax+fixed+utility+labor-retained;
  const closing=c.terms==="purchase"?need("closing")/100:0;
  const factor=c.terms==="purchase" ? recovery*(1+closing):12;
  const price=c.terms==="purchase"?v.ask:v.rent;
  const siteCost = sessions && sessions > 0 && !missing.length && price != null
    ? costPerCompletedCharge(beforeProperty + price * factor, sessions) : null;
  if(trace){
    const line=(label:string,value:number,keys:Key[],excluded=false):CalculationLine=>({
      label,keys,excluded,value:excluded || !Number.isFinite(value) || keys.some(k=>v[k]==null || missing.includes(fields[k].label))?null:value
    });
    const laborKeys:Key[]=["days","ownWeek","ownEnd","hostWeek","hostEnd"];
    if(ownAnnual)laborKeys.push("posts","wage");
    if(hostAnnual)laborKeys.push("hostFee");
    trace.annual=[
      c.terms==="purchase"?line("Purchase and closing costs",(price??0)*factor,["ask","closing","rate","years"]):line("Annual rent",(price??0)*factor,["rent"]),
      line("Construction and interruption",investment,["build","upgrade","conversion","interruption","rate","years"]),
      line("Infrastructure tax",infrastructureTax,["build","upgrade","conversion","tax"]),
      line("Staffing",labor,laborKeys),
      line("Upkeep, insurance and supervision",fixed,["fixed"]),
      line("Electricity and demand charges",sessions==null?NaN:utility,["energyRate","billedPeak","demandRate","energy","efficiency"],c.energyScope==="excluded"),
      line("Retained operating cash",-retained,["cash","loss"])
    ];
    trace.throughput=[line("Fleet demand",demand,["demand"]),line("Stall turnover",stallLimit,["stalls","dwell","uptime"]),
      line("Deliverable power",powerLimit,["supply","load","efficiency","stalls","charger","energy","uptime"])];
    trace.hours=line("Staffed hours",operatingHours,["days","hostWeek","hostEnd","ownWeek","ownEnd","weekdayHours","weekendHours"]).value;
    trace.perHour=throughputKnown?perHour:null;
    trace.total=trace.annual.every(row=>row.excluded || row.value!=null)?beforeProperty+(price??0)*factor:null;
  }
  const depot=need("depot",true);
  const room=sessions && sessions>0 && !missing.length ? depot*sessions-beforeProperty:null;
  const ceiling=room==null?null:Math.max(0,room/factor);
  const offer=ceiling==null?null:c.terms==="purchase" && v.assetCap!=null ? Math.min(ceiling,v.assetCap):ceiling;
  const diff=siteCost!=null && depot>0 ? siteCost-depot:null;
  const annualGap=room!=null && room<0 ? -room:0;
  const yearOne=siteCost==null || price==null?null:capital+interruption+fixed+capital*tax+utility+labor-retained+(c.terms==="purchase"?price*(1+closing):12*price);
  const early=(date:string) => {
    if(!date || !c.depotDate || sessions==null || v.shortfall==null) return null;
    const daysBefore=Math.max(0,(Date.parse(c.depotDate)-Date.parse(date))/86400000);
    return Math.floor(daysBefore*Math.min(sessions/365,v.shortfall));
  };
  const earlyMin=early(c.openLate),earlyMax=early(c.openEarly);
  const temporaryMonths=c.temporaryEnd && c.openLate && c.depotDate && c.temporarySource.trim() && earlyMin && v.temporary!=null
    ? Math.max(0,(Math.min(Date.parse(c.temporaryEnd),Date.parse(c.depotDate))-Date.parse(c.openLate))/(86400000*365/12)):null;
  const avoidedTemp=temporaryMonths==null || v.temporary==null ? null:temporaryMonths*v.temporary;
  const neededSessions=sessions && room!=null && price!=null && depot>perSessionEnergy
    ? Math.max(0,(beforeProperty-sessions*perSessionEnergy+price*factor)/(depot-perSessionEnergy)):null;
  const budgetAtAsk=room!=null && price!=null?room-price*factor:null;
  const upgradeLimit=budgetAtAsk!=null && v.upgrade!=null && recovery+tax>0?v.upgrade+budgetAtAsk/(recovery+tax):null;
  let decision:Decision="Evidence needed", next="";
  const confirmed=(key:Key)=>Boolean(c.evidence[key]?.source.trim() && c.evidence[key]?.date && c.evidence[key]?.status!=="assumed");
  if(verifiedZeroFit(c)){
    decision="Suggest drop";next="The site-wide review found no usable charging layout. Submit the source and reason for drop approval.";
  }else if(c.rights==="unavailable"){
    decision=c.allOptionsReviewed && c.rightsSource.trim() && c.rightsDate?"Suggest drop":"Verify a condition";next="Check an alternative controlled footprint or document why every layout is unavailable.";
  }else if(c.rights!=="controlled" || !c.rightsSource.trim() || !c.rightsDate){
    next="Obtain the measured layout and written rights to the stalls, aisle and hours.";decision="Verify a condition";
  }else if(missing.length){next="Confirm "+missing[0]+".";}
  else if(!sessions){next="Verify the service, operating window and fleet demand needed to complete a charge.";}
  else if(price==null){next=c.terms==="purchase"?"Confirm the assets and asking price.":"Obtain the monthly rent and lease term.";}
  else if(diff!=null && diff>1e-8){
    decision=room!=null && room>=0?"Reprice":"Verify a condition";
    const belowFloor=room!=null && v.floorTerms!=null && confirmed("floorTerms") && room<v.floorTerms*factor;
    const economicsProved=c.comparator==="local" && c.comparable && ["depot","stalls","supply","demand","build","cash","loss","upgrade","fixed"].every(k=>confirmed(k as Key));
    if(c.allOptionsReviewed && belowFloor && economicsProved){
      decision="Suggest drop";next="The documented minimum terms exceed parity across the reviewed alternatives. Submit the case for human review.";
    }else next=annualGap>0?"Close the annual gap of "+amounts(annualGap)+" even at zero property cost.":"Test "+amounts(ceiling)+(c.terms==="lease"?" per month":"")+" with the owner.";
  }else if(c.comparator==="workbook" || !c.comparable || !confirmed("depot")){
    decision="Verify a condition";next="Obtain the local depot comparison on the same energy and session basis.";
  }else if(!earlyMin || !peakSessions){decision="Verify a condition";next="Verify staffed peak demand and both opening windows to establish earlier charging slots.";}
  else {
    const crucial:Key[]=["stalls","supply","load","demand","cash","build","upgrade","loss","fixed","energy","shortfall",...(c.terms==="purchase"?["ask"]:["rent"]) as Key[],...(ownAnnual?["wage","posts","ownWeek","ownEnd"] as Key[]:[]),...(hostAnnual?["hostFee","hostWeek","hostEnd"] as Key[]:[])];
    const first=crucial.find(key=> !confirmed(key));
    decision=first?"Verify a condition":"Advance diligence";next=first?"Obtain site evidence for "+fields[first].label+".":"Verify the proposed terms and closing conditions.";
  }
  const hostLimit=room!=null && price!=null && hostAnnual>0 && v.hostFee!=null ? v.hostFee+(room-price*factor)/hostAnnual:null;
  return {siteCost,depot:v.depot,difference:diff,perKwh:siteCost!=null && delivered>0?siteCost/delivered:null,sessions,peakSessions,earlyMin,earlyMax,ceiling,offer,
    yearOne,annualGap,hostLimit,neededSessions,upgradeLimit,avoidedTemp,decision,next,missing,uncovered:Math.max(0,(week-coveredWeek)*5+(end-coveredEnd)*2),opening:[c.openEarly,c.openLate].filter(Boolean).join(" – ")};
}
// This is a one-input-at-a-time range, with all other case assumptions held fixed.
export function diligenceDrivers(c:Inputs, baseline=calculate(c)) {
  if(baseline.difference==null)return [];
  const drivers:Key[]=[c.terms==="lease"?"rent":"ask","stalls","build","upgrade","conversion","loss","cash","wage","hostFee","fixed"];
  return drivers.flatMap(key=>{
    const value=c.values[key];
    if(value==null || value===0 || c.evidence[key]?.status==="verified")return [];
    const delta=Math.abs(value)*c.sensitivityPct/100;
    const low=Math.max(fields[key].min,key==="stalls"?Math.floor(value-delta):value-delta);
    const high=Math.min(fields[key].max,key==="stalls"?Math.ceil(value+delta):value+delta);
    const gap=(v:number)=>calculate({...c,values:{...c.values,[key]:v}}).difference;
    const first=gap(low),second=gap(high);
    if(first==null || second==null || Math.abs(first-second)<0.005)return [];
    const best=Math.min(first,second),worst=Math.max(first,second);
    return [{key,low,high,best,worst,flips:best<=0 && worst>0}];
  }).sort((a,b)=>Number(b.flips)-Number(a.flips) || (b.worst-b.best)-(a.worst-a.best));
}
export type Result=ReturnType<typeof calculate>;
export type SavedCase={id:string;revision:number;name:string;author:string;at:string;model:string;sourceRevision:string;inputs:Inputs;result:Result & {network?:ReturnType<typeof import("./reference").networkReference>};selected:boolean};
