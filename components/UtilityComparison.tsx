"use client";

import { useRef, useState, type FormEvent } from "react";
import { offerPointAtUtility, purchaseTermsAtUtility, utilityBudgetAtPrice } from "@/lib/charging/acquisitionOffer";
import { annualCostWithUpgrade } from "@/lib/charging/costPerCharge";
import type { PricedLayout } from "@/lib/charging/utility";
import { amounts, type SavedCase } from "@/lib/charging/model";
import { compareUtility, currentUtilityRates, defaultUtilityTrial, legacyUtilityRates, profiles, utilityWinners, type CostEvidence, type LayoutTrial, type Profile, type UtilityTrial } from "@/lib/charging/utility";
import type { SavedUtility, UtilitySnapshot } from "@/lib/charging/utilityStore";

type Props={snapshot:UtilitySnapshot; site:string; title:string; source:string; canWrite:boolean; saved?:SavedUtility;
  selectedCase?:SavedCase; history:Omit<SavedUtility,"inputs">[]; asking?:number|null; initialOfferKey?:string|null;initialLayoutKey?:string|null; initialLayout?:string|null; lowerUtilityOffer?:boolean; footprintReview?:string; reason?:string; next?:string};
const mw=(kw:number)=>(kw/1000).toLocaleString("en-US",{maximumFractionDigits:3})+" MW";
const num=(n:number)=>n.toLocaleString("en-US",{maximumFractionDigits:0});
const money=(n:number)=>amounts(n,2);
function NumberField({label,value,onChange,max,min=0,placeholder}:{label:string;value?:number;onChange:(n:number|undefined)=>void;max?:number;min?:number;placeholder?:string}) {
  return <label>{label}<input className="field" type="number" min={min} max={max??1e10} step="any" value={value??""}
    placeholder={placeholder} onChange={e=>onChange(e.target.value===""?undefined:e.target.valueAsNumber)}/></label>;
}
function PurchaseUtilityTrial({row,asking,expanded,lower}:{
  row:PricedLayout; asking:number|null; expanded:boolean; lower:boolean;
}) {
  const [offerInput,setOfferInput]=useState<string|null>(null);
  const [upgradeInput,setUpgradeInput]=useState<string|null>(null);
  const defaultUpgrade=lower ? row.low : row.central;
  const terms=purchaseTermsAtUtility(row,defaultUpgrade,asking);
  if (!terms || row.layout.target==null) return null;
  const referencePrice=terms.askingPrice;
  const startingOffer=expanded ? terms.offerPrice ?? referencePrice : referencePrice;
  const offer=offerInput ?? String(startingOffer);
  const upgrade=upgradeInput ?? String(defaultUpgrade);
  const dollars=(value:string)=>value.trim()!=="" && Number.isFinite(Number(value)) && Number(value)>=0 ? Number(value) : null;
  const bid=dollars(offer), works=dollars(upgrade);
  const point=works==null ? null : offerPointAtUtility(row,works,bid);
  const budget=bid==null ? null : utilityBudgetAtPrice(row,bid);
  const cap=(value:number)=>value<0 ? "Above depot cost even at $0" : amounts(Math.floor(value));
  return <details className="disclosure utility-offer-trial" open={expanded || undefined}>
    <summary className="disclosure">Test a purchase price and utility budget</summary>
    <p>{row.layout.stalls} stalls · {asking==null ? "Modeled purchase price" : "Asking price"} {amounts(referencePrice)} · Depot cost {money(row.layout.target)}/charge</p>
    <div className="utility-fields">
      <label>Trial purchase price ($)<input className="field" type="number" min="0" step="any" value={offer} onChange={e=>setOfferInput(e.target.value)}/></label>
      <label>Trial utility upgrade ($)<input className="field" type="number" min="0" step="any" value={upgrade} onChange={e=>setUpgradeInput(e.target.value)}/></label>
    </div>
    <div className="utility-ledger" aria-live="polite">
      <div><span>Cost per charge at these terms</span><b>{point && bid!=null ? money(point.atAsk) : "Enter both amounts"}</b></div>
      <div><span>Highest purchase price at this utility cost</span><b>{point ? cap(point.ceiling) : "Enter a utility cost"}</b></div>
      <div><span>Highest utility spend at this purchase price</span><b>{budget==null ? "Enter a purchase price" : cap(budget)}</b></div>
    </div>
  </details>;
}
function CostSource({label,value,onChange}:{label:string;value?:CostEvidence;onChange:(next:CostEvidence)=>void}) {
  const entry=value??{status:"assumed" as const};
  return <details className="disclosure"><summary className="disclosure">{label} · {entry.status}{entry.date?" · "+entry.date:""}</summary>
    <div className="utility-fields"><label>Basis<select className="secondary" value={entry.status} onChange={e=>onChange({...entry,status:e.target.value as CostEvidence["status"]})}>
      <option value="assumed">Assumed</option><option value="quoted">Quoted</option><option value="measured">Measured</option></select></label>
      <label>Source<input className="field" maxLength={500} required={entry.status!=="assumed"} value={entry.source??""} onChange={e=>onChange({...entry,source:e.target.value})}/></label>
      <label>Source date<input className="field" type="date" required={entry.status!=="assumed"} value={entry.date??""} onChange={e=>onChange({...entry,date:e.target.value||undefined})}/></label></div></details>;
}
function profileOptions(){return Object.keys(profiles).map(p=><option key={p}>{p}</option>);}
function viewUrl(site:string,basis:string,extra:Record<string,string>={}) {
  const params=new URLSearchParams({site,view:"explain",basis,...extra});
  const back=new URLSearchParams(window.location.search).get("returnTo");
  if(back)params.set("returnTo",back);
  return "/charging?"+params;
}

