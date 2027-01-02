"use client";
import { caseWithSpaceEvidence, verifiedStalls, pricingFitReview } from "@/lib/charging/fitEvidence";
import { headlineLayout } from "@/lib/charging/headlineLayout";
import { acquisitionPrice } from "@/lib/selection/acquisitionPrice";
import { BrowserReviewLink } from "./spaces/BrowserReviewLink";
import { UtilityComparison } from "./UtilityComparison";
import { currentUtilityRates,legacyUtilityRates,utilityEvidence,utilityLayouts } from "@/lib/charging/utility";
import type { SavedUtility } from "@/lib/charging/utilityStore";
import { WorkingAcquisitionLayout } from "./WorkingAcquisitionLayout";
import { CostLedgerPage, onHeadlineLedger } from "./CostLedgerPage";
import { PreliminaryChargingCost } from "./PreliminaryChargingCost";
import { displayedDepot, pipelineCost, pricedCaseContext, pricedCaseLabel, screenBasis } from "@/lib/charging/pipelineCost";
import { chargingActionLabel, siteMerit } from "@/lib/charging/merit";
import { MeritEditor } from "./SiteMerit";
import { useEffect,useRef,useState } from "react";
import { amounts,calculate,diligenceDrivers,fields,groups,initialCase,keys,modelVersion,type CalculationTrace,type Evidence,type Inputs,type Key,type SavedCase } from "@/lib/charging/model";
import { filedScreenLabel } from "@/lib/charging/summary";
import { validateInputs } from "@/lib/charging/schema";
import { networkReference,paidScreen } from "@/lib/charging/reference";
import type { DealProps } from "@/lib/types";

import {ChargingLink} from "./ChargingLink";
import {ChargingExplanation} from "./ChargingExplanation";
import { verifyWorkingPair } from "@/lib/charging/workingLayout";
import { changeValue, explanationUrl, matchesWorkingLink, planning, reviseSource, sourceValue, trialValue, workingEconomicsHref } from "@/lib/charging/evidence";

import {listScreen} from "@/lib/charging/listScreen";
import {calibratedCase,headlineFootprint,higherUtilityCase,onHeadlineFootprint,stallFollowers,workingLayoutFootprint} from "@/lib/charging/calibration";
import {readListTrial} from "@/lib/charging/listTrial";
import type {SavedScreen} from "@/lib/charging/screenLedger";

