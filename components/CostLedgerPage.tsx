"use client";
import {useEffect,useMemo,useState,type ReactNode} from "react";
import {calibratedCase,calibrationLabel,type HeadlineFootprint} from "@/lib/charging/calibration";
import {headlineLedger,ledgerHigher,scenarioChanges} from "@/lib/charging/ledgerScenario";
import type {SavedCase} from "@/lib/charging/model";
import {savedChanges,type SavedScreen} from "@/lib/charging/screenLedger";
import type {DealProps} from "@/lib/types";
import {ScreeningLedger} from "./ScreeningLedger";
import {ChargingLink} from "./ChargingLink";
import {LayoutCostTable} from "./DecisionSummary";
import EarningsConflict from "./EarningsConflict";

const canonical=(x:unknown)=>JSON.stringify(x,(_,v)=>v && typeof v==="object" && !Array.isArray(v)?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:a>b?1:0)):v);
const caseKey=(r:SavedCase)=>"case:"+r.id+":"+r.revision;
const when=(at:string)=>new Date(at).toLocaleDateString();

/** Whether a saved screening alternative is a scenario on this site's headline layout. */
export function onHeadlineLedger(row:SavedScreen,head:HeadlineFootprint){
  return row.inputs.basis.mixId===head.mixId && row.inputs.basis.terms===head.ledger.terms;
}

/** The one cost page: the site's cost ledger with its operating assumptions, higher utility estimate and named scenarios. */
export function CostLedgerPage({site,payload,head,initialKey,children,workingHref,returnTo}:{
  site:string;head:HeadlineFootprint;initialKey:string;children?:ReactNode;workingHref?:string;returnTo?:string;
  payload:{site:DealProps;source:string;history:SavedCase[]|null;screens?:SavedScreen[];canWrite:boolean};
}){
  const [key,setKey]=useState(initialKey);
  const ledger=useMemo(()=>headlineLedger(head),[head]);
  const screens=useMemo(()=>(payload.screens??[]).filter(row=>onHeadlineLedger(row,head)),[payload.screens,head]);
  const cases=payload.history??[];
  const seed=useMemo(()=>calibratedCase(payload.site,head),[payload.site,head]);
  const working=payload.site.charging?.workingLayout;
  const preferred=payload.site.charging?.decisionLayouts?.preferred;
  const isWorking=head.ledger===working?.ledger;
  const isPreferred=head.ledger===preferred?.ledger;
  const scenarioHref=isWorking ? workingHref : undefined;
  // A link to #cost lands on the ledger once it has rendered.
  useEffect(()=>{if(window.location.hash==="#cost")document.getElementById("cost")?.scrollIntoView({block:"start"});},[]);
  const view=useMemo(()=>{
    const screen=key.startsWith("screen:")?screens.find(row=>row.id===key.slice(7)):undefined;
    const row=key.startsWith("case:")?cases.find(r=>caseKey(r)===key):undefined;
    if(screen){
      const current=canonical(screen.inputs.basis)===canonical(ledger);
      return {bases:[current?ledger:screen.inputs.basis],excluded:screen.inputs.omitted??[],start:current?savedChanges(screen):undefined,initial:current?undefined:screen,
        note:"Opened saved scenario "+screen.name+" · saved by "+screen.author+" on "+when(screen.at)+"."+(current?"":" The site inputs have changed since, so it shows the figures as saved.")};
    }
    if(row){
      const {changes,notApplied,layoutChanged}=scenarioChanges(head,row.inputs,seed);
      return {bases:[ledger],excluded:[] as string[],start:changes,initial:undefined,
        note:"Opened saved scenario "+row.name+" · v"+row.revision+" · saved by "+row.author+" on "+when(row.at)+"."+
          (layoutChanged?" It was saved on a different layout or terms, so its values are applied to the current layout.":"")+
          (notApplied.length?" Not in the ledger, so not applied: "+notApplied.slice(0,6).join(", ")+(notApplied.length>6?" and "+(notApplied.length-6)+" more":"")+".":"")};
    }
    return {bases:[ledger],excluded:[] as string[],start:undefined,initial:undefined,note:""};
  },[key,screens,cases,head,ledger,seed]);
  function choose(next:string){
    setKey(next);
    const url=new URL(scenarioHref ?? window.location.href,window.location.origin);
    url.searchParams.delete("case");url.searchParams.delete("screen");
    if(next.startsWith("case:"))url.searchParams.set("case",next.slice(5));
    if(next.startsWith("screen:")){url.searchParams.set("screen",next.slice(7));if(!scenarioHref)url.searchParams.set("basis","detail");}
    window.history.replaceState(window.history.state,"",url);
  }
  const higher=ledgerHigher(head);
  const scenarios=screens.length+cases.length>0;
  return <section className="charging-editor" aria-label="Charging economics editor">
    <h2 className="charging-title">{payload.site.name||site}</h2>
    <EarningsConflict deal={payload.site} />
    {scenarios && <label>Saved scenarios<select className="secondary" value={key} onChange={e=>choose(e.target.value)}>
      <option value="">Starting estimate</option>
      {screens.map(row=><option key={row.id} value={"screen:"+row.id}>{row.name} · {when(row.at)}</option>)}
      {cases.map(row=><option key={caseKey(row)} value={caseKey(row)}>{row.name} · v{row.revision}</option>)}</select></label>}
    {view.note && <p className="layer-meta">{view.note}</p>}
    {payload.site.charging?.decisionLayouts && <LayoutCostTable layouts={payload.site.charging.decisionLayouts} depot={head.ledger.proxy} />}
    <section id="cost" tabIndex={-1} aria-label="Calculation and sensitivity">
      {(isWorking || isPreferred) && <p className="layer-meta" data-testid="ledger-basis" data-mix={head.mixId}>
        <b>{isWorking ? "Saved working layout" : "Preferred layout · provisional field test"}</b> · {head.stalls} stalls
        {isPreferred && working && <>{' · '}<ChargingLink site={site} basis="working" workingMix={working.mixId} workingRevision={working.layoutRevision} returnTo={returnTo}>
          Open saved layout ({working.stalls} stalls)</ChargingLink></>}
        {isWorking && preferred?.ledger && preferred.base!=null && <>{' · '}<ChargingLink site={site} returnTo={returnTo}>
          Open provisional field test ({preferred.stalls} stalls)</ChargingLink></>}
      </p>}
      <details className="disclosure" open>
        <summary className="disclosure">Calculation and sensitivity</summary>
        <ScreeningLedger key={key||"start"} bases={view.bases} initialIndex={0} excluded={view.excluded} initial={view.initial} startChanges={view.start}
          higherUtility={higher.higherUtility} higherLabel={higher.label} operating={calibrationLabel} scenario
          saveContext={{site,source:payload.source,canWrite:payload.canWrite,scenarioHref}}/>
      </details>
    </section>
    {children}
  </section>;
}
