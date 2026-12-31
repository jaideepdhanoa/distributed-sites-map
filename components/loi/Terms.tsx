"use client";

import type { ReactNode } from "react";
import { evaluate, type Economics, type CashBridge, type RentStep } from "@/lib/loi/economics";
import { stages, quoteStates, quoteSummary, dollars, type Option, type Proposal } from "@/lib/loi/proposal";
import s from "./Offers.module.css";

export type Edit = {option:Option; change:(change:Partial<Option>)=>void; proposal:Proposal; update:(change:Partial<Proposal>)=>void};

export function Amount({label,n,set,hint}:{label:string;n:number|null|undefined;set:(n:number|null)=>void;hint?:string}){
  return <label>{label}<input type="number" step="any" inputMode="decimal" className="field" value={n??""} placeholder={hint||"Unknown"}
    onChange={e=>set(e.target.value===""?null:e.target.valueAsNumber)}/></label>;
}
function Text({label,v,set,kind="short"}:{label:string;v:string;set:(v:string)=>void;kind?:"date"|"long"|"short"}){
  return <label>{label}{kind==="long"?<textarea rows={3} maxLength={2400} className="field" value={v} onChange={e=>set(e.target.value)}/>:
    <input className="field" type={kind==="date"?"date":"text"} maxLength={2400} value={v} onChange={e=>set(e.target.value)}/>}</label>;
}
export function Choice<T extends string>({label,v,options,set}:{label:string;v:T;options:readonly T[];set:(v:T)=>void}){
  return <label>{label}<select className="secondary" value={v} onChange={e=>set(e.target.value as T)}>{options.map(x=><option key={x}>{x}</option>)}</select></label>;
}
export function Section({title,children}:{title:string;children:ReactNode}){
  return <section className={s.part}><h4>{title}</h4>{children}</section>;
}
const without=<T,>(items:T[],i:number)=>items.filter((_,j)=>i!==j);
const replace=<T,>(items:T[],i:number,patch:Partial<T>)=>items.map((item,j)=>j===i?{...item,...patch}:item);

export function Commercial({option:o,change,proposal:p,update}:Edit){
  const area=o.base.structure==="area-lease", quotes=quoteSummary(o);
  return <>
    <Section title="Negotiating position">
      <div className={s.grid}>
        <Amount label={area?"Starting rent / mo":"Opening price"} n={o.base.price} set={price=>change({base:{...o.base,price}})}/>
        <Amount label={area?"Target all-in / mo":"Target price"} n={o.target} set={target=>change({target})}/>
        <Amount label={area?"Review all-in / mo":"Return for review at"} n={o.review} set={review=>change({review})}/>
        <Text label="Effective date" kind="date" v={p.asOf} set={asOf=>update({asOf})}/>
      </div>
      <Text label="Decision requested" v={p.decision} kind="long" set={decision=>update({decision})}/>
      <Text label="Why this price and when to withdraw" kind="long" v={o.rationale} set={rationale=>change({rationale})}/>
      <Text label="Seller, assets, term, operating rights and consents" kind="long" v={o.rights} set={rights=>change({rights})}/>
      <Choice label="Control of this footprint" options={["Unconfirmed","Documented"] as const} v={o.control} set={control=>change({control})}/>
    </Section>
    <Section title="Price evidence">
      <p>Keep one seller package per structure. Mark superseded quotes historical. Only a documented current quote sets the asking price.</p>
      {quotes.ask!=null && <strong>Comparable ask {dollars(quotes.ask)}{quotes.ask>0&&o.base.price!=null?" · "+(100*(o.base.price/quotes.ask-1)).toFixed(1)+"% vs ask":""}</strong>}
      {o.quotes.map((q,i)=>{
        const edit=(patch:Partial<typeof q>)=>change({quotes:replace(o.quotes,i,patch)});
        return <div className={s.group} key={i}>
          <div className={s.grid}>
            <Amount label={area?"Base rent / mo":"Quoted or test price"} n={q.amount} set={amount=>edit({amount})}/>
            <Choice label="Basis" options={quoteStates} v={q.status} set={status=>edit({status})}/>
            <Text label="Seller or mandate" v={q.party} set={party=>edit({party})}/>
            <Text label="Asset scope and term" v={q.scope} set={scope=>edit({scope})}/>
          </div>
          <Text label="Source" v={q.source} set={source=>edit({source})}/>
          <Text label="Quote date" kind="date" v={q.date} set={date=>edit({date})}/>
          <button className="text-link" type="button" onClick={()=>change({quotes:without(o.quotes,i)})}>Remove price</button>
        </div>})}
      <button className="paper-btn" type="button" disabled={o.quotes.length>=15}
        onClick={()=>change({quotes:[...o.quotes,{status:"Unverified",date:"",source:"",amount:null,party:"",scope:""}]})}>Add price evidence</button>
    </Section>
    <Text label="Commercial terms, deposits, refund and exit rights" v={o.terms} kind="long" set={terms=>change({terms})}/>
  </>;
}

