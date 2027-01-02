import { evaluate, type CashBridge, type Economics, type Structure } from "./economics.ts";
import type { PacketReport } from "./packet";

export const structures: Record<Structure,string> = {
  purchase:"Property purchase", combined:"Land and business", leasehold:"Business and leasehold", "area-lease":"Charging area lease"
};
export const stages = ["Before pricing","In diligence","Before closing"] as const;
export const quoteStates = ["Unverified","Current","Historical","Assumption","Test"] as const;
export type Quote = { amount:number|null; status:typeof quoteStates[number]; party:string; scope:string; date:string; source:string };
export type Condition = { stage:typeof stages[number]; item:string; owner:string; due:string; status:"Open"|"Met"|"Failed"; evidence:string; action:string };
export type Option = {
  base:Economics;
  stress:Partial<Pick<Economics,"posts"|"volume"|"upgrade"|"stalls"|"cash"|"conversion"|"unitBuild"|"extraPerCharge">>;
  target:number|null; review:number|null;
  budgets:number[]; quotes:Quote[]; conditions:Condition[];
  rights:string; rationale:string; cashBasis:string; layout:string; terms:string;
  powerSource:string; powerStatus:"Estimate"|"Quoted"|"Verified"; loadKw:number|null;
  delayMonths:number|null; monthlyCarry:number|null;
  control:"Unconfirmed"|"Documented"; fit:"Assumed"|"Drawn"|"Measured";
  caseUrl?:string;
  sent?:{revision:number|null;date:string;record:string};
  approvalRef:string; limit:number|null; expiry:string; approvalScope:string;
};
export type Proposal = {
  version:1; asOf:string; decision:string; visit:string; benchmarkBasis:string; local:boolean;
  options:Option[]; selected:number;
  links:{label:string;url:string;image:boolean}[];
};
export type SiteIdentity = {site:string;name:string;address:string};

export function newOption(structure:Structure, seed:Partial<Economics>={}):Option {
  const area=structure==="area-lease";
  const base:Economics={price:null,cash:null,months:null,rate:null,closing:null,tax:null,stalls:null,
    posts:null,postCost:null,fixed:null,ports:null,perCharger:null,unitBuild:null,conversion:null,
    upgrade:null,sessionsPerStall:null,volume:100,benchmark:null,extraPerCharge:0,...seed,structure};
  if(area) base.cash=0;
  return {base,stress:{},target:null,review:null,budgets:[],quotes:[],rights:"",rationale:"",terms:"",
    approvalRef:"",approvalScope:"",expiry:"",limit:null,control:"Unconfirmed",fit:"Assumed",loadKw:null,
    layout:"",cashBasis:area?"Operator retains all operating income and expenses. Verify in writing.":"",
    powerSource:"",powerStatus:"Estimate",delayMonths:null,monthlyCarry:null,
    conditions:stages.map((stage,i)=>({stage,status:"Open",owner:"",due:"",evidence:"",action:"",
      item:["Check broker mandate, seller authority, measured access, operating plan and dispatch.",
        "Obtain scoped power cost and delivery date. Verify financials, survey and environmental reports.",
        "Resolve rights, deposits and closing conditions. Confirm definitive agreement approval."][i]}))};
}

export function newProposal(asOf:string, option=newOption("purchase")):Proposal {
  return {version:1,asOf,decision:"",visit:"",benchmarkBasis:"",local:false,options:[option],selected:0,links:[]};
}

export function safeLink(url:string) {
  try { const u=new URL(url);return u.protocol==="https:" && !u.username && !u.password && !/[\s<>]/.test(url); } catch {return false}
}
const numeric = ["price","months","rate","closing","tax","stalls","posts","postCost","fixed","ports","perCharger",
  "unitBuild","conversion","upgrade","sessionsPerStall","volume","benchmark","extraPerCharge"] as const;
