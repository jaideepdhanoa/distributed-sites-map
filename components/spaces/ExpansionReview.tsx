"use client";

import { useEffect, useState } from "react";
import { amounts } from "@/lib/charging/model";
import type { PipelineExpansionReview, PricedExpansion } from "@/lib/spaces/pipelineExpansion";

type SiteResult = PipelineExpansionReview & {name:string; market:string};
type Page = {rows:SiteResult[]; total:number; next:string|null};
type Selection = {snapshot:string; mix:string; ids:string[]};

async function readPage(query:URLSearchParams, signal:AbortSignal):Promise<Page> {
  query.set("view","expansion");
  const response=await fetch("/api/data/space-options?"+query, {cache:"no-store",signal});
  if (!response.ok) throw Error(response.status===404 ? "This site is outside the active charging Pipeline." : "The current expansion review could not be loaded.");
  const page=await response.json();
  if (!Array.isArray(page.rows) || !Number.isInteger(page.total)) throw Error("The current expansion review could not be loaded.");
  return page;
}

function costLabel(value:number|null) {
  return value==null ? "Not priced" : amounts(value,2);
}
function Trial({branch, onMap=false}:{branch:PricedExpansion;onMap?:boolean}) {
  const {cost}=branch;
  return <article className="expansion-trial">
    <h4>{branch.stalls} conditional stalls <small>+{branch.delta} from {branch.baseStalls}</small></h4>
    <p>{branch.scope}{branch.limitedByService && " · Within the lower service allowance"}</p>
    <ul>{branch.changes.map(c=><li key={c.area}>{c.area} · {c.from} → {c.to} stalls</li>)}</ul>
    {cost.status==="priced" ? <>
      <p><strong>Conditional cost per charge</strong> · {costLabel(cost.base)} base / {costLabel(cost.high)} higher</p>
      <p>Utility allowance · {amounts(cost.baseUtility??null)} base / {cost.highUtility==null ? "Higher allowance needed" : amounts(cost.highUtility)+" higher"}</p>
    </> : <p><strong>Conditional cost per charge</strong> · {cost.reason || "A matching operating and cost basis is needed."}</p>}
    <p>Modeled load · {(cost.referenceKw/1000).toFixed(2)} → {(cost.requiredKw/1000).toFixed(2)} MW</p>
    <p>{branch.condition}</p>
    <details className="disclosure"><summary className="disclosure">Operating assumptions and rights</summary>
      <p>{branch.rights}</p>{cost.assumptions.map(line=><p key={line}>{line}</p>)}
    </details>
    {!onMap && <a className="text-link" href={branch.href}>Open this trial on the map</a>}
  </article>;
}

function Results({row}:{row:SiteResult}) {
  return <>
    {row.reference && <p>{row.reference.basis} · <strong>{row.reference.stalls} stalls</strong> · {row.reference.name}</p>}
    {row.reason && <p>{row.reason}</p>}
    {Boolean(row.filedAlternatives?.length) && <section aria-label="Larger existing drawings">
      <h3>Larger existing drawings</h3>
      {row.filedAlternatives.map(option=><article className="expansion-trial" key={option.mix}>
        <h4>{option.stalls} conditional stalls <small>+{option.delta} vs current drawing</small></h4>
        <p>{option.name} · {option.scope}</p>
        <ul>{option.parts.map(p=><li key={p.area}>{p.stalls} × {p.area}</li>)}</ul>
        <p>{option.condition}</p><p>{option.rights}</p>
        <p><strong>Cost per charge for this drawing</strong> · {option.cost.base!=null ?
          costLabel(option.cost.base)+" base / "+costLabel(option.cost.high)+" higher" :
          option.cost.reason || "Confirm the operating terms for this drawing."}</p>
        {option.cost.base!=null && <details className="disclosure"><summary className="disclosure">Price and operating assumptions</summary>
          <p>{option.cost.terms==="lease" ? "Monthly rent" : "Purchase price"} · {amounts(option.cost.price)} · {option.cost.source}</p>
          <p>Utility allowance · {amounts(option.cost.baseUtility)} base / {option.cost.highUtility==null ? "Higher allowance needed" : amounts(option.cost.highUtility)+" higher"}</p>
          <p>Annual operating cash · {amounts(option.cost.retainedCash)} before {amounts(option.cost.annualDisplaced)} displaced. Additional conversion works · {amounts(option.cost.conversion)}.</p>
        </details>}
        <a className="text-link" href={option.href}>Open existing drawing</a>
      </article>)}
    </section>}
    {!!row.branches.length && <h3>New field trials</h3>}
    {row.branches.map(b=><Trial key={b.href} branch={b}/>)}
    {row.status==="reviewed" && !row.branches.length && <p>The new combinations tested did not add stalls beyond the existing layouts for their operating scope.</p>}
    {row.status==="reviewed" && <p className="layer-meta">{row.tested} combinations tested{row.limited ? " · Search limit reached" : ""}.</p>}
    {row.checks.length>0 && <details className="disclosure"><summary className="disclosure">Areas awaiting checks ({row.checks.length})</summary>
      <ul>{row.checks.map((s,i)=><li key={i}>{s}</li>)}</ul></details>}
  </>;
}