function Rent({base,set}:{base:Economics;set:(x:Partial<Economics>)=>void}){
  const rent=base.rent??[], area=base.structure==="area-lease", result=evaluate(base);
  if(!area&&base.structure!=="leasehold")return null;
  return <Section title="Rent and renewals">
    <p>{area?"Without a schedule the opening rent is flat and all-in. The first block uses the starting rent from Terms.":"Model both the upfront price and the ground lease. Include enough months to cover the operating term."} Each block restarts the annual increases.</p>
    {rent.map((step,i)=>{
      const edit=(patch:Partial<RentStep>)=>set({rent:replace(rent,i,patch)});
      return <div key={i} className={s.group}>
        <div className={s.grid}>
          <Amount label="Months" n={step.months} set={v=>edit({months:v??0})}/>
          {area&&!i?<Amount label="Starting rent / mo" n={base.price} set={price=>set({price})}/>:<Amount label="Rent / mo" n={step.monthly} set={monthly=>edit({monthly})}/>}
          <Amount label="Annual increase %" n={step.escalationPct} set={escalationPct=>edit({escalationPct})}/>
          <Amount label="Rent tax %" n={step.taxPct} set={taxPct=>edit({taxPct})}/>
          <Amount label="Other costs / mo" n={step.extras} set={extras=>edit({extras})}/>
          <label className={s.inline}><input className="check" type="checkbox" checked={!!step.renewal} onChange={e=>edit({renewal:e.target.checked})}/>Renewal</label>
        </div>
        <button className="text-link" type="button" onClick={()=>set({rent:rent.length===1?undefined:without(rent,i)})}>Remove block</button>
      </div>})}
    <button className="paper-btn" type="button" disabled={rent.length>=24} onClick={()=>set({rent:[...rent,{months:base.months||12,monthly:null,taxPct:0,extras:0,escalationPct:0}]})}>Add rent block</button>
    {result.ok&&<p>All-in equivalent <b>{dollars(result.result.monthlyEquivalent)}/mo</b>. {result.result.renewalMonths>0&&result.result.renewalMonths+" months require renewal."}</p>}
  </Section>;
}
const bridge:{[K in keyof CashBridge]:string}={beforeRent:"Normalized pre-rent cash",lostSales:"Lost sales",avoidedCosts:"Costs avoided",reserve:"Reserve",oversight:"Oversight"};
export function BusinessCash({cash,set}:{cash:Economics["cash"];set:(cash:Economics["cash"])=>void}){
  return <>
    {cash!==null && typeof cash==="object"?<>
      <div className={s.grid}>{(Object.keys(bridge) as (keyof CashBridge)[]).map(k=><Amount key={k} label={bridge[k]} n={cash[k]} set={v=>set({...cash,[k]:v})}/>)}</div>
      <button className="text-link" type="button" onClick={()=>set(null)}>Switch to annual total</button></>:<>
      <Amount label="Annual net operating cash before ground rent" n={cash} set={set}/>
      <button className="text-link" type="button" onClick={()=>set({beforeRent:cash,lostSales:null,avoidedCosts:null,reserve:null,oversight:null})}>Build from earnings and lost sales</button>
    </>}
  </>;
}
const fields={
  stalls:"Usable stalls",posts:"Staffed posts",sessionsPerStall:"Charges / stall / yr",volume:"Planned volume %",
  upgrade:"Net power work",conversion:"Conversion cost",unitBuild:"Build per stall",benchmark:"Depot $ / charge",
  extraPerCharge:"Route & tariff Δ / charge",months:"Operating months",rate:"Discount rate %",closing:"Closing costs %",
  tax:"Infrastructure tax %",fixed:"Fixed costs / yr",postCost:"Cost / post / yr",ports:"Stalls per charger",perCharger:"Upkeep / charger / yr"
};
export function Operating({option:o,change,proposal:p,update}:Edit){
  const b=o.base,set=(patch:Partial<Economics>)=>change({base:{...b,...patch}});
  return <>
    <Section title="Operating plan">
      <p>Enter dollar amounts and percentage points. Unknown inputs stay blank. Use the same energy and utilization basis as the depot.</p>
      <div className={s.grid}>{(Object.keys(fields) as (keyof typeof fields)[]).filter(k=>k!=="closing"||b.structure!=="area-lease").map(k=>
        <Amount key={k} label={fields[k]} n={b[k]} set={value=>set({[k]:value})}/>)}</div>
      <Text label="Depot source, cost scope and date" v={p.benchmarkBasis} set={benchmarkBasis=>update({benchmarkBasis})}/>
      <label className={s.inline}><input type="checkbox" className="check" checked={p.local} onChange={e=>update({local:e.target.checked})}/>Comparable local depot verified</label>
    </Section>
    <Rent base={b} set={set}/>
    <Section title="Retained operating cash">
      {b.structure==="area-lease"?<p>Operator keeps the operating income and losses. Moove receives zero business cash.</p>:<>
        <p>Keep losses negative. Adjust for remaining labor and reserves. Ground rent is deducted separately.</p>
        <BusinessCash cash={b.cash} set={cash=>set({cash})}/></>}
      <Text label="Financial period, evidence and adjustments" kind="long" v={o.cashBasis} set={cashBasis=>change({cashBasis})}/>
    </Section>
    <Section title="Utility scope and timing">
      <div className={s.grid}>
        <Choice label="Power cost basis" v={o.powerStatus} options={["Estimate","Quoted","Verified"] as const} set={powerStatus=>change({powerStatus})}/>
        <Amount label="Requested kW" n={o.loadKw} set={loadKw=>change({loadKw})}/>
        <Amount label="Delay in months" n={o.delayMonths} set={delayMonths=>change({delayMonths})}/>
        <Amount label="Monthly carry" n={o.monthlyCarry} set={monthlyCarry=>change({monthlyCarry})}/>
      </div>
      {o.monthlyCarry!=null&&o.delayMonths!=null&&<p>Delay exposure {dollars(o.monthlyCarry*o.delayMonths)} outside base cost.</p>}
      <Text label="Case, scope, customer works, source and delivery" kind="long" v={o.powerSource} set={powerSource=>change({powerSource})}/>
    </Section>
  </>;
}