const bridgeKeys: (keyof CashBridge)[]=["beforeRent","lostSales","avoidedCosts","reserve","oversight"];
const optionText=["rights","rationale","cashBasis","layout","terms","powerSource","approvalRef","expiry","approvalScope"] as const;
const stressKeys=["posts","volume","upgrade","stalls","conversion","unitBuild","extraPerCharge"] as const;
function check(ok:unknown, field:string):asserts ok {
  if(!ok)throw new Error("Invalid proposal field: "+field);
}
function keys(x:unknown, fields:readonly string[]):asserts x is Record<string,unknown> {
  check(x && typeof x==="object" && !Array.isArray(x) && Object.keys(x).every(k=>fields.includes(k)),"unexpected data");
}
function str(x:unknown){return typeof x==="string" && x.length<=2400 && !x.includes("\0")}
function num(x:unknown,negative=false) {return x===null || (typeof x==="number" && Number.isFinite(x) && (negative||x>=0) && Math.abs(x)<=1e12)}
function list(x:unknown,max:number):asserts x is unknown[]{check(Array.isArray(x) && x.length<=max,"list length")}
function date(x:string) {return str(x) && (!x || (/^\d{4}-\d{2}-\d{2}$/.test(x) && Number.isFinite(Date.parse(x)) && new Date(x).toISOString().startsWith(x)))}
function cashCheck(x:unknown){
  if(num(x,true))return;
  keys(x,bridgeKeys);check(bridgeKeys.every(k=>num(x[k],k==="beforeRent")),"cash bridge");
}

/** The client can save assumptions and references, never an outcome, approver identity or computed value. */
export function parseProposal(input:unknown):Proposal {
  keys(input,["version","asOf","decision","visit","benchmarkBasis","local","options","selected","links"]);
  const p=input as Proposal;
  check(p.version===1 && date(p.asOf) && !!p.asOf && str(p.decision) && str(p.visit) && str(p.benchmarkBasis)
    && typeof p.local==="boolean","proposal");
  list(p.options,8);list(p.links,20);
  check(Number.isInteger(p.selected) && p.selected>=0 && p.selected<p.options.length,"selected option");
  for(const link of p.links){
    keys(link,["label","url","image"]);
    check(str(link.label)&&str(link.url)&&safeLink(link.url)&&typeof link.image==="boolean","HTTPS evidence link");
  }
  for(const o of p.options){
    keys(o,[...optionText,"caseUrl","sent","base","stress","target","review","budgets","quotes","conditions","powerStatus","loadKw","delayMonths","monthlyCarry","control","fit","limit"]);
    check(o.caseUrl===undefined || o.caseUrl==="" || str(o.caseUrl)&&safeLink(o.caseUrl),"private acquisition case");
    if(o.sent!==undefined){
      keys(o.sent,["revision","date","record"]);
      const sent=o.sent;
      check(sent.revision!==null && Number.isSafeInteger(sent.revision) && sent.revision>0 && !!sent.date && date(sent.date) &&
        str(sent.record) && safeLink(sent.record),"prior issue record, date and revision");
    }
    check(optionText.every(k=>str(o[k])) && date(o.expiry) && (!o.approvalRef || safeLink(o.approvalRef)),"option details, expiry or approval link");
    check(["Unconfirmed","Documented"].includes(o.control) && ["Assumed","Drawn","Measured"].includes(o.fit)
      && ["Estimate","Quoted","Verified"].includes(o.powerStatus),"evidence status");
    check([o.target,o.review,o.limit,o.loadKw,o.delayMonths,o.monthlyCarry].every(v=>num(v)),"cost or load");
    const b=o.base;
    keys(b,[...numeric,"cash","structure","rent"]);
    check(Object.hasOwn(structures,b.structure) && numeric.every(k=>k==="extraPerCharge" && b[k]===undefined || num(b[k],k==="extraPerCharge")),"economic assumption");
    cashCheck(b.cash);
    keys(o.stress,[...stressKeys,"cash"]);
    for(const k of stressKeys)if(k in o.stress)check(num(o.stress[k],k==="extraPerCharge"),k);
    if("cash" in o.stress)cashCheck(o.stress.cash);
    check(b.structure!=="area-lease" || (b.cash===0 && (!("cash" in o.stress)||o.stress.cash===0)),"area lease cash");
    if(b.rent!==undefined){
      list(b.rent,24);check(["leasehold","area-lease"].includes(b.structure) || !b.rent.length,"rent on purchase");
      for(const step of b.rent){
        keys(step,["months","monthly","taxPct","extras","escalationPct","renewal"]);
        check(Number.isInteger(step.months)&&step.months>=1&&step.months<=1200&&[step.monthly,step.taxPct,step.extras,step.escalationPct].every(v=>num(v))
          && (step.renewal===undefined || typeof step.renewal==="boolean"),"rent schedule");
      }
    }
    list(o.budgets,8);check(o.budgets.every(v=>v!==null && num(v)),"power budgets");
    list(o.quotes,15);
    for(const q of o.quotes){
      keys(q,["amount","status","party","scope","date","source"]);
      check(num(q.amount) && quoteStates.includes(q.status) && str(q.party) && str(q.scope) && date(q.date) && str(q.source),"price evidence");
    }
    list(o.conditions,30);
    for(const c of o.conditions){
      keys(c,["stage","item","owner","due","status","evidence","action"]);
      check(stages.includes(c.stage) && ["Open","Met","Failed"].includes(c.status) && date(c.due) &&
        [c.item,c.owner,c.evidence,c.action].every(str) && (c.status!=="Met" || c.evidence.trim()),"condition or missing evidence");
    }
  }
  check(JSON.stringify(p).length<=60000,"proposal too large");
  return p;
}