type Payload={utilitySource:string;utilities?:{history:Omit<SavedUtility,"inputs">[];saved?:SavedUtility};screens?:SavedScreen[];reviewer?:string;site:DealProps;source:string;history:SavedCase[]|null;canWrite:boolean};
const quick:Key[]=["ask","rent","stalls","hostWeek","hostEnd","ownWeek","ownEnd","hostFee","conversion","interruption","loss"];
const keyOf=(r:SavedCase)=>r.id+":"+r.revision;
export function ChargingSiteSection({deal}:{deal:DealProps}) {
  const c=deal.charging;
  if(!c)return null;
  const preferred=c.decisionLayouts?.preferred;
  if (c.workingLayout) return <><WorkingAcquisitionLayout site={deal.deal_id} working={c.workingLayout} compact/>
    {preferred && <p>Preferred layout · provisional field test · {preferred.stalls} stalls · {preferred.base==null ? "Unpriced" :
      <ChargingLink site={deal.deal_id}>{amounts(preferred.base,2)} base / {amounts(preferred.high,2)} higher utility</ChargingLink>}</p>}</>;
  const cost=pipelineCost(c),depot=displayedDepot(c),priced=pricedCaseContext(c);
  return <section className="charging-preview" aria-label="Charging economics"><strong>Charging economics</strong>
    <p>{chargingActionLabel(c.merit.action)}</p>
    <p>{cost.amount!=null ? <ChargingLink site={deal.deal_id}>{cost.value+" per charge"}</ChargingLink> : cost.value} · {amounts(depot.amount,2)} {depot.label}</p>
    {priced && <small>{pricedCaseLabel(priced)}</small>}<small>{cost.basis}</small><p>{c.merit.next}</p>{!c.selected && <p className="layer-meta">{filedScreenLabel(c.screen)}</p>}<ChargingLink site={deal.deal_id}/></section>;
}
export function ChargingEditor({site,revision,explain=false,screenId,basis:requestedBasis,layoutName,workingRevision,omitted,utilityCase,offerLayoutKey:pinnedLayout,offerSource,offerRates,visitRow,visitSource}:{site:string;visitRow?:string|null;visitSource?:string|null;offerRates?:string|null;offerLayoutKey?:string|null;offerSource?:string|null;utilityCase?:string|null;revision?:string|null;explain?:boolean;screenId?:string|null;basis?:string|null;layoutName?:string|null;workingRevision?:string|null;omitted?:string[]}) {
  const [payload,setPayload]=useState<Payload|null>(null),[failed,setFailed]=useState(false),[attempt,retry]=useState(0);
  useEffect(()=>{
    const ac=new AbortController();
    setFailed(false);setPayload(null);
    const timer=window.setTimeout(()=>{setFailed(true);ac.abort();},15000);
    fetch("/api/actions/charging?site="+encodeURIComponent(site)+(utilityCase?"&utilityCase="+encodeURIComponent(utilityCase):""),{cache:"no-store",signal:ac.signal}).then(async r=>{
      if(!r.ok)throw Error();const data=await r.json();if(!ac.signal.aborted)setPayload(data);
    }).catch(()=>{if(!ac.signal.aborted)setFailed(true);}).finally(()=>window.clearTimeout(timer));
    return ()=>{window.clearTimeout(timer);ac.abort();};
  },[site,attempt,utilityCase]);
  if(!payload)return <p role="status">{failed?<><span>The cost page is taking longer than usual. </span><button className="text-link" onClick={()=>retry(attempt+1)}>Retry</button></>:"Loading charging assumptions…"}</p>;
  if(revision && revision!=="new" && !payload.history?.some(row=>keyOf(row)===revision))return <p role="status">This saved revision is unavailable. <a className="text-link" href={explanationUrl(site)}>Open the current site case</a></p>;
  const saved=screenId?payload.screens?.find(row=>row.id===screenId):undefined;
  if(screenId && !saved)return <p role="status">This screening alternative is unavailable. <a className="text-link" href={explanationUrl(site)}>Current site calculation</a></p>;
  const c=payload.site.charging;
  const working = c?.workingLayout;
  const sharedOfferKey = pinnedLayout ?? (requestedBasis==="offer" ? c?.offerCase?.key : undefined);
  const sharedOffer = sharedOfferKey?.startsWith("working/");
  const useWorking = requestedBasis==="working" || sharedOffer;
  if (useWorking && (!working || !matchesWorkingLink(working,layoutName,workingRevision,payload.site.chargingSpace?.revision) ||
    !verifyWorkingPair(working)))
    return <p role="status">This shared layout has changed. <ChargingLink site={site}>Open current site economics</ChargingLink></p>;
  // One page answers every cost link: the cost ledger, expanded at #cost, with the operating assumptions, the higher utility estimate
  // and named scenarios. A saved case or a case link from an older detailed-case URL opens on that scenario.
  // Only a site with nothing priced yet still falls through to the case editor, its evidence request or its screening view.
  const head=useWorking ? workingLayoutFootprint(working) : headlineFootprint(c);
  // A named filed layout that is not priced stays on its own review status and Unknown costs.
  if (requestedBasis==="working" && working && !head) {
    const other = headlineFootprint(c);
    const returnTo = new URLSearchParams(window.location.search).get("returnTo") ?? undefined;
    return <section className="charging-editor" aria-label="Charging economics editor" id="cost">
      <h2 className="charging-title">{payload.site.name||site}</h2>
      <WorkingAcquisitionLayout site={site} working={working} returnTo={returnTo} inLedger preview/>
      <dl className="short-case-costs">
        <div><dt>Base / charge</dt><dd>{amounts(working.baseCost,2)}</dd></div>
        <div><dt>Higher / charge</dt><dd>{amounts(working.higherCost,2)}</dd></div>
      </dl>
      <p role="status"><b>{working.status==="needs-review" ? "Needs review" : "Not yet priced"}</b>{working.reason ? " · "+working.reason : ""}</p>
      <p>This filed layout is not yet priced.</p>
      {other && other.mixId!==working.mixId && <p><ChargingLink site={site}>Open the preferred layout cost</ChargingLink> · different layout</p>}
    </section>;
  }
  if (sharedOffer && (head?.model!=="working" || sharedOfferKey!=="working/"+head.mixId ||
    c?.offerCase?.key!==sharedOfferKey || (pinnedLayout && (!offerSource || offerSource!==c.sourceRevision)) ||
    (layoutName && layoutName!==head.mixId) || saved || revision || utilityCase || visitRow))
    return <p role="status">The shortlist terms for this layout have changed. <ChargingLink site={site}>Open current site economics</ChargingLink></p>;
  if (head && (sharedOffer || ((!requestedBasis || requestedBasis==="detail" || requestedBasis==="working") && !utilityCase && !visitRow && !pinnedLayout &&
    (!layoutName || requestedBasis==="working") && (!saved || ((requestedBasis==="detail" || requestedBasis==="working") && onHeadlineLedger(saved,head)))))) {
    const returnTo = new URLSearchParams(window.location.search).get("returnTo") ?? undefined;
    const workingHref = working ? workingEconomicsHref(site, working.mixId, returnTo, working.layoutRevision) : undefined;
    return <CostLedgerPage site={site} payload={payload} head={head} workingHref={workingHref} returnTo={returnTo} initialKey={saved ? "screen:"+saved.id : revision && revision!=="new" ? "case:"+revision : ""}>
      <div className="charging-screen-link"><ChargingLink site={site} basis={c?.grid ? "utility" : "screen"}>Compare other modeled layouts</ChargingLink></div>
      {working && <WorkingAcquisitionLayout site={site} working={working} returnTo={workingHref} inLedger preview/>}
    </CostLedgerPage>;
  }
  if (requestedBasis==="working" && working)
    return <p role="status">These assumptions do not match the saved layout. <ChargingLink site={site} basis="working" workingMix={working.mixId} workingRevision={working.layoutRevision}>Open saved layout costs</ChargingLink></p>;
  const currentOffer=requestedBasis==="offer";
  const basis=currentOffer ? (c?.utility ? "utility" : "screen") : requestedBasis;
  const offerLayoutKey=currentOffer ? c?.offerCase?.key : pinnedLayout;
  const inspectLink=c?.grid && <ChargingLink site={site} basis="utility">Compare layouts and utility costs</ChargingLink>;
  if(currentOffer && !c?.offerCase)return <p role="status">This site has no qualifying acquisition offer on the current evidence. <ChargingLink site={site}>Open the current site calculation</ChargingLink></p>;
  if(utilityCase && !payload.utilities?.saved)return <p role="status">This saved layout comparison is unavailable. <ChargingLink site={site} basis="utility">Current estimate</ChargingLink></p>;
  const ratesChanged=!currentOffer && basis==="utility" && (offerRates??legacyUtilityRates.version)!==currentUtilityRates.version;
  if ((basis==="utility" || basis==="screen") && offerLayoutKey != null && (!c?.offerCase || c.offerCase.key!==offerLayoutKey || ratesChanged || (offerSource && offerSource!==c.sourceRevision))) {
    return <p role="status">The shortlist terms for this layout have changed. {inspectLink}</p>;
  }
  // One footprint can have several terms, utility and operating cases. Pin its exact row within the current revision.
  const visitKey=(basis==="utility" || basis==="screen") && !screenId && !revision ? visitRow : null;
  if (visitKey!=null) {
    const estimate=c?.preliminary;
    const layout=estimate && "layouts" in estimate && /^(0|[1-9]\d*)$/.test(visitKey) ? estimate.layouts[Number(visitKey)] : undefined;
    if (!visitSource || c?.sourceRevision!==visitSource || !layoutName || layout?.mixId!==layoutName || ratesChanged) {
      return <p role="status">The inputs for this visit layout have changed. <ChargingLink site={site}>Review the current site cost model</ChargingLink></p>;
    }
  }
  const browserReview = <BrowserReviewLink site={site} review={payload.site.chargingSpace?.browserReview}/>;
  if(utilityCase || basis==="utility" || (explain && !basis && !screenId && !revision && screenBasis(c)==="utility"))return <>{browserReview}<UtilityComparison
    key={[site,utilityCase,offerLayoutKey,layoutName,visitKey].join(":")} site={site}
    initialLayoutKey={visitKey ?? (!utilityCase && !layoutName && c?.decisionFootprint ? c.utility?.key : undefined)}
    footprintReview={!utilityCase && payload.site.chargingSpace?.photoRecommendationLimited ? c?.fitReview?.next : undefined}
    initialLayout={!utilityCase && offerLayoutKey == null ? layoutName : undefined}
    asking={utilityCase ? null : acquisitionPrice(payload.site).comparable} initialOfferKey={offerLayoutKey}
    lowerUtilityOffer={offerLayoutKey!=null && c?.offerCase?.tier==="lower-utility"} title={payload.site.opportunityReview?.name||payload.site.name||site}
    snapshot={{layouts:utilityLayouts(c?.preliminary),evidence:c?.grid??utilityEvidence(payload.site)}} source={payload.utilitySource}
    canWrite={payload.canWrite} saved={payload.utilities?.saved} history={payload.utilities?.history??[]}
    reason={[c?.parcelGap?.reason,c?.parcelGap?.detail|| (c?.preliminary && "reason" in c.preliminary?c.preliminary.reason:"")].filter(Boolean).join(" · ")}
    next={c?.fitReview ? undefined : payload.site.opportunityReview?.primary.next}
    selectedCase={payload.history?.find(row=>row.selected)}/></>;
  const listTrial=basis==="list"?readListTrial(window.location.hash):undefined;
  if(listTrial===null)return <p role="status">These list assumptions are unavailable. <a className="text-link" href={explanationUrl(site)}>Open current estimate</a></p>;
  const estimate=listTrial?listScreen(payload.site,listTrial).estimate:c?.preliminary;
  const screenRequested=basis==="screen" || basis==="list" || (!revision && !!screenBasis(c));
  const showScreen=!!saved || (explain && basis!=="detail" && screenRequested && estimate && "layouts" in estimate);
  const alternatives=!!payload.screens?.length && <section><h3>Saved screening alternatives</h3>{payload.screens.map(row=>{
    const params=new URLSearchParams(window.location.search);params.delete("case");params.delete("basis");params.set("screen",row.id);
    return <p key={row.id}><a className="text-link" href={"?"+params}>{row.name}</a> · {new Date(row.at).toLocaleDateString()}</p>;})}</section>;
  if(basis==="screen" && layoutName && !showScreen)return <section><h3>Combination cost per charge</h3><p>{estimate && "reason" in estimate ? estimate.reason : "Current cost inputs are unavailable for this combination."}</p></section>;
  if(basis==="list" && !showScreen)return <p role="status">The pipeline inputs have changed. <a className="text-link" href={explanationUrl(site)}>Open the current calculation</a></p>;
  if(showScreen){
    const query=new URLSearchParams(window.location.search);
    const fromOffer=basis==="screen" && offerLayoutKey!=null;
    const index=fromOffer ? Number(offerLayoutKey) : visitKey!=null ? Number(visitKey) : query.has("ledgerRow") ? Number(query.get("ledgerRow")) : undefined;
    if(index!=null && ((!fromOffer && visitKey==null && query.get("utilitySource")!==payload.utilitySource) || !Number.isInteger(index) || index<0 ||
      !estimate || !("layouts" in estimate) || !estimate.layouts[index]))return <p role="status">The layout inputs changed. {inspectLink}</p>;
    const decisionLayout=!saved && !layoutName && c?.decisionFootprint && headlineLayout(estimate,undefined,c.decisionFootprint);
    const decisionIndex=decisionLayout && estimate && "layouts" in estimate ? estimate.layouts.indexOf(decisionLayout) : undefined;
    const href=new URLSearchParams(window.location.search);href.delete("screen");href.set("basis","detail");if(!href.has("case") && c?.selected)href.set("case",c.selected);
    return <section className="charging-editor" aria-label="Charging economics editor"><p className="eyebrow">Charging economics</p><h2 className="charging-title">{payload.site.name??site}</h2>
      {inspectLink} {browserReview}
      <PreliminaryChargingCost estimate={estimate??{reason:"Current site estimate unavailable"}} initial={saved} layoutIndex={index ?? decisionIndex} layoutName={layoutName} omitted={omitted}
        hypothetical={!!(estimate && "layouts" in estimate && estimate.layouts[0]?.ledger?.hypothetical)} saveContext={{site,source:payload.source,canWrite:payload.canWrite && !saved,listTrial}}/>
      {alternatives}
      <a className="text-link" href={"?"+href}>Open cost per charge</a></section>;
  }
  return <><div className="charging-screen-link">{inspectLink} {browserReview}</div><Editor key={site+":"+attempt} data={payload} revision={revision} explain={explain} updateHistory={history=>setPayload({...payload,history})} reload={()=>retry(attempt+1)}/>{alternatives}</>;
}

