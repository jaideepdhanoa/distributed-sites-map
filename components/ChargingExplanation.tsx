"use client";
import { costPerCompletedCharge } from "@/lib/charging/costPerCharge";
import {useEffect,useRef,useState,type ReactNode} from "react";
import {amounts,diligenceDrivers,fields,groups,keys,type CalculationLine,type CalculationTrace,type Evidence,type Inputs,type Key,type Result} from "@/lib/charging/model";
import {LedgerNumber} from "./LedgerNumber";
import {planning,sourceValue} from "@/lib/charging/evidence";
import type {networkReference} from "@/lib/charging/reference";
import {calibrationLabel,calibrationSource} from "@/lib/charging/calibration";

const number=(value:number|null,places=1)=>value==null?"Pending":value.toLocaleString("en-US",{maximumFractionDigits:places});
const money=(value:number|null,places=2)=>value==null?"Pending":amounts(value,places);
const signed=(value:number)=> (value>0?"+":"")+money(value);
const status=(value:number|null,e:Evidence)=>value==null?"Missing":e.status==="assumed" && e.source===calibrationSource?calibrationLabel:({assumed:"Assumed",quoted:"Quoted",verified:"Verified"}[e.status]);
type Props={
  draft:Inputs;seed:Inputs;result:Result;trace:CalculationTrace;reference:ReturnType<typeof networkReference>;
  referenceBasis:string;priorNetwork:number|null;baseline:Result;trial:boolean;onTrial:(key:Key,value:number|null)=>void; reset:()=>void;
  reviewSource:(key:Key)=>void;stale:boolean;author?:string;legacy:boolean;
  header?:ReactNode;higher?:{cost:number|null;upgrade:number;label:string};depotLabel:string;
};
const primaryInputs:Key[]=["stalls","ask","rent","upgrade","build","conversion","cash","loss"];
const secondaryInputs:Key[]=["fixed","posts","rate","years","closing","tax","dwell","demand"];
export function ChargingExplanation({draft,seed,result:r,trace,reference,referenceBasis,priorNetwork,baseline,trial,onTrial,reset,reviewSource,stale,author,legacy,header,higher,depotLabel}:Props){
  const [inspect,setInspect]=useState<Key|null>(null);
  const inspector=useRef<HTMLElement>(null);
  const [focusInput,setFocusInput]=useState(0);
  // A cost-per-charge link lands on the headline once the case has rendered.
  useEffect(()=>{if(window.location.hash==="#cost")document.getElementById("cost")?.scrollIntoView({block:"start"});},[]);
  useEffect(()=>{if(focusInput){inspector.current?.scrollIntoView({block:"center"});inspector.current?.querySelector("select")?.focus({preventScroll:true});}},[focusInput]);
  function chip(key:Key){
    return <button type="button" className="text-link" key={key} onClick={()=>{choose(key);setFocusInput(n=>n+1);}}>{fields[key].label}</button>;
  }
  const sensitivities=diligenceDrivers(draft,r);
  const maxAnnual=Math.max(0,...trace.annual.map(row=>Math.abs(row.value??0)));
  const material=new Set<Key>(["days","hostWeek","ownWeek","hostEnd","ownEnd","weekdayHours","weekendHours","depot",...trace.annual.filter(row=>!row.excluded).flatMap(row=>row.keys),...trace.throughput.flatMap(row=>row.keys)]);
  const counts:Record<string,number>={Verified:0,Quoted:0,Assumed:0,Missing:0};
  let overrides=0;
  for(const k of material){
    const src=sourceValue(draft,k);
    counts[status(src.value,src.evidence)]++;
    if(draft.sourceValues?.[k])overrides++;
  }
  function line(row:CalculationLine,hourly=false){
    const limiting=hourly && trace.perHour!=null && row.value===trace.perHour;
    return <div className="calc-item" key={row.label}><div className="calc-item-head"><span>{row.label}{limiting && <small>Limits throughput</small>}</span>
      {!hourly && maxAnnual>0 && row.value!=null && <span aria-hidden="true" className="calc-bar"><i className={row.value<0?"offset":""} style={{width:Math.abs(row.value)/maxAnnual*100+"%"}}/></span>}
      <b>{row.excluded?"Excluded":hourly?number(row.value,2):money(row.value,0)}{!hourly && !row.excluded && row.value!=null && !!r.sessions && <small>{money(costPerCompletedCharge(row.value, r.sessions))} / charge</small>}</b></div>
      <div className="calc-inputs">{row.keys.map(chip)}</div></div>;
  }
  function control(k:Key,primary:boolean){
    const src=sourceValue(draft,k);
    const unit=k==="stalls" || k==="posts"?"count":k==="years"?"years":["rate","closing","tax"].includes(k)?"percent":k==="dwell" || k==="demand"?"count":"money";
    return <div key={k} className={primary?"ledger-control":"ledger-secondary"}>
      <LedgerNumber label={fields[k].label+" · trial"} caption={fields[k].label} value={draft.values[k]} unit={unit}
        scale={{base:src.value,fallback:k==="stalls"?12:unit==="percent"?10:unit==="years"?10:unit==="count"?10:250000,limit:fields[k].max,negative:k==="cash"}}
        valid={n=>Number.isFinite(n) && n>=fields[k].min && n<=fields[k].max && (!(k==="stalls" || k==="posts") || Number.isInteger(n))} onValue={n=>onTrial(k,n)}/>
      <small>{status(src.value,src.evidence)}</small></div>;
  }
  const missing=keys.filter(k=>r.missing.includes(fields[k].label));
  if(draft.values[draft.terms==="lease"?"rent":"ask"]==null)missing.push(draft.terms==="lease"?"rent":"ask");
  const atParity=r.difference!=null && Math.abs(r.difference)<1e-8;
  const earlier=r.earlyMin==null||r.earlyMax==null?"Pending":number(r.earlyMin,0)+"–"+number(r.earlyMax,0);
  function impact(label:string,now:number|null,before:number|null,currency=true){
    const format=currency?money:number;
    return <div><dt>{label}</dt><dd>{format(now)}{trial && <small>Before trial · {format(before)}</small>}</dd></div>;
  }
  const [entry,setEntry]=useState("");
  function choose(key:Key){setInspect(key);setEntry(draft.values[key]?.toString()??"");}
  const observation=inspect ? sourceValue(draft,inspect) : undefined;
  const sourceLink=observation?.evidence.url || (observation?.evidence.source.startsWith("https://")?observation.evidence.source:"");
  const terms=(k:Key)=>!(k==="rent" && draft.terms==="purchase") && !(k==="ask" && draft.terms==="lease");
  return <section className="cost-explanation" aria-label="Cost per charge explanation">
    {header}
    <div className={"cost-reading"+(higher?" cost-reading-three":"")} id="cost" tabIndex={-1}>
      <div><span>{r.siteCost == null ? "Detailed case per completed charge" : "Site cost per completed charge"}</span><strong>{money(r.siteCost)}</strong><small>{r.siteCost==null?(missing.length?missing.length+" inputs to review":"Check staffed throughput"):amounts(draft.values.upgrade,0)+" utility · annual net cost ÷ completed charges"}</small></div>
      {higher && <div><span>Higher utility per completed charge</span><strong>{money(higher.cost)}</strong><small>{higher.label} · {amounts(higher.upgrade,0)} utility</small></div>}
      <div><span>{depotLabel} per charge</span><strong>{money(r.depot)}</strong><small>{draft.energyScope==="excluded"?"Electricity excluded":"Energy and demand costs included"}</small></div>
    </div>
    <p className="cost-verdict" data-state={r.difference==null?"pending":r.difference>1e-8?"above":"parity"}>{r.difference==null?"Parity comparison pending":atParity?"At depot parity":money(Math.abs(r.difference))+(r.difference>0?" above":" below")+" depot per charge"}{r.ceiling!=null && " · "+(draft.terms==="lease"?"Monthly rent":"Purchase price")+" at parity "+(r.annualGap>0?"fails even at zero":money(r.ceiling,0))} · {draft.comparator==="workbook"?"Workbook benchmark":draft.comparable?"Comparable scope recorded":"Confirm benchmark scope"}</p>
    <section className="cost-section detailed-site-trials" aria-label="Site assumptions"><h3>Site assumptions</h3><p className="layer-meta">{draft.layout || "Detailed layout"} · Drag to try a value, or click the amount to type one. The cost per charge, breakdown and sensitivities update together.</p>
      <div className="ledger-controls">{primaryInputs.filter(terms).map(k=>control(k,true))}</div>
      <div className="ledger-controls ledger-secondary-controls">{secondaryInputs.map(k=>control(k,false))}</div></section>
    <section className="cost-section" aria-label="What moves depot parity"><h3>What moves depot parity?</h3>
      {sensitivities.length>0 ? <><p>Each range changes one input by ±{draft.sensitivityPct}%. Figures show site cost minus depot cost per charge.</p>
        {sensitivities.slice(0,5).map(d=><button key={d.key} type="button" className="action calc-evidence-row" onClick={()=>{choose(d.key);setFocusInput(n=>n+1);}}>
          <span>{fields[d.key].label}<small>{number(d.low)} to {number(d.high)} · {status(sourceValue(draft,d.key).value,sourceValue(draft,d.key).evidence)}</small></span><b>{signed(d.best)} to {signed(d.worst)}</b></button>)}</>
        : <p>{r.difference==null?"Complete the site and depot inputs to rank the uncertain inputs.":"No uncertain input moves the result by more than a cent."}</p>}</section>
    <section className="cost-section" aria-label="Cost breakdown"><h3>Cost breakdown</h3>
      <div className="calc-equation"><div><span>Annual net cost</span><b>{money(trace.total,0)}</b></div><i>÷</i><div><span>Annual completed charges</span><b>{number(r.sessions,0)}</b></div><i>=</i><div><span>Cost per charge</span><b>{money(r.siteCost)}</b></div></div>
      <h4>Annual costs and retained cash</h4>
      <p className="layer-meta">Annual dollars. Purchase and construction use capital recovery over the case horizon. Retained cash reduces cost.</p>{trace.annual.map(row=>line(row))}
      <h4>What limits completed charges?</h4>
      <p>{number(trace.hours,0)} covered hours/year × {number(trace.perHour,2)} completed charges/hour</p>
      <p className="layer-meta">The lowest of these hourly rates sets throughput. Stall turnover and deliverable power include availability.</p>{trace.throughput.map(row=>line(row,true))}
      <div className="calc-inputs">{(["days","weekdayHours","weekendHours","hostWeek","hostEnd","ownWeek","ownEnd"] as Key[]).map(chip)}</div>
      <p className="layer-meta">Peak shift · {number(r.peakSessions,0)} charges. Additional charges before the depot opens · {earlier}.</p></section>
    <section className="calc-next" aria-label="Next validation"><span className="eyebrow">Verify next</span><h3>{r.next}</h3>
      {r.neededSessions!=null && <p>At these terms, parity needs {number(Math.ceil(r.neededSessions),0)} completed charges per year.</p>}
      {r.upgradeLimit!=null && <p>{r.upgradeLimit<0?"The case exceeds depot cost even with a free utility upgrade.":"Maximum utility upgrade at parity · "+money(r.upgradeLimit,0)}</p>}
      {missing.length>0 && <><p>Inputs to review ({missing.length})</p><div className="calc-inputs">{missing.map(chip)}</div></>}
    </section>
    <section className="cost-section" aria-label="Evidence and scenario inputs"><h3>Evidence and scenario inputs</h3>
      <p className="layer-meta">Cost input sources · {Object.entries(counts).filter(([,count])=>count>0).map(([label,count])=>count+" "+label.toLowerCase()).join(" · ")}{overrides?" · "+overrides+" overridden":""}. Inspect a source to see its recorded value, date and the value used in this case.</p>
      <div className="calc-evidence-groups">{groups.map(group=><section className="calc-group" key={group} aria-label={group}><h4>{group}</h4>
        {keys.filter(k=>fields[k].group===group && terms(k)).map(k=>{
          const src=sourceValue(draft,k);
          return <button type="button" className="action calc-evidence-row" onClick={()=>{choose(k);setFocusInput(n=>n+1);}} key={k}><span>{fields[k].label}<small>{status(src.value,src.evidence)}{draft.sourceValues?.[k]?" · Scenario override":legacy && src.evidence.status==="assumed"?" · Saved assumption":" · Source value"}</small></span><b>{number(draft.values[k],3)}</b></button>;
        })}</section>)}</div></section>
    <section className="cost-section" aria-label="Workbook network reference"><h3>Workbook network reference · {money(reference?.cost??null)}</h3>
      {reference?<><p>{reference.sites} similar sites · dollars per completed charge · electricity excluded<br/><small>{referenceBasis}</small></p>
        {reference.lines.map((l,i)=><div className="calc-row" key={l.label}><span>{l.label}{i===0?" · "+reference.hostHours+" host hours/day":""}</span><b>{i?signed(l.value):money(l.value)}</b></div>)}
        <div className="calc-row calc-total"><span>Network cost minus workbook depot</span><b>{signed(reference.cost-reference.depot)}</b></div>
        <p className="layer-meta">Depot reference {money(reference.depot)}. This calculation uses the filed network volume and staffing rates.</p></>:<p>A filed purchase case at this stall count and a complete 24-hour coverage plan are required.</p>}</section>
    <section ref={inspector} className="calc-trial" aria-label="Try a change">
      <label>Inspect an input or try a change<select className="secondary" value={inspect??""} onChange={e=>e.target.value?choose(e.target.value as Key):setInspect(null)}>
        <option value="">Choose an input</option>{keys.filter(k=>!(k==="rent" && draft.terms==="purchase") && !(k==="ask" && draft.terms==="lease")).map(k=><option key={k} value={k}>{fields[k].label}</option>)}</select></label>
      {inspect && observation && <div className="calc-observation" key={inspect}>
        <p><strong>{status(observation.value,observation.evidence)} · {number(observation.value,3)}</strong><br/>{observation.value==null?"No source value recorded":observation.evidence.source || "Source unrecorded"}{observation.evidence.date && " · "+observation.evidence.date}
          {observation.evidence.reviewer && " · Reviewed by "+observation.evidence.reviewer}</p>
        {sourceLink?.startsWith("https://") && <a className="text-link" href={sourceLink} target="_blank" rel="noopener noreferrer">Open source document ↗</a>}
        <p>Used in this case · {number(draft.values[inspect],3)} · {draft.sourceValues?.[inspect]?"Scenario override":legacy && (draft.evidence[inspect]??planning).status==="assumed"?"Saved assumption":"Follows source"}</p>
        {legacy && !draft.sourceValues?.[inspect] && <small>Earlier revision · only the saved value and its recorded evidence are available.{author?" Case saved by "+author+".":""}</small>}
        {stale && seed.evidence[inspect]?.source && observation.evidence.source===seed.evidence[inspect]?.source && seed.values[inspect]!==observation.value && <p>Current filed value · {number(seed.values[inspect],3)} · {seed.evidence[inspect]?.date||"Date unrecorded"}</p>}
        {inspect==="depot" && draft.comparator==="workbook"?<p>Choose a local depot in the case editor to test a different benchmark.</p>:
          <form onSubmit={e=>{e.preventDefault();onTrial(inspect,entry===""?null:Number(entry));}}>
            <label>Trial value<input className="field" type="number" min={fields[inspect].min} max={fields[inspect].max} step={inspect==="stalls"?"1":"any"} value={entry} placeholder="Unknown" onChange={e=>setEntry(e.target.value)}/></label>
            <button className="paper-btn" type="submit">Apply trial</button></form>}
        <button className="text-link" type="button" onClick={()=>reviewSource(inspect)}>Review source and date</button>
      </div>}
      {trial && <><dl className="charging-metrics purchase-ledger" aria-live="polite">
        {impact("Cost per charge",r.siteCost,baseline.siteCost)}{impact("Peak charges",r.peakSessions,baseline.peakSessions,false)}{impact(draft.terms==="lease"?"Monthly rent at parity":"Price at parity",r.ceiling,baseline.ceiling)}</dl>
        {priorNetwork!=null && reference && <p>Network reference · {money(priorNetwork)} → {money(reference.cost)} per charge</p>}
        <button type="button" className="text-link" onClick={reset}>Discard trial</button></>}
    </section>
  </section>;
}