export function readTransfer(input:unknown,site:string):Proposal {
  keys(input,["site","data"]);
  if(input.site!==site)throw new Error("This file belongs to a different property.");
  return parseProposal(input.data);
}

export function quoteSummary(o:Option) {
  const current=o.quotes.filter(q=>q.status==="Current"&&q.amount!==null);
  const groups=new Map<string,Set<number>>();
  for(const q of current){
    const key=JSON.stringify([q.party,q.scope].map(s=>s.trim().toLowerCase()));
    if(!groups.has(key))groups.set(key,new Set());
    groups.get(key)!.add(q.amount!);
  }
  const conflict=Array.from(groups.values()).some(group=>group.size>1);
  const incomplete=current.some(q=>![q.party,q.scope,q.source,q.date].every(s=>s.trim()));
  return {conflict,incomplete,multiple:groups.size>1,
    ask:!conflict && !incomplete && groups.size===1?current[0].amount:null};
}
export const dollars=(v:number|null|undefined)=>v==null?"Unknown":v.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2});
export function powerGrid(o:Option) {
  return Array.from(new Set([...o.budgets,o.base.upgrade,o.stress.upgrade].filter((v):v is number=>v!=null))).sort((a,b)=>a-b);
}
/** Keep changes visible even where the original authorization reference was copied. */
export function changesSince(before:Option,after:Option){
  const compared: [string,unknown,unknown][]=[
    ["opening or target",[before.base.price,before.target,before.review],[after.base.price,after.target,after.review]],
    ["footprint or control",[before.layout,before.fit,before.control,before.rights,before.base.stalls],[after.layout,after.fit,after.control,after.rights,after.base.stalls]],
    ["power budget or scope",[before.base.upgrade,before.loadKw,before.powerSource,before.powerStatus],[after.base.upgrade,after.loadKw,after.powerSource,after.powerStatus]],
    ["quote evidence",before.quotes,after.quotes],["terms or conditions",[before.terms,before.conditions],[after.terms,after.conditions]],
    ["downside",before.stress,after.stress],
    ["authority reference",[before.limit,before.expiry,before.approvalRef,before.approvalScope],[after.limit,after.expiry,after.approvalRef,after.approvalScope]],
    ["operating assumptions",{...before.base,price:null,upgrade:null,stalls:null},{...after.base,price:null,upgrade:null,stalls:null}]
  ];
  return compared.filter(([,a,b])=>JSON.stringify(a)!==JSON.stringify(b)).map(([label])=>label);
}
export function issues(p:Proposal,o:Option):string[]{
  const notes:string[]=[];
  const q=quoteSummary(o);
  if(o.quotes.some(q=>q.status==="Current" && q.date>p.asOf))notes.push("Check the effective date of the current quote.");
  if(q.conflict)notes.push("Conflicting current prices for the same rights.");
  if(q.multiple)notes.push("Multiple seller packages. Confirm one comparable quote.");
  if(q.incomplete)notes.push("Confirm quote scope, seller, date and source.");
  if(o.expiry && o.expiry<p.asOf)notes.push("The referenced authority has expired.");
  if((o.approvalRef||o.limit!=null) && (!o.approvalRef || !o.approvalScope.trim() || !o.expiry || o.limit==null))notes.push("Check the approval source, scope, amount and expiry.");
  if(o.control!=="Documented")notes.push("Confirm site control.");
  if(o.fit!=="Measured"||!o.layout.trim())notes.push("Verify the measured footprint and access.");
  if(!p.local || !p.benchmarkBasis.trim())notes.push("Verify the local depot comparison.");
  if(!Object.keys(o.stress).length)notes.push("Set a downside case.");
  if(o.powerStatus!=="Estimate"&&(!o.powerSource.trim()||!o.loadKw))notes.push("Attach the power scope and load.");
  if(!o.cashBasis.trim())notes.push("Explain the cash assumption.");
  if(!p.visit.trim())notes.push("Add visit evidence and dispatch basis.");
  if(!o.conditions.some(c=>c.stage==="Before pricing")||o.conditions.some(c=>c.stage==="Before pricing"&&(c.status!=="Met"||!c.evidence.trim())))notes.push("Resolve pre-pricing conditions.");
  if(o.conditions.some(c=>c.status==="Failed"))notes.push("A condition failed. Review terms or exit.");
  const downside=evaluate(o.base,o.stress);
  const plan=evaluate(o.base);
  if(!plan.ok||!downside.ok)notes.push("Complete the operating inputs.");
  else if(!plan.result.passes || !downside.result.passes)notes.push("Reprice or obtain funding to restore parity.");
  const comparable = plan.ok && o.base.structure==="area-lease" ? plan.result.monthlyEquivalent : o.base.price;
  if(o.review!=null && comparable!=null && comparable>=o.review)notes.push("Opening meets or exceeds the review trigger.");
  if(o.limit!=null && comparable!=null && comparable>o.limit)notes.push("Above the referenced limit.");
  return notes;
}
export function toReport(p:Proposal,id:SiteIdentity,revision:string,provenance:string,includeSiblings=true):PacketReport {
  const o=p.options[p.selected], q=quoteSummary(o), warnings=issues(p,o);
  const evidence=o.quotes.map(v=>[v.status,dollars(v.amount),v.party,v.scope,v.date,v.source].filter(Boolean).join(" · ")).join("\n");
  const authority=o.approvalRef?"Referenced limit "+dollars(o.limit)+". "+o.approvalScope+" Verify the original decision against this revision.":"No authority recorded.";
  const prior=o.sent?"Prior issue on "+o.sent.date+" referenced revision "+o.sent.revision+". Confirm the original record.":"";
  const exposure=o.monthlyCarry!=null&&o.delayMonths!=null?"Delay exposure "+dollars(o.monthlyCarry*o.delayMonths)+" over "+o.delayMonths+" months.":"";
  return {...id,revision,asOf:p.asOf,base:o.base,downside:{...o.base,...o.stress},target:o.target,review:o.review,ask:q.ask,
    siteReview:{layout:o.layout,fit:o.fit,control:o.control,visit:p.visit,loadKw:o.loadKw,
      powerStatus:o.powerStatus,powerSource:o.powerSource,hasStress:Object.keys(o.stress).length>0},
    upgrades:powerGrid(o),otherPrices:o.quotes.flatMap(v=>v.amount!=null&&v.amount!==q.ask?[{label:v.scope||v.status,price:v.amount}]:[]),
    decision:p.decision,warnings,comparisons:includeSiblings?p.options.flatMap((_,i)=>i===p.selected?[]:[toReport({...p,selected:i},id,revision,provenance,false)]):[],rights:o.rights,priceEvidence:evidence,rationale:[o.rationale,o.cashBasis].filter(Boolean).join(" "),
    visit:[p.visit,o.fit,o.layout].filter(Boolean).join(" "),authority:[authority,prior].filter(Boolean).join(" "),expiry:o.expiry,
    terms:[o.terms,o.powerStatus,o.loadKw?o.loadKw+" kW":"",o.powerSource,exposure].filter(Boolean).join(" · "),
    conditions:o.conditions.map(c=>({...c,item:[c.item,c.evidence,c.action].filter(Boolean).join(" — ")})),
    sources:[...p.links.filter(l=>!l.image),
      ...(o.caseUrl&&safeLink(o.caseUrl)?[{label:"Private acquisition case",url:o.caseUrl}]:[]),
      ...(o.sent&&safeLink(o.sent.record)?[{label:"Prior issue record",url:o.sent.record}]:[]),
      ...(safeLink(o.approvalRef)?[{label:"Approval record",url:o.approvalRef}]:[])],
    evidence:p.links.filter(l=>l.image),provenance:[provenance,p.benchmarkBasis].join(" · "),
    alternative:p.options.filter(a=>a!==o).map(a=>structures[a.base.structure]+" at "+dollars(a.base.price)+". "+a.rationale).join(" ")};
}