const defaultEvidence=planning;
function Editor({data,reload,revision,explain,updateHistory}:{updateHistory:(rows:SavedCase[])=>void;data:Payload;reload:()=>void;revision?:string|null;explain:boolean}) {
  const {site}=data, head=headlineFootprint(site.charging), seed=calibratedCase(site) ?? initialCase(site);
  const working=site.charging?.workingLayout;
  const [history,setHistory]=useState(data.history??[]);
  // The figure shown across the app opens its own case. A saved scenario opens only when named in the link.
  const original=revision?history.find(c=>keyOf(c)===revision):head?undefined:history.find(c=>c.selected);
  const [draft,setDraft]=useState<Inputs>(original?.inputs??seed);
  const [parent,setParent]=useState<SavedCase|undefined>(original);
  const [name,setName]=useState(original?.name??"Moove staffed");
  const [explaining,setExplaining]=useState(explain);
  const [trial,setTrial]=useState<{inputs:Inputs;name:string}|null>(null);
  const [sourceField,setSourceField]=useState<Key|null>(null);
  useEffect(()=>{
    if(!explaining && sourceField){
      const input=document.getElementById("charge-field-"+sourceField);
      for(let el=input?.parentElement;el;el=el.parentElement)if(el instanceof HTMLDetailsElement)el.open=true;
      const detail=input?.closest(".charging-field")?.querySelector("details");
      if(detail)detail.open=true;
      input?.focus();
    }
  },[sourceField,explaining]);
  const [other,setOther]=useState(""),[status,setStatus]=useState(""),[saving,setSaving]=useState(false);
  const [reviewed,setReviewed]=useState(false);
  const request=useRef<{body:string;requestId:string;id:string}|null>(null);
  const trace:CalculationTrace={annual:[],throughput:[],hours:null,perHour:null,total:null};
  const headlineCase = onHeadlineFootprint(draft,head);
  const fitReview = headlineCase ? undefined : pricingFitReview(site,draft);
  const pricedDraft = headlineCase ? draft : caseWithSpaceEvidence(site,draft);
  const current=calculate(pricedDraft,trace), compare=history.find(r=>keyOf(r)===other);
  const higherCase = head && headlineCase ? higherUtilityCase(head,draft.values.upgrade) : undefined;
  const higher = higherCase && {...higherCase,cost:calculate({...pricedDraft,values:{...pricedDraft.values,upgrade:higherCase.upgrade}}).siteCost};
  const depotLabel = draft.comparator==="workbook" ? "Workbook depot proxy" : "Local depot";
  const screen=fitReview ? [] : paidScreen(site),drivers=diligenceDrivers(draft,current);
  const savedReference=parent?.result.network;
  const originalInputs=!!parent && JSON.stringify(draft)===JSON.stringify(parent.inputs);
  const reference=fitReview ? null : originalInputs && savedReference!==undefined?savedReference:networkReference(site,pricedDraft);
  const referenceBasis=originalInputs && savedReference!==undefined?"Filed reference saved with this revision":"Using the current filed network inputs";
  const layout=site.purchase?.layout;
  const stale=!!parent && (parent.sourceRevision!==data.source || parent.model!==modelVersion);
  const merit=siteMerit(site,pricedDraft,true,stale && !reviewed,false);
  const later=parent && history.find(row=>row.id===parent.id && row.revision>parent.revision);
  const updatedSources=parent && later?keys.filter(k=>JSON.stringify(sourceValue(parent.inputs,k))!==JSON.stringify(sourceValue(later.inputs,k))):[];
  function edit(next:Inputs){setDraft(next);setStatus("");}
  function withStalls(next:Inputs,key:Key,value:number|null){
    if(key!=="stalls" || !headlineCase)return next;
    const updates=stallFollowers(draft.values,draft.values.stalls,value,head?.ledger.inputs);
    return (Object.entries(updates) as [Key,number][]).reduce((input,[k,v])=>trialValue(input,k,v),next);
  }
  function setValue(key:Key,value:number|null){
    edit(withStalls(changeValue(draft,key,value),key,value));
  }
  function stamp(key:Key,patch:Partial<Evidence>){
    const source=sourceValue(draft,key);
    const evidence={...source.evidence,...patch,reviewer:data.reviewer};
    if(draft.sourceValues?.[key]){
      edit({...draft,sourceValues:{...draft.sourceValues,[key]:{...source,evidence}}});
    }else edit({...draft,evidence:{...draft.evidence,[key]:evidence}});
  }
  function useSource(key:Key){
    edit(trialValue(draft,key,sourceValue(draft,key).value));
  }
  function captureSource(key:Key){
    const sourceValues={...draft.sourceValues};
    delete sourceValues[key];
    edit({...draft,sourceValues,evidence:{...draft.evidence,[key]:{...planning,source:"",reviewer:data.reviewer}}});
  }
  function tryValue(key:Key,value:number|null){
    const next=withStalls(changeValue(draft,key,value),key,value);
    if(next===draft)return;
    if(!trial){setTrial({inputs:draft,name});setName((name.slice(0,64)+" · alternative").slice(0,80));}
    edit(next);
  }
  function pin(row?:SavedCase){
    if(!explain)return;
    const url=new URL(window.location.href);
    url.searchParams.set("case",row?keyOf(row):"new");
    window.history.replaceState(window.history.state,"",url);
  }
  function load(row?:SavedCase){
    setTrial(null);setSourceField(null);setParent(row);setDraft(row?.inputs??seed);setName(row?.name??"Moove staffed");setReviewed(false);setStatus("");request.current=null;
  }
  function changeLayout(label:string){
    const mix=site.chargingSpace?.layouts?.find(l=>l.mixId===label);
    const estimate=site.charging?.preliminary;
    const priced=estimate && "layouts" in estimate && estimate.layouts.find(l=>l.mixId===label);
    const index=layout?.zones.indexOf(label)??-1;
    const count=mix?.stalls ?? (index<0?seed.values.stalls:layout?.stalls?.[index]??null);
    const ref=site.purchase?.assumptions.charging;
    const values={...draft.values,stalls:count,build:count!=null && ref?.unitBuild!=null ? count*ref.unitBuild:null,
      posts:count!=null && ref?.perPost ? Math.ceil(count/ref.perPost):null,loss:mix?.lostAnnualCash??null,conversion:mix?.conversionCost??null,interruption:null,
      ...(priced ? {cash:priced.ledger.inputs.cash} : {})};
    const evidence={...draft.evidence};
    for(const k of ["stalls","build","posts","loss","conversion","interruption"] as Key[])delete evidence[k];
    const sourceValues={...draft.sourceValues};
    for(const k of ["stalls","build","posts","loss","conversion","interruption"] as Key[])delete sourceValues[k];
    edit({...draft,ranking:undefined,sourceValues,mixId:mix?.mixId,layout:mix?.condition.split(". ")[0]??label,rights:"unknown",rightsSource:"",rightsDate:"",allOptionsReviewed:false,siteMaximumStalls:undefined,values,evidence});
  }
  function field(key:Key){
    const meta=fields[key],src=sourceValue(draft,key),e=src.evidence,val=draft.values[key],overridden=!!draft.sourceValues?.[key];
    return <div className="charging-field" key={key}>
      <label>{meta.label}<input id={"charge-field-"+key} className="field" type="number" step={key==="stalls"?"1":"any"} min={meta.min} max={meta.max}
        disabled={key==="depot" && draft.comparator==="workbook"} value={val??""} placeholder="Unknown" onChange={event=>setValue(key,event.target.value===""?null:event.target.valueAsNumber)}/></label>
      <details className="disclosure"><summary className="disclosure">{src.value==null?"Missing":e.status} source{overridden?" · Scenario override":""}</summary>
        {overridden && <><p>Source value · {src.value??"Unknown"} · Case value · {val??"Unknown"}</p>
          <button type="button" className="text-link" onClick={()=>useSource(key)}>Use source value</button>
          {val!=null && <button type="button" className="text-link" onClick={()=>captureSource(key)}>Record this value as new evidence</button>}</>}
        {overridden && <label>Recorded source value<input className="field" type="number" min={meta.min} max={meta.max} step={key==="stalls"?"1":"any"} value={src.value??""}
          onChange={event=>edit(reviseSource(draft,key,event.target.value===""?null:event.target.valueAsNumber,{...planning,source:"",reviewer:data.reviewer}))}/></label>}
        {e.reviewer && <small>Reviewed by {e.reviewer}</small>}
        <label>Evidence status<select className="secondary" value={e.status} onChange={x=>stamp(key,{status:x.target.value as Evidence["status"]})}>
          <option value="assumed">Assumed</option><option value="quoted">Quoted</option><option value="verified">Verified</option></select></label>
        <label>Source<input className="field" maxLength={400} value={e.source} onChange={x=>stamp(key,{source:x.target.value})}/></label>
        <label>Source document URL<input className="field" type="url" maxLength={2500} placeholder="https://" value={e.url??""} onChange={x=>stamp(key,{url:x.target.value||undefined})}/></label>
        <label>Evidence date<input className="field" type="date" value={e.date} onChange={x=>stamp(key,{date:x.target.value})}/></label></details>
    </div>;
  }
  async function save(select=false){
    const valid=validateInputs(draft);
    if(!valid.success){setStatus(valid.error.issues[0].message);return;}
    if(!name.trim()){setStatus("Enter a case name.");return;}
    const inputs={name:name.trim(),inputs:draft,base:trial?0:parent?.revision??0,sourceRevision:data.source,select,
      expectedSelection:history.find(r=>r.selected)?keyOf(history.find(r=>r.selected)!):null};
    const body=JSON.stringify(inputs);
    if(request.current?.body!==body)request.current={body,id:trial?crypto.randomUUID():parent?.id??crypto.randomUUID(),requestId:crypto.randomUUID()};
    const {id,requestId}=request.current;
    setSaving(true);
    try{
      const response=await fetch("/api/actions/charging?site="+encodeURIComponent(site.deal_id),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...inputs,id,requestId})});
      const json=await response.json();
      if(!response.ok)throw Error(json.error??"Unable to save this case.");
      const rows:SavedCase[]=json.history,saved=rows.find(r=>r.id===id && r.revision===inputs.base+1);
      if(!saved)throw Error("Saved revision could not be read back. Retry.");
      updateHistory(rows);setHistory(rows);load(saved);pin(saved);
      setStatus("Saved "+saved.name+" · revision "+saved.revision+".");
      window.dispatchEvent(new Event("charging-case-saved"));
    }catch(error){setStatus(error instanceof Error?error.message:"Save failed. Retry.");}finally{setSaving(false);}
  }
  function metric(label:string,a:string,b?:string){return <div key={label}><dt>{label}</dt><dd>{a}{b && <small>Compared · {b}</small>}</dd></div>;}
  const dirty=!!parent && (name!==parent.name || JSON.stringify(draft)!==JSON.stringify(parent.inputs));
  const shown=(n:number|null)=>n==null?"Unknown":Math.round(n).toLocaleString("en-US");
  const otherResult=compare?.result;
  return <section className="charging-editor" aria-label="Charging economics editor">
    <p className="eyebrow">Charging economics</p><h2 className="charging-title">{site.name || site.deal_id}</h2>
    <div className="segmented cost-modes" role="group" aria-label="Charging view">
      <button type="button" className={explaining?"segmented on":"segmented"} aria-pressed={explaining} onClick={()=>setExplaining(true)}>Explanation</button>
      <button type="button" className={explaining?"segmented":"segmented on"} aria-pressed={!explaining} onClick={()=>setExplaining(false)}>Case editor</button></div>
    {explaining && <div className="charging-screen-link">
      {site.charging?.preliminary && ("reason" in site.charging.preliminary
        ? <p className="purchase-check">Pipeline estimate · {site.charging.preliminary.reason}</p>
        : <ChargingLink site={site.deal_id} basis={site.charging.grid ? "utility" : "screen"}>Compare other modeled layouts</ChargingLink>)}</div>}
    <div className="charging-controls">
      <label>Work on a case<select className="secondary" value={parent?keyOf(parent):""} onChange={e=>{const row=history.find(r=>keyOf(r)===e.target.value);load(row);pin(row);}}>
        <option value="">New planning case</option>{history.map(r=><option key={keyOf(r)} value={keyOf(r)}>{r.name} · v{r.revision}{r.selected?" · selected operating case":""}</option>)}</select></label>
      {!explaining && history.length>0 && <label>Compare with<select className="secondary" value={other} onChange={e=>setOther(e.target.value)}>
        <option value="">Choose saved revision</option>{history.map(r=><option key={keyOf(r)} value={keyOf(r)}>{r.name} · v{r.revision}</option>)}</select></label>}
    </div>
    {parent && <p className="layer-meta">Saved by {parent.author} · {new Date(parent.at).toLocaleDateString()} · {parent.model}</p>}
    {later && updatedSources.length>0 && <div className="purchase-check"><strong>Source evidence changed in revision {later.revision}</strong>
      {updatedSources.map(k=><p key={k}>{fields[k].label} · saved {sourceValue(parent!.inputs,k).value??"Unknown"} · newer {sourceValue(later.inputs,k).value??"Unknown"}</p>)}
      <button type="button" className="text-link" onClick={()=>{load(later);pin(later);}}>Open newer revision</button></div>}
    {stale && <div className="purchase-check"><strong>Site evidence or model changed</strong><p>Review the saved inputs against today's layout, price and benchmark.</p>
      {keys.filter(k=>parent?.inputs.evidence[k]?.source===seed.evidence[k]?.source && parent?.inputs.values[k]!==seed.values[k]).map(k=><p key={k}>{fields[k].label} · saved {parent?.inputs.values[k]??"unknown"} / current default {seed.values[k]??"unknown"}</p>)}
      <button className="paper-btn" type="button" onClick={()=>{
        let next=draft;
        for(const k of keys){
          const saved=parent && sourceValue(parent.inputs,k),now=sourceValue(next,k),filed=seed.evidence[k];
          if(saved && filed && saved.evidence.source!=="Planning assumption" && saved.evidence.source===filed.source &&
            saved.evidence.status==="assumed" && now.value===saved.value && now.evidence.source===saved.evidence.source)
            next=reviseSource(next,k,seed.values[k],filed);
        }
        edit(next);setReviewed(true);
      }}>Refresh inherited inputs from current evidence</button>
      <label><input className="check" type="checkbox" checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/> Reviewed current evidence for the next revision</label></div>}
    {fitReview && <p className="purchase-check">{fitReview.next}</p>}
    {explaining?<ChargingExplanation key={parent?keyOf(parent):"draft"} draft={draft} seed={seed} trace={trace} result={current} reference={reference} referenceBasis={referenceBasis} priorNetwork={trial && !fitReview?networkReference(site,trial.inputs)?.cost??null:null}
      baseline={trial && !fitReview?calculate(trial.inputs):current} trial={!!trial} onTrial={tryValue} reset={()=>{if(trial){edit(trial.inputs);setName(trial.name);setTrial(null);}}}
      stale={stale} legacy={!!parent && !parent.inputs.sourceValues} author={parent?.author}
      reviewSource={key=>{setSourceField(key);setExplaining(false);}}
      header={working && <WorkingAcquisitionLayout site={site.deal_id} working={working} header
        returnTo={typeof window==="undefined" ? undefined : window.location.pathname+window.location.search}/>}
      higher={higher} depotLabel={depotLabel}/>:<>
    <dl className="purchase-ledger charging-metrics" aria-live="polite">
      {metric("This site per charge",amounts(current.siteCost,2),compare?amounts(otherResult!.siteCost,2):undefined)}
      {metric(depotLabel+" per charge",amounts(current.depot,2),compare?amounts(otherResult!.depot,2):undefined)}
      {metric("Site minus depot per charge",amounts(current.difference,2),compare?amounts(otherResult!.difference,2):undefined)}
      {metric("Peak charges per shift",shown(current.peakSessions),compare?shown(otherResult!.peakSessions):undefined)}
      {metric(draft.terms==="lease"?"Monthly rent at parity":"Purchase price at parity",current.annualGap>0?"Fails even at zero":amounts(current.ceiling),compare?amounts(otherResult!.ceiling):undefined)}
    </dl>
    <p className="purchase-check"><strong>{merit.action}</strong> · {merit.next}</p>
    {!parent && !fitReview && <p className="charging-screen">{filedScreenLabel(screen)}</p>}
    {site.selectionResearch?.check && <p>Filed site check · {site.selectionResearch.check}</p>}
    <details className="disclosure"><summary className="disclosure">Throughput, offer and cash details</summary>
      <dl className="purchase-ledger">{metric("Site cost per delivered kWh",amounts(current.perKwh,2))}
        {metric("Completed charges per year",shown(current.sessions))}{metric("Uncovered hours per week",shown(current.uncovered))}
        {metric("Site opening window",current.opening||"Unknown")}{metric("Additional charges before depot opens",shown(current.earlyMin)+" – "+shown(current.earlyMax))}
        {metric("Sessions per year needed at these terms",shown(current.neededSessions))}{metric("Maximum total utility upgrade at these terms",current.upgradeLimit!=null && current.upgradeLimit<0?"Fails at zero upgrade cost":amounts(current.upgradeLimit))}{metric("Temporary spend avoided before depot opening",amounts(current.avoidedTemp))}
        {metric("Year-one net cash required",amounts(current.yearOne))}{metric("Ceiling after available asset-value constraint",amounts(current.offer))}
        {metric("Annual shortfall at zero property cost",current.ceiling==null?"Unknown":amounts(current.annualGap))}
        {current.hostLimit!=null && metric("Maximum host fee per covered hour",current.hostLimit<0?"Fails with free host labor":amounts(current.hostLimit,2))}
      </dl><p className="layer-meta">Single-site costs use annual capital recovery over the selected horizon with zero residual value. Year-one cash includes the purchase or rent and construction. Temporary spend is shown separately. The workbook depot proxy excludes electricity on both sides.</p></details>
    <details className="disclosure"><summary className="disclosure">Which assumption could change the decision?</summary>
      <label>Test each uncertain input by ± (%)<input className="field" type="number" min={1} max={100} value={draft.sensitivityPct} onChange={e=>{const n=e.target.valueAsNumber;if(n>=1 && n<=100)edit({...draft,sensitivityPct:n});}}/></label>
      <p>Each range changes one input. Figures show site cost minus depot cost per charge. Values at or below zero meet parity.</p>
      {drivers.length?<ol>{drivers.slice(0,5).map(d=><li key={d.key}><strong>{fields[d.key].label}</strong> · {d.low.toLocaleString("en-US",{maximumFractionDigits:2})}–{d.high.toLocaleString("en-US",{maximumFractionDigits:2})} · {amounts(d.best,2)} to {amounts(d.worst,2)}{d.flips?" · crosses parity":""}</li>)}</ol>:<p>{current.difference==null?"Complete the site and depot inputs to rank the uncertainties.":"The tested inputs leave the modeled gap unchanged at this precision."}</p>}
    </details>
    {compare && <details className="disclosure"><summary className="disclosure">Assumptions changed from {compare.name}</summary>
      {keys.filter(k=>draft.values[k]!==compare.inputs.values[k]).map(k=><p key={k}>{fields[k].label} · {compare.inputs.values[k]??"Unknown"} → {draft.values[k]??"Unknown"}</p>)}
      <p>Footprint · {compare.inputs.layout} → {draft.layout}. Terms · {compare.inputs.terms} → {draft.terms}.</p>
    </details>}
    {screen.length>0 && <details className="disclosure"><summary className="disclosure">Which stall counts could work with Moove staffing?</summary>
      <table><caption>Workbook savings against depot at the filed ask, by hypothetical layout</caption><thead><tr><th>Stalls</th><th>Filed costs</th><th>Conversion downside</th></tr></thead>
        <tbody>{screen.map(row=><tr key={row.stalls}><th>{row.stalls}</th><td>{(100*row.base).toFixed(1)}%</td><td>{(100*row.downside).toFixed(1)}%</td></tr>)}</tbody></table>
      <p>Zero or positive savings reaches parity. Paid Moove staffing throughout. The filed downside adds conversion works and lost operating contribution. Verify the layout and local service.</p></details>}
    <MeritEditor draft={draft} merit={merit} onChange={edit}/>
    <h4>Edit assumptions</h4>
    <button className="paper-btn" type="button" onClick={()=>{
      const derived=trialValue(trialValue(draft,"conversion",250000),"loss",50000);
      setOther(parent?keyOf(parent):"");setParent(undefined);setTrial(null);setName("Conversion downside");edit(derived);request.current=null;
    }}>Start a conversion downside case</button><p className="layer-meta">Starts a separate draft at $250,000 of additional works and $50,000 of lost annual margin. Replace either figure with the estimate for this footprint.</p><p className="layer-meta">Host hours replace Moove hours when the full operating window is covered. Verify the host schedule and fee.</p>
    <div className="charging-controls">
      <label>Deal terms<select className="secondary" value={draft.terms} onChange={e=>edit({...draft,terms:e.target.value as Inputs["terms"]})}><option value="purchase">Purchase</option><option value="lease">Lease</option></select></label>
      <label>Footprint<select className="secondary" value={draft.mixId??draft.layout} onChange={e=>changeLayout(e.target.value)}>
        {site.chargingSpace?.layouts?.filter(l=>l.mixId).map(l=><option key={l.mixId} value={l.mixId}>{l.condition.split(". ")[0]} · {l.stalls} stalls</option>)}
        {[...new Set([...(layout?.zones??[]),...(!draft.mixId?[draft.layout]:[])])].map(n=><option key={n}>{n}</option>)}
        {draft.mixId && !site.chargingSpace?.layouts?.some(l=>l.mixId===draft.mixId) && <option value={draft.mixId}>{draft.layout} · previous revision</option>}</select></label>
      <label>Site rights<select className="secondary" value={draft.rights} onChange={e=>edit({...draft,rights:e.target.value as Inputs["rights"]})}>
        <option value="unknown">Unverified</option><option value="controlled">Controlled during operating hours</option><option value="unavailable">Documented as unavailable</option></select></label>
      <label>Rights evidence<input className="field" value={draft.rightsSource} maxLength={400} onChange={e=>edit({...draft,rightsSource:e.target.value})}/></label>
      <label>Rights evidence date<input className="field" type="date" value={draft.rightsDate} onChange={e=>edit({...draft,rightsDate:e.target.value})}/></label>
    </div>
    {draft.terms==="purchase" && verifiedStalls(draft)!=null && draft.values.stalls! < 4 && <label><input type="checkbox" className="check" checked={draft.siteMaximumStalls===draft.values.stalls} onChange={e=>edit({...draft,siteMaximumStalls:e.target.checked ? draft.values.stalls! : undefined})}/> The dated space review confirms this is the maximum across the entire site, including parking, spare land and conversions</label>}
    {(draft.rights!=="unknown" || draft.values.stalls===0) && <label><input type="checkbox" className="check" checked={draft.allOptionsReviewed} onChange={e=>edit({...draft,allOptionsReviewed:e.target.checked})}/> All credible layouts and attainable terms reviewed</label>}
    <div className="charging-controls">{quick.filter(k=>!(k==="ask" && draft.terms==="lease") && !(k==="rent" && draft.terms==="purchase")).map(field)}</div>
    {groups.map(group=><details className="disclosure" key={group}><summary className="disclosure">{group}</summary><div className="charging-controls">
      {keys.filter(k=>fields[k].group===group && !quick.includes(k)).map(field)}
      {group===groups[0] && (["openEarly","openLate","depotDate"] as const).map((k,i)=><label key={k}>{["Earliest site opening","Latest site opening","Depot opening date"][i]}
        <input className="field" type="date" value={draft[k]} onChange={e=>edit({...draft,[k]:e.target.value})}/></label>)}
      {group===groups[1] && <label>Peak shift day<select className="secondary" value={draft.peakDay} onChange={e=>edit({...draft,peakDay:e.target.value as Inputs["peakDay"]})}><option value="weekday">Weekday</option><option value="weekend">Weekend</option></select></label>}
      {group===groups[0] && <><label>Temporary replacement end date<input className="field" type="date" value={draft.temporaryEnd} onChange={e=>edit({...draft,temporaryEnd:e.target.value})}/></label>
        <label>Documented spend replacement plan<input className="field" value={draft.temporarySource} maxLength={400} onChange={e=>edit({...draft,temporarySource:e.target.value})}/></label></>}
      {group===groups[4] && <><label>Benchmark<select className="secondary" value={draft.comparator} onChange={e=>{
        const local=e.target.value==="local";const sourceValues={...draft.sourceValues};delete sourceValues.depot;edit({...draft,sourceValues,comparator:local?"local":"workbook",comparable:false,energyScope:local?"included":"excluded",
          values:{...draft.values,depot:local?null:seed.values.depot},evidence:{...draft.evidence,depot:local?defaultEvidence:seed.evidence.depot}});
      }}><option value="workbook">Workbook depot proxy</option><option value="local">Local depot</option></select></label>
        <label>Energy scope on both sides<select className="secondary" disabled={draft.comparator==="workbook"} value={draft.energyScope} onChange={e=>edit({...draft,comparable:false,energyScope:e.target.value as Inputs["energyScope"]})}>
          <option value="excluded">Exclude electricity</option><option value="included">Include energy and demand charges</option></select></label>
        {draft.comparator==="local" && <label><input className="check" type="checkbox" checked={draft.comparable} onChange={e=>edit({...draft,comparable:e.target.checked})}/> Depot quote covers the same session energy, operating scope and financing horizon</label>}</>}
    </div></details>)}
    {current.missing.length>0 && <details className="disclosure"><summary className="disclosure">Inputs needed for a complete cost ({current.missing.length})</summary><p>{current.missing.join(" · ")}</p></details>}
    <details className="disclosure"><summary className="disclosure">Workbook network reference</summary><p>{reference?amounts(reference.cost,2)+" per charge vs "+amounts(reference.depot,2)+" at the depot · "+reference.sites+" similar sites.":"Unavailable for this footprint, staffing window or price."}</p>
      <p>Uses the filed network case at this stall count. Adjusts purchase price, host coverage and fee, conversion work and recurring lost margin. Other single-site inputs apply to the calculation above.</p></details>
    </>}
    <div className="charging-save"><label>{explaining?"Scenario name":"Case name"}<input className="field" value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label>
      {data.canWrite && <button className="primary" type="button" disabled={saving || (stale && !reviewed)} onClick={()=>save()}>{saving?"Saving…":trial || explaining?"Save named scenario":"Save case"}</button>}
      {data.canWrite && !working && parent && !parent.selected && !later && !dirty && !trial && <button className="paper-btn" type="button" disabled={saving || stale} onClick={()=>save(true)}>{site.charging?.workingLayout ? "Select this operating case" : "Use this saved case on the site card and in Compare"}</button>}
      {parent && !trial && !explaining && <button type="button" className="paper-btn" onClick={()=>{setParent(undefined);setName(name+" copy");setStatus("");request.current=null;}}>Duplicate as new case</button>}
      {data.history===null && <p>Shared history is unavailable. You can still explore a draft.</p>}
      {status && <p role="status">{status}</p>}{status && /reload|newer/i.test(status) && <button className="text-link" type="button" onClick={reload}>Reload site and cases</button>}
    </div>
  </section>;
}