function SiteResults({site,selection}:{site:string;selection?:Selection}) {
  const [row,setRow]=useState<SiteResult>();
  const [error,setError]=useState(""),[attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setRow(undefined); setError("");
    readPage(new URLSearchParams({site}),controller.signal).then(page=>{
      const exact=page.rows.find(r=>r.site===site);
      if (!exact) throw Error("The requested site was unavailable.");
      if (!controller.signal.aborted) setRow(exact);
    }).catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[site,attempt]);
  if (error) return <p role="alert">{error} <button type="button" className="text-link" onClick={()=>setAttempt(n=>n+1)}>Retry</button></p>;
  if (!row || row.site!==site) return <p role="status">Testing measured areas and drive aisles…</p>;
  if (selection) {
    const exact=row.branches.find(b=>b.snapshot===selection.snapshot && b.baseMix===selection.mix &&
      b.ids.length===selection.ids.length && b.ids.every(id=>selection.ids.includes(id)));
    if (exact) return <Trial branch={exact} onMap/>;
    return <p role="status">The drawing or its assumptions changed. <a className="text-link" href={"/charging?"+new URLSearchParams({site,expansion:"1"})}>Review current expansion trials</a></p>;
  }
  return <Results row={row}/>;
}

export function SiteExpansionReview({site,selection,initiallyOpen=false}:{site:string;selection?:Selection;initiallyOpen?:boolean}) {
  const [open,setOpen]=useState(initiallyOpen || Boolean(selection));
  return <details className="disclosure expansion-review" open={open} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary className="disclosure">Test additional charging stalls</summary>
    {open && <SiteResults key={site} site={site} selection={selection}/>}
  </details>;
}

export function PipelineExpansionResults({market,scope,query}:{market:string;scope:string|null;query:string}) {
  const [rows,setRows]=useState<SiteResult[]>([]),[total,setTotal]=useState<number>();
  const [error,setError]=useState(""),[attempt,retry]=useState(0),[finished,setFinished]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    setError(""); setRows([]); setTotal(undefined); setFinished(false);
    async function load() {
      let cursor:string|null=null;
      const collected=new Map<string,SiteResult>();
      do {
        const page=await readPage(new URLSearchParams(cursor ? {after:cursor} : {}),controller.signal);
        if(controller.signal.aborted) return;
        if (page.next && page.next===cursor) throw Error("The results page could not advance.");
        for(const row of page.rows) collected.set(row.site,row);
        setRows([...collected.values()]);setTotal(page.total);cursor=page.next;
      } while(cursor);
      setFinished(true);
    }
    load().catch(err=>{if(!controller.signal.aborted)setError(err.message);});
    return ()=>controller.abort();
  },[attempt]);
  const scoped=scope ? new Set(scope.split("|")) : null;
  const matching=rows.filter(r=>(!market || r.market===market) && (!scoped || scoped.has(r.site)) &&
    (!query || (r.name+" "+r.site).toLowerCase().includes(query.toLowerCase())));
  function delta(row:SiteResult) {
    return Math.max(0,...(row.filedAlternatives ?? []).map(b=>b.delta),...row.branches.map(b=>b.stalls-(row.reference?.stalls??b.baseStalls)));
  }
  const sorted=matching.sort((a,b)=>delta(b)-delta(a) || Number(Boolean(b.branches.length))-Number(Boolean(a.branches.length)) || a.name.localeCompare(b.name));
  return <section aria-label="Pipeline expansion results">
    <p role="status">{total==null ? "Loading active Pipeline…" : rows.length+" of "+total+" sites screened"}{finished && " · Complete"}</p>
    {error && <p role="alert">{error} <button type="button" className="text-link" onClick={()=>retry(n=>n+1)}>Retry review</button></p>}
    {!!matching.length && <p>{matching.filter(r=>delta(r)>0).length} of {matching.length} displayed sites exceed their current drawing. {matching.filter(r=>r.branches.length).length} have new field trials.</p>}
    {finished && !matching.length && <p>No active charging sites match these filters.</p>}
    {sorted.map(row=><details className="disclosure expansion-review" key={row.site}>
      <summary className="disclosure"><b>{row.name}</b> · {row.market} · {delta(row)>0 ? "+"+delta(row)+" vs current drawing" : row.branches.length ? "Operating alternatives" : row.status==="reviewed" ? "No tested gain" : "Needs a drawing or current evidence"}</summary>
      <Results row={row}/>
    </details>)}
  </section>;
}