export function Stress({option:o,change}:Edit){
  const override=(key:keyof Option["stress"],v:Economics["cash"])=>{
    const stress={...o.stress};
    if(v===null)delete stress[key];
    else if(key==="cash")stress.cash=v;
    else if(typeof v==="number")stress[key]=v;
    change({stress});
  };
  return <Section title="Joint downside">
    <p>Change several drivers together. Blank values follow the plan. Clearing a change returns that driver to the plan.</p>
    <div className={s.grid}>{(["stalls","posts","volume","upgrade","unitBuild","conversion","extraPerCharge"] as const).map(k=>
      <Amount key={k} label={fields[k]} hint={o.base[k]?.toString()} n={o.stress[k]} set={v=>override(k,v)}/>)}</div>
    {o.base.structure!=="area-lease"&&<BusinessCash cash={o.stress.cash??null} set={v=>override("cash",v)}/>}
    <button type="button" className="text-link" onClick={()=>change({stress:{}})}>Reset downside</button>
    <h4>Additional upgrade budgets</h4>
    <p>The plan and downside power amounts are included automatically.</p>
    {o.budgets.map((n,i)=><div className={s.row} key={i}><Amount label={"Power test "+(i+1)} n={n} set={v=>change({budgets:o.budgets.map((x,j)=>j===i?v??0:x)})}/>
      <button type="button" className="text-link" onClick={()=>change({budgets:without(o.budgets,i)})}>Remove</button></div>)}
    <button className="paper-btn" type="button" disabled={o.budgets.length>=8} onClick={()=>change({budgets:[...o.budgets,0]})}>Add budget</button>
  </Section>;
}