export function UtilityComparison({snapshot,site,title,source,canWrite,saved,history,selectedCase,footprintReview,reason,next,asking=null,initialOfferKey=null,initialLayoutKey=null,initialLayout=null,lowerUtilityOffer=false}:Props) {
  const {layouts,evidence}=saved?.inputs??snapshot;
  const rates=saved ? saved.inputs.rates??legacyUtilityRates : snapshot.rates??currentUtilityRates;
  const initial=saved?.inputs.trial??defaultUtilityTrial;
  const requestedLayout = initialLayout ? layouts.find(layout => layout.mix === initialLayout || layout.condition === initialLayout) : undefined;
  const [trial,setTrial]=useState<UtilityTrial>(initial),[selected,setSelected]=useState<string|null>(initialOfferKey ?? initialLayoutKey ?? requestedLayout?.key ?? null);
  const [status,setStatus]=useState(""),[saving,setSaving]=useState(false),[name,setName]=useState("");
  const retry=useRef<{key:string;id:string}|null>(null);
  const original=compareUtility(layouts,evidence,initial,rates), current=compareUtility(layouts,evidence,trial,rates);
  const row=current.rows.find(r=>r.layout.key===selected)??current.reference;
  const changed=JSON.stringify(trial)!==JSON.stringify(initial);
  function edit(update:Partial<UtilityTrial>){setTrial({...trial,...update});setStatus("");}
  function override(update:Partial<LayoutTrial>){
    if(row)edit({overrides:{...trial.overrides,[row.layout.key]:{...trial.overrides[row.layout.key],...update}}});
  }
  const t=(row && trial.overrides[row.layout.key])??{};
  type NumericKey={ [K in keyof LayoutTrial]-?: NonNullable<LayoutTrial[K]> extends number?K:never }[keyof LayoutTrial];
  const field=(key:NumericKey,label:string,options:{max?:number;min?:number;placeholder?:string}={})=>
    <NumberField key={key} label={label} value={t[key]} {...options} onChange={n=>override({[key]:n})}/>;
  async function save(e:FormEvent) {
    e.preventDefault();if(saving || !name.trim())return;
    const data={kind:"utility",name:name.trim(),trial,sourceRevision:source},key=JSON.stringify(data);
    if(retry.current?.key!==key)retry.current={key,id:crypto.randomUUID()};
    setSaving(true);setStatus("");
    try {
      const response=await fetch("/api/actions/charging?site="+encodeURIComponent(site),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...data,id:retry.current.id})});
      const body=await response.json();
      if(!response.ok)throw new Error(body.error||"Save failed. Try again.");
      window.location.assign(viewUrl(site,"utility",{utilityCase:body.saved.id}));
    }catch(error){setStatus(error instanceof Error?error.message:"Save failed. Try again.");setSaving(false);}
  }
  const header=<header><p className="eyebrow">Charging layout comparison</p><h2>{title}</h2></header>;
  const savedLinks=<>{history.length>0 && <details className="disclosure"><summary className="disclosure">Saved layout comparisons ({history.length})</summary>
    {history.map(h=><p key={h.id}><a className="text-link" href={viewUrl(site,"utility",{utilityCase:h.id})}>{h.name}</a> · {h.author} · {new Date(h.at).toLocaleDateString()}</p>)}</details>}</>;
  const operatingCase=<a className="text-link" href={viewUrl(site,"detail",selectedCase ? {case:selectedCase.id+":"+selectedCase.revision} : {})}>
    {selectedCase ? "Open saved operating case · "+selectedCase.name+" · v"+selectedCase.revision+" · "+new Date(selectedCase.at).toLocaleDateString() : "Open detailed operating case"}</a>;
  if (initialLayout && !requestedLayout) return <section className="utility-inspect">{header}<p role="status">This layout has changed. <a className="text-link" href={viewUrl(site,"utility")}>Open current site estimate</a></p></section>;
  if(!row)return <section className="utility-inspect">{header}<h3>Layout estimate pending</h3><p>{reason||"A usable footprint and property terms are needed."}</p>
    <p>A priced layout pairs a stall count and usable approach with a cost per completed charge.</p>{next && <p><b>Next check</b> · {next}</p>}{savedLinks}
    {operatingCase}</section>;
  const target=row.layout.target, chosen=current.central, high=selected == null ? current.higher : utilityWinners([row]).higher, old=original.central;
  const titleOf=(r:typeof row)=>r.layout.stalls+" stalls · "+r.layout.name;
  const baseline=original.rows.find(r=>r.layout.key===row.layout.key)!;
  const delta=row.priceCentral-baseline.priceCentral;
  const bounded=t.cap!=null;
  const serviceLabel=row.basis==="Written net quote"?"Quoted":row.basis==="Routed estimate"?"Measured route, estimated rates":row.basis==="Existing service"?"Documented spare service":"Planning assumption";
  const guided=row.layout.groundBasis === "conditional" ? "This price depends on confirming the access and operating conditions in the space review." : !row.layout.drawn?"Validate the stall footprint and its vehicle approach before counting these stalls toward the shortlist.":row.ceiling!=null && row.ceiling<0?"With a $0 utility upgrade, this layout still costs "+money(row.priceFree)+"/charge. Check the property price, retained income or another footprint first.":
    row.remaining!=null && row.remaining<0?"The higher utility cost exceeds the budget. Obtain a net price at this load and compare the next layout.":
    "Obtain a utility price at this load, confirm the usable aisle and price any displaced operations.";
  const power=evidence.power;
  const headlineRow=selected == null ? chosen??row : row;
  const atAskingPrice=asking!=null && headlineRow.layout.terms==="purchase" && headlineRow.layout.price===asking;
  const offerSelected=initialOfferKey===row.layout.key;
  const offerUpgrade=lowerUtilityOffer ? row.low : row.central;
  const terms=offerSelected && purchaseTermsAtUtility(row,offerUpgrade,asking);
  const planningBand=row.basis==="Small-service estimate" || row.basis==="Larger-service estimate";
  const rateNote=planningBand || row.basis==="Routed estimate";

  return <section className="utility-inspect" aria-label="Charging layout comparison">{header}
    {footprintReview && <p className="purchase-check">Alternative layouts for comparison. {footprintReview}</p>}
    {saved && <p><b>{saved.name}</b> · Saved by {saved.author} on {new Date(saved.at).toLocaleDateString()}.
      {source!==saved.sourceRevision && " The site evidence has changed since this trial was saved."} <a className="text-link" href={viewUrl(site,"utility")}>Open current estimate</a></p>}
    {terms && terms.atOffer && terms.offerPrice != null && target!=null ? <section className="utility-result" aria-label="Purchase terms comparison" aria-live="polite">
      <h3>{row.layout.stalls} stalls · {row.layout.name}</h3>
      <p>{money(target)}/charge depot benchmark · {amounts(offerUpgrade)} {lowerUtilityOffer ? "lower" : "central"} utility budget</p>
      <dl className="utility-purchase-terms">
        <div><dt>{asking == null ? "At modeled price" : "At asking price"}</dt><dd>{money(terms.atAsk.atAsk)}/charge<small>{amounts(terms.askingPrice)} purchase</small></dd></div>
        <div><dt>At modeled offer</dt><dd>{money(terms.atOffer.atAsk)}/charge<small>{amounts(terms.offerPrice)} purchase</small></dd></div>
      </dl>
    </section> : <div className="utility-result" aria-live="polite"><span className="eyebrow">{atAskingPrice?"At asking price":"Modeled property terms"}</span>
      <h3>{headlineRow.layout.stalls} stalls{headlineRow.layout.groundBasis === "conditional" && " if confirmed"} · {money(headlineRow.priceCentral)}/charge</h3>
      <p>{headlineRow.layout.name}. {target==null ? "Depot benchmark needed." : "Depot benchmark "+money(target)+"/charge."} {high?"At the higher utility estimate, "+high.layout.stalls+" stalls qualify at "+money(high.priceHigh)+"/charge.":selected != null ? "This layout has not qualified at the higher utility estimate." : layouts.some(l=>l.groundBasis === "conditional") ? "No supported layout reaches depot cost at the higher utility estimate." : layouts.some(l=>l.drawn) ? "No drawn layout reaches depot cost at the higher utility estimate." : "Footprint needs confirmation."}</p></div>}
    <PurchaseUtilityTrial key={row.layout.key} row={row} asking={asking} expanded={offerSelected}
      lower={lowerUtilityOffer && offerSelected}/>
    <label>Site charging profile<select className="secondary" value={trial.profile} onChange={e=>edit({profile:e.target.value as Profile})}>{profileOptions()}</select></label>
    <p className="layer-meta">The model tests {profiles[trial.profile]} kW per stall. Every layout uses the same utilization. Check arrivals, energy needed and departure times at the proposed cap.</p>
    <h3>Compare layouts</h3>
    <table className="utility-table"><thead><tr><th>Footprint</th><th>Peak</th><th>Central<br/>$/charge</th><th>Higher<br/>$/charge</th></tr></thead>
      <tbody>{current.rows.map(r=><tr key={r.layout.key} className={r.layout.key===row.layout.key?"utility-selected":""}>
        <td><button className="text-link" type="button" aria-pressed={r.layout.key===row.layout.key} onClick={()=>setSelected(r.layout.key)}>{titleOf(r)}</button>
          <small>{r.layout.groundBasis === "conditional" ? "Conditional fit" : r.layout.groundBasis === "supported" ? "Supported fit" : r.layout.drawn?"Drawn":r.layout.assumed?"Assumed footprint":"Recorded count"}{r===chosen?" · Most stalls at target":""}</small></td>
        <td data-label="Peak">{mw(r.peak)}</td><td data-label="Central / charge">{money(r.priceCentral)}</td><td data-label="Higher / charge">{money(r.priceHigh)}</td></tr>)}</tbody></table>
    <h3>{titleOf(row)}</h3>{row.layout.areas && <p>{row.layout.areas}</p>}
    <p className="layer-meta">{[row.layout.validation || (row.layout.condition!==row.layout.name?row.layout.condition:""),row.layout.priceBasis].filter(Boolean).join(" · ")}{row.layout.priceDate && " · "+row.layout.priceDate}</p>
    <div className="utility-ledger"><div><span>{bounded?"Layout cap trial":"Profile assumption · "+row.profile}</span><b>{bounded?num(row.peak)+" kW":num(profiles[row.profile])+" kW/stall"}</b></div><div><span>Charging peak / additional service</span><b>{mw(row.peak)} / {mw(row.extra)}</b></div>
      <div><span>{row.basis} · lower to higher</span><b>{amounts(row.low)} – {amounts(row.high)}</b></div>
      <div><span>Central utility budget · midpoint</span><b>{amounts(row.central)}</b></div>
      <div><span>Annual net cost before utility</span><b>{amounts(row.annualBeforeUtility)}</b></div>
      <div><span>Annual cost of the central utility upgrade</span><b>{amounts(row.central*row.layout.annualFactor)}</b></div>
      <div><span>Annual net cost / completed charges</span><b>{amounts(annualCostWithUpgrade(row.annualBeforeUtility, row.central, row.layout.annualFactor))} / {num(row.layout.sessions)}</b></div>
      <div><span>Maximum net utility spend at depot cost</span><b>{row.ceiling==null?"Unknown":amounts(row.ceiling)}</b></div>
      <div><span>{row.remaining!=null && row.remaining<0?"Annual shortfall":"Annual budget remaining"} at higher utility cost</span><b>{row.remaining==null?"Unknown":amounts(Math.abs(row.remaining))+"/yr"}</b></div></div>
    {rateNote && <p className="layer-meta">{rates.basis} · {rates.version}. {planningBand ? "The service budget uses the standard cost band." : "Route lengths and equipment use the supplied scope. Line unit rates use the planning schedule."}</p>}
    <p>{guided}</p>
    {row.remaining!=null && row.remaining>=0 && <p>At {amounts(row.high)} of utility work, this layout has {amounts(row.remaining)}/year for additional lost income, controls fees and annualized construction before crossing depot cost.</p>}
    <details className="disclosure"><summary className="disclosure">Power evidence and financial inputs</summary>
      <p>{serviceLabel}{t.method && !row.evidenceSkipped?" · "+t.source+" · "+t.date+" · "+t.scope+" · "+t.minKW+"–"+t.maxKW+" kW":""}. {trial.spare!=null && trial.spareSource && trial.spareDate && "Service source · "+trial.spareSource+" · "+trial.spareDate+"."}</p>
      <p>Controls are {amounts(row.controls)} upfront and {amounts(row.fees)}/year at this profile. Additional conversion works are {amounts(t.conversion??0)} and lost income is {amounts(t.lost??0)}/year. Blank allowances are assumptions awaiting pricing.</p>
      <p>{evidence.utility||"Serving utility unconfirmed"} · {row.spare==null?"Usable spare service unknown. The screen tests the full charging peak.":num(row.spare)+" kW usable spare service."} Feeder forecast · {row.feeder}.</p>
      {power.street.map((s,i)=><p key={i}>Frontage {s.frontage==null?"unknown":s.frontage+" MW"} · nearby {s.nearby==null?"unknown":s.nearby+" MW"} · {s.horizon||"forecast year unknown"} · {s.evidence.label||"Source unrecorded"} · {s.date||"undated"}</p>)}
      {power.service.map((s,i)=><p key={i}>{s.status} · {s.facts} · {s.evidence.label||"Source unrecorded"} · {s.date||"undated"}</p>)}
      {power.load.map((s,i)=><p key={i}>Recorded peak · {s.peak==null?"unknown":s.peak+" kW"} · {s.source.label||"Source unrecorded"} · {s.date||"undated"}</p>)}
      {power.distances.map((d,i)=><p key={i}>Mapped line · {d.line==null?"unknown":num(d.line)+" ft"} · substation · {d.sub==null?"unknown":d.sub+" mi"} · {d.source.label||"Source unrecorded"} · {d.date||"undated"}</p>)}
      <p>Only a buildable route to a usable connection enters the routed estimate. The planning range changes above {mw(rates.largeServiceThresholdKW)} or when both feeder readings fall short. A lower peak saves money only when it changes the cost of service.</p>
      <p>{row.layout.terms==="lease"?"Monthly rent":"Purchase price"} · {amounts(row.layout.price)} · {row.layout.priceBasis} · {row.layout.priceDate||"date unrecorded"}. {row.layout.cashBasis}.
      {row.layout.priceSource?.startsWith("https://") && <> <a className="text-link" href={row.layout.priceSource}>Property source</a></>}</p>
      <p>Net annual cost before utility and trial additions · {amounts(row.layout.annualWithoutUtility)}. Incremental capital carries {(row.layout.annualFactor*100).toFixed(2)}% per year including infrastructure tax. Electricity and demand charges are excluded.</p>
      {(!saved || saved.sourceRevision===source) && <a className="text-link" href={viewUrl(site,"screen",{ledgerRow:row.layout.key,utilitySource:source,...(row.layout.mix?{layout:row.layout.mix}:{})})}>{saved?"Open current workbook allowance trial":"Inspect workbook allowance trial"}</a>}
    </details>
    <form onSubmit={save}>
    <details className="disclosure"><summary className="disclosure">Edit site assumptions</summary><div className="utility-fields">
      <NumberField label="Verified usable spare kW" value={trial.spare} onChange={spare=>edit({spare})}/>
      <label>Spare service source<input className="field" maxLength={500} value={trial.spareSource??""} onChange={e=>edit({spareSource:e.target.value})}/></label>
      <label>Service evidence date<input className="field" type="date" value={trial.spareDate??""} onChange={e=>edit({spareDate:e.target.value||undefined})}/></label>
      <NumberField label="Controls upfront ($)" value={trial.controls} onChange={controls=>edit({controls})}/>
      <NumberField label="Controls fees ($/year)" value={trial.fees} onChange={fees=>edit({fees})}/></div>
      <CostSource label="Site controls evidence" value={trial.controlsEvidence} onChange={controlsEvidence=>edit({controlsEvidence})}/>
      {trial.spare!=null && (!trial.spareDate || !trial.spareSource?.trim()) && <p role="status">Add the dated service source to apply the spare kW.</p>}</details>
    <details className="disclosure"><summary className="disclosure">Edit this layout</summary>
      <p>{titleOf(row)} · Blank incremental costs contribute $0 until priced.</p>
      <div className="utility-fields"><label>Layout profile<select className="secondary" value={t.profile??""} onChange={e=>override({profile:e.target.value as Profile||undefined})}><option value="">Use site profile</option>{profileOptions()}</select></label>
        {field("cap","Test charging cap (kW)",{min:1})}{field("conversion","Extra conversion works ($)")}{field("lost","Additional lost income ($/year)")}
        {field("controls","Layout controls upfront ($)",{placeholder:"Use site amount"})}{field("fees","Layout controls fees ($/year)",{placeholder:"Use site amount"})}</div>
      <CostSource label="Layout controls evidence" value={t.controlsEvidence??((t.controls==null && t.fees==null)?trial.controlsEvidence:undefined)} onChange={controlsEvidence=>override({controlsEvidence})}/>
      <CostSource label="Conversion works evidence" value={t.conversionEvidence} onChange={conversionEvidence=>override({conversionEvidence})}/>
      <CostSource label="Lost income evidence" value={t.lostEvidence} onChange={lostEvidence=>override({lostEvidence})}/>
      <label>Connection cost evidence<select className="secondary" value={t.method??""} onChange={e=>override({method:e.target.value as LayoutTrial["method"]||undefined})}><option value="">Planning estimate</option><option value="quote">Written net utility quote</option><option value="route">Measured route estimate</option></select></label>
      {t.method && <><div className="utility-fields">
        {field("minKW","Valid from charging kW")}{field("maxKW","Valid through charging kW")}
        <label>Source or document<input className="field" maxLength={500} value={t.source??""} onChange={e=>override({source:e.target.value})}/></label>
        <label>Date issued<input className="field" type="date" value={t.date??""} onChange={e=>override({date:e.target.value||undefined})}/></label>
        <label>Connection point and work covered<input className="field" maxLength={500} value={t.scope??""} onChange={e=>override({scope:e.target.value})}/></label>
        {t.method==="quote"?<>{field("quoteLow","Net quote, lower ($)")}{field("quoteHigh","Net quote, higher ($)")}</>:<>
          {field("overhead","Routed overhead feet")}{field("underground","Routed underground feet")}{field("equipmentLow","Equipment, lower ($)")}{field("equipmentHigh","Equipment, higher ($)")}
          {field("share","Customer share (%)",{max:100})}{field("credit","Confirmed upfront credit ($)")}{field("otherLow","Other customer work, lower ($)")}{field("otherHigh","Other customer work, higher ($)")}</>}
      </div><p>{t.method==="quote"?"Enter the total net customer payment after allowances.":<>Overhead {amounts(rates.overheadUSDPerFoot.low)}–{amounts(rates.overheadUSDPerFoot.high)}/ft and underground {amounts(rates.undergroundUSDPerFoot.low)}–{amounts(rates.undergroundUSDPerFoot.high)}/ft use {rates.version} ({rates.basis.toLowerCase()}). The customer share applies to line and equipment. The calculation deducts upfront credit and adds other customer work.</>}</p>
      {row.evidenceSkipped && <p role="status">Using {row.basis.toLowerCase()}. Check the dated scope, load interval and complete cost range. Enter explicit zeroes for unused route items.</p>}</>}
    </details>
    {changed && <div className="utility-trial" aria-live="polite"><b>Trial impact</b><p>{old?.layout.stalls??0} → {chosen?.layout.stalls??0} qualifying stalls · selected layout {money(baseline.priceCentral)} → {money(row.priceCentral)}/charge ({delta>=0?"+":"−"}{money(Math.abs(delta))}).</p>
      <button type="button" className="text-link" onClick={()=>{setTrial(initial);setStatus("");}}>Reset trial</button></div>}
    {changed && canWrite && !saved && <div className="utility-save"><label>Alternative name<input className="field" required maxLength={80} value={name} onChange={e=>setName(e.target.value)}/></label>
      <button className="primary" type="submit" disabled={saving}>{saving?"Saving…":"Save alternative"}</button></div>}{status && <p role="status">{status}</p>}</form>
    {savedLinks}{operatingCase}</section>;
}