export function Diligence({option:o,change,proposal:p,update}:Edit){
  return <>
    <Section title="Visit and control">
      <Text label="Visit date, observations, route and dispatch evidence" kind="long" v={p.visit} set={visit=>update({visit})}/>
      <Choice label="Stall evidence" v={o.fit} options={["Assumed","Drawn","Measured"] as const} set={fit=>change({fit})}/>
      <Text label="Footprint, peak access, staffing and fallback" kind="long" v={o.layout} set={layout=>change({layout})}/>
    </Section>
    <Section title="Conditions and next actions">
      {o.conditions.map((c,i)=>{
        const edit=(patch:Partial<typeof c>)=>change({conditions:replace(o.conditions,i,patch)});
        return <div key={i} className={s.group}>
          <div className={s.grid}><Choice label="Due by" v={c.stage} options={stages} set={stage=>edit({stage})}/>
          <Choice label="Status" v={c.status} options={["Open","Met","Failed"] as const} set={status=>edit({status})}/></div>
          <Text label="What must be confirmed" kind="long" v={c.item} set={item=>edit({item})}/>
          <div className={s.grid}><Text label="Owner" v={c.owner} set={owner=>edit({owner})}/><Text label="Deadline" kind="date" v={c.due} set={due=>edit({due})}/></div>
          <Text label="Evidence required to mark met" v={c.evidence} set={evidence=>edit({evidence})}/>
          <Text label="If unresolved" v={c.action} set={action=>edit({action})}/>
          <button className="text-link" type="button" onClick={()=>change({conditions:without(o.conditions,i)})}>Remove condition</button>
        </div>})}
      <button className="paper-btn" type="button" disabled={o.conditions.length>=30} onClick={()=>change({conditions:[...o.conditions,{stage:"In diligence",item:"",owner:"",status:"Open",due:"",evidence:"",action:""}]})}>Add condition</button>
    </Section>
    <Section title="Gate 3 decision reference">
      <p>Reference only. Saving this draft grants no authority. Verify the signed decision against this revision and obtain separate final approval.</p>
      <Text label="Private acquisition case (HTTPS)" v={o.caseUrl??""} set={caseUrl=>change({caseUrl})}/>
      <Text label="Approval record (HTTPS)" v={o.approvalRef} set={approvalRef=>change({approvalRef})}/>
      <Text label="Scope and revision covered" v={o.approvalScope} set={approvalScope=>change({approvalScope})}/>
      <div className={s.grid}><Amount label={o.base.structure==="area-lease"?"All-in limit / mo":"Recorded limit"} n={o.limit} set={limit=>change({limit})}/>
      <Text label="Expires" kind="date" v={o.expiry} set={expiry=>change({expiry})}/></div>
    </Section>
    <Section title="Prior correspondence">
      <p>Link the exact version previously issued outside the app. This records evidence only. It cannot issue a letter.</p>
      {o.sent ? <>
        <Amount label="Prior revision number" n={o.sent.revision} set={revision=>change({sent:{...o.sent!,revision}})}/>
        <Text label="Date issued" kind="date" v={o.sent.date} set={date=>change({sent:{...o.sent!,date}})}/>
        <Text label="Sent copy (HTTPS)" v={o.sent.record} set={record=>change({sent:{...o.sent!,record}})}/>
        <button type="button" className="text-link" onClick={()=>change({sent:undefined})}>Remove reference</button>
      </>:<button type="button" className="paper-btn" onClick={()=>change({sent:{revision:null,date:"",record:""}})}>Link prior issue</button>}
    </Section>
    <Section title="Sources for this site">
      {p.links.map((l,i)=>{
        const edit=(patch:Partial<typeof l>)=>update({links:replace(p.links,i,patch)});
        return <div key={i} className={s.group}>
          <Text label="Source name" v={l.label} set={label=>edit({label})}/><Text label="HTTPS link" v={l.url} set={url=>edit({url})}/>
          <label className={s.inline}><input type="checkbox" className="check" checked={l.image} onChange={e=>edit({image:e.target.checked})}/>Aerial, plan or visit photo</label>
          <button type="button" className="text-link" onClick={()=>update({links:without(p.links,i)})}>Remove source</button>
        </div>})}
      <button className="paper-btn" type="button" disabled={p.links.length>=20} onClick={()=>update({links:[...p.links,{label:"",url:"",image:false}]})}>Add source</button>
    </Section>
  </>;
}
