"use client";

import { publishedCost } from "@/lib/charging/costPerCharge";
import { useState } from "react";
import type { VisitAnalysis as Analysis } from "@/lib/spaces/visitAnalysis";
import { type Aerial, type Zone, kinds, outlineDimensions } from "@/lib/spaces/options";
import { rowClearance, sketchCase, type RowSpec } from "@/lib/spaces/parcelLayout";
import { screenLedger, validChange, type Changes, type LedgerBasis } from "@/lib/charging/screenLedger";
import ScenarioPlate from "./ScenarioPlate";
import { layoutLabel, layoutTitle } from "@/lib/decisionCopy";
import type { GuideMode } from "@/lib/spaces/layoutAnnotations";

type Layout=Analysis["cases"][number];
const price=(n?:number|null)=>publishedCost(n)==null ? "Pending" : "$"+publishedCost(n);
const money=(n:number)=>n.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});
const count=(c:Layout)=>c.drawing.rows.reduce((sum,r)=>sum+r.count,0);

function RowTest({row,zone,frame}:{row:RowSpec;zone:Zone;frame:Aerial}) {
  const base=rowClearance(zone,frame,row), larger=rowClearance(zone,frame,row,10,20);
  if (!base || !larger) return <p>Measure the clear frontage and aisle on site.</p>;
  return <>
    <p><strong>{row.count} at {row.angle}°</strong> · {base.required.toFixed(1)} ft needed on a {base.frontage.toFixed(1)} ft edge
      · {base.parkingDepth.toFixed(1)} ft deep + {base.aisle} ft {row.sharedAisle?"shared ":""}aisle.</p>
    <p className="layer-meta">At 10 × 20 ft, allow {larger.required.toFixed(1)} ft of frontage
      {" "}and {(larger.parkingDepth+larger.aisle).toFixed(1)} ft including the aisle.
      {larger.shortfall>0.05 ? " Short by "+larger.shortfall.toFixed(1)+" ft along the edge." : " Check depth, curbs, poles and equipment before counting the larger stalls."}</p>
  </>;
}

function Views({views,index}:{views:Analysis["views"];index?:Analysis["inspection"]}) {
  return <>{views.map(v=><details className="disclosure" key={v.key}>
    <summary className="disclosure">{v.area} · {v.captureDate || "Undated"}{v.historical?" · historical":""}
      {v.heading!=null?" · "+Math.round(v.heading)+"°":""} · {v.visibility}
      {index && (index.withoutDrawing.includes(v.key) ? " · area only" : index.referenceOnly.includes(v.key) ? " · drawing reference only" : " · drawing link")}</summary>
    <p>{v.viewpoint} · {v.angle}</p><p>{v.observation}</p>
    <p><strong>Verify on site</strong> · {v.nextCheck}</p>
    <a className="text-link" href={v.sourceUrl} target="_blank" rel="noopener noreferrer">Open Street View</a>
  </details>)}</>;
}

function AreaRegister({data}:{data:Analysis}) {
  const {areas,withoutDrawing,referenceOnly,unassigned}=data.inspection ?? {areas:[],withoutDrawing:data.unlinked,referenceOnly:[],unassigned:data.unlinked};
  const [filter,search]=useState("");
  const query=filter.trim().toLowerCase();
  if (!data.views.length) return <p className="layer-meta">No camera observations yet.</p>;
  return <>
    <p className="layer-meta">{data.views.length} camera observations · {areas.length} inspection areas
      {" "}· {withoutDrawing.length} without a drawing · {unassigned.length} unassigned</p>
    {areas.length>0 && <details className="disclosure" data-testid="inspection-areas">
      <summary className="disclosure">Inspect areas and approaches</summary>
      <p className="layer-meta">Views grouped by landmark. Only measured outlines enter a layout.
        Historical views and reference links provide context only.</p>
      <input className="field" aria-label="Filter inspection areas" placeholder="Filter by landmark or use"
        style={{width:"100%",minWidth:0}} value={filter} onChange={e=>search(e.target.value)}/>
      {areas.map(a=>{
        const views=data.views.filter(v=>a.keys.includes(v.key));
        if (query && ![a.label,a.kind,...views.map(v=>v.area+" "+v.observation)].join(" ").toLowerCase().includes(query)) return null;
        const pending=views.filter(v=>withoutDrawing.includes(v.key)).length;
        const refs=views.filter(v=>referenceOnly.includes(v.key)).length;
        const labels=data.native.filter(z=>data.inspection.references[z.id || z.label]?.some(k=>a.keys.includes(k))).map(z=>z.label);
        return <details className="disclosure" key={a.id}>
          <summary className="disclosure">{a.label} · {views.length} {views.length===1?"view":"views"}</summary>
          <p className="layer-meta">{a.kind} · {views.length-pending} linked to drawings
            {refs>0 && <> · {refs} reference only</>}{pending>0 && <> · {pending} without an outline</>}</p>
          {labels.length>0 && <p>Drawing references · {labels.join(" · ")}</p>}
          <Views views={views} index={data.inspection}/>
        </details>;
      })}
    </details>}
    {unassigned.length>0 && <details className="disclosure"><summary className="disclosure">Review unassigned views</summary>
      <Views views={data.views.filter(v=>unassigned.includes(v.key))}/>
    </details>}
  </>;
}

function Cost({ledger,high}:{ledger:LedgerBasis;high?:number}) {
  const [changes,change]=useState<Changes>({});
  const [empty,setEmpty]=useState<(keyof Changes)[]>([]);
  const incomplete=empty.length>0;
  const v={...ledger.inputs,...changes};
  const upper=high ?? ledger.inputs.upgrade*1.5;
  const base=screenLedger(ledger,changes), stress=screenLedger(ledger,{...changes,upgrade:upper});
  const fields=ledger.terms==="purchase" ? ["conversion","displaced","cash","volume"] as const : ["conversion","volume"] as const;
  const labels={conversion:"Conversion ($)",displaced:"Lost margin ($/yr)",cash:"Wash or business cash before losses ($/yr)",volume:"Volume (%)"};
  return <div>
    {incomplete ? <p role="status">Enter the missing values or reset this test to restore the estimate.</p> : <>
    <p aria-live="polite"><strong>{price(base.perCharge)} / {price(stress.perCharge)} per charge</strong>
      {ledger.proxy!=null && <> · Depot {price(ledger.proxy)}</>}</p>
    <p className="layer-meta">{ledger.hypothetical?"Scenario only · ":""}{ledger.terms==="purchase"?"Purchase":"Monthly rent"} {money(v.price)} · Utility {money(v.upgrade)} / {money(upper)}{high==null?" (+50% test)":""}</p>
    <p className="layer-meta">Works {money(v.conversion)}{ledger.hypothetical && " assumed"}{ledger.terms==="purchase" && <> · Cash {money(v.cash)}/yr · Lost margin {ledger.hypothetical && !ledger.displacedRecorded && changes.displaced==null && !v.displaced ? "unpriced" : money(v.displaced)+"/yr"}</>}</p>
    </>}
    {ledger.hypothetical && ledger.terms==="purchase" && <small>Provisional purchase test. Confirm works and displaced income. Electricity and demand charges excluded.</small>}
    <details className="disclosure">
      <summary className="disclosure">Review costs and test lost income</summary>
      <p>{ledger.priceBasis}{!ledger.hypothetical && " · "+ledger.cashBasis}</p>
      {ledger.source?.startsWith("https://") && <a className="text-link" href={ledger.source} target="_blank" rel="noopener noreferrer">Source {ledger.date}</a>}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,140px),1fr))",gap:8}}>
        {fields.map(k=><label key={k}>{labels[k]}
          <input className="field" style={{display:"block",width:"100%",minWidth:0}} type="number" step="any" value={empty.includes(k) ? "" : v[k]}
            onChange={e=>{
              const n=e.currentTarget.valueAsNumber;
              if(e.currentTarget.value==="") setEmpty(old=>old.includes(k) ? old : [...old,k]);
              else if(validChange(k,n)) {setEmpty(old=>old.filter(x=>x!==k));change(old=>({...old,[k]:n}));}
            }}/>
        </label>)}
      </div>
      {!incomplete && <p>{Math.round(base.sessions).toLocaleString("en-US")} charges per year · {money(base.annualCost)} / {money(stress.annualCost)} annual cost</p>}
      {ledger.terms==="purchase" && ledger.inputs.cash>0 && <button className="paper-btn" type="button" onClick={()=>{setEmpty(old=>old.filter(k=>k!=="cash"));change(old=>({...old,cash:0}));}}>Test zero income credit</button>}{" "}
      <button className="text-link" type="button" onClick={()=>{setEmpty([]);change({});}}>Reset this test</button>
      <p className="layer-meta">Changes stay in this view. Confirm the refit budget and lost income for each layout.</p>
    </details>
  </div>;
}

function Inspect({data,item,image,mapMode,select,initialArea}:{data:Analysis;item:Layout;image?:Aerial;mapMode?:GuideMode;initialArea?:string;select:(id:string)=>void}) {
  const zones=item.zones ?? data.native;
  const [mode,setMode]=useState<GuideMode>("clean");
  const [selected,focusArea]=useState<{id:string;area:string}>();
  const focus=selected?.id===item.id?selected.area:initialArea??item.drawing.rows[0]?.area??"";
  const setFocus=(area:string)=>focusArea({id:item.id,area});
  const zone=zones.find(z=>z.label===focus);
  const frame=item.zones ? data.studyImage : image;
  const sketch=frame && sketchCase(item.drawing,zones,frame);
  const key=zone?.id || zone?.label || "route";
  const keys=[...(item.links[key] ?? []),...(item.zones ? [] : data.inspection?.references[key] ?? [])];
  const views=data.views.filter(v=>keys.includes(v.key));
  const dimensions=frame && outlineDimensions(zone,frame.bounds,frame);
  const total=count(item);
  return <>
    <p><strong>{total} drawn</strong> · {item.supported==null?"Operating count unknown":item.supported+" supported"}
      {item.route?.status==="conflict" ? <> · 0 conditional</> : total>(item.supported??0) && <> · {total-(item.supported??0)} conditional</>} · {item.rights} with documented rights</p>
    {item.zones && <p className="layer-meta">Filed alternative · Excluded from the shared stall count pending measurements and use rights.</p>}
    {frame && sketch ? <ScenarioPlate data={data} item={item} image={image} select={select} mapMode={mapMode} setFocus={setFocus} mode={mode} setMode={setMode}/> : <p>Layout needs a matched image and drawing.</p>}
    <p><strong>Field test</strong> · {item.test}</p>
    {item.zones && item.drawing.condition!==item.test && item.drawing.condition!==item.route?.note && <p>{item.drawing.condition}</p>}
    {item.ledger?.hypothetical && <p>{item.ledger.cashBasis}</p>}
    {item.ledger ? <Cost key={item.id+JSON.stringify(item.ledger.inputs)} ledger={item.ledger} high={item.high}/> : data.canPrice && <p>{item.reason || "Cost pending a matching layout and verified commercial inputs."}</p>}
    <label>Inspect an area
      <select className="secondary" style={{width:"100%",minWidth:0}} value={focus} onChange={e=>setFocus(e.target.value)}>
        <option value="">Entry, queue and turning path</option>
        {zones.map(z=><option key={z.id || z.label} value={z.label}>{z.label} · {kinds[z.kind].label}</option>)}
      </select>
    </label>
    {zone && dimensions && <p>Approx. {dimensions[0]} × {dimensions[1]} ft across the outline.</p>}
    {zone && frame && item.drawing.rows.filter(r=>r.area===focus).map((r,i)=><RowTest row={r} zone={zone} frame={frame} key={i}/>)}
    <p>{zone ? zone.check || kinds[zone.kind].check : "Trace a vehicle from entry to exit during the peak queue. Check the accessible route and emergency access. A drawn path still needs a swept-path test."}</p>
    {zone?.useRight && <p>Use rights · {zone.useRight.status} · {zone.useRight.detail}</p>}
    {views.length ? <Views views={views} index={data.inspection}/> : <p className="layer-meta">No camera linked here. Capture both ends and the approach.</p>}
    <details className="disclosure"><summary className="disclosure">Clearance and access checks</summary>
      <p>Test 9 × 18 ft stalls and the required aisle at the narrowest point. Confirm accessible parking, the pedestrian route, turning room, queue storage and equipment space.</p>
      {item.checks.map((check,i)=><p key={i}>{check}</p>)}
    </details>
  </>;
}

/** Map selection lives in the workspace. Only mount this layout's evidence on demand. */
export function MapEvidence({data,image,item,mode,area}:{data:Analysis;image?:Aerial;item?:Layout;mode:GuideMode;area?:string}) {
  const [open,setOpen]=useState(!!area);
  return <details className="disclosure" open={open} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="disclosure">{item?.ledger ? "Cost inputs & evidence" : "Measurements & evidence"}</summary>
    {open && <div data-testid="area-review" style={{minWidth:0,overflowWrap:"anywhere"}}>
      {data.asOf && item?.zones && <small>Field study · {data.asOf}</small>}
      {item && <Inspect data={{...data,cases:[item]}} item={item} image={image} mapMode={mode}
        initialArea={area} select={()=>{}}/>}
      <AreaRegister data={data}/>
    </div>}
  </details>;
}

export default function VisitAnalysis({data,image}:{data:Analysis;image?:Aerial}) {
  const [id,select]=useState("");
  const cases=data.cases;
  const item=cases.find(c=>c.id===id) ?? cases.find(c=>c.id===data.fieldTest?.first.id) ?? cases.find(c=>c.id===data.initial) ?? cases[0];
  return <div data-testid="area-review" style={{minWidth:0,overflowWrap:"anywhere"}}>
    {data.warnings.map(w=><p key={w}>{w}</p>)}
    {data.fieldTest && <section aria-label="Conditional layout comparisons">
      <strong>Field tests · operating count unconfirmed</strong>
      {[data.fieldTest.first,data.fieldTest.smaller].map((test,index)=>test && cases.some(c=>c.id===test.id) ?
        <div key={test.id} style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:8,marginTop:6}}>
          <button type="button" className="paper-btn" aria-pressed={item?.id===test.id} onClick={()=>select(test.id)}>
            {index ? "Fallback" : "Test first"} · {test.stalls} stalls
          </button>
          <span>{price(test.base)} / {price(test.high)} per charge</span>
        </div> : null)}
      <p className="layer-meta">Base and higher power budgets. Verify the approach, operating release and terms before relying on either cost.</p>
    </section>}
    {cases.length>0 && <>
      <p><strong>Compare layouts</strong>
        {data.asOf && <> · Filed {data.asOf}</>}</p>
      <div className="table-scroll"><table className="decision-cost-table" data-testid="layout-compare-table">
        <caption>Layouts side by side</caption>
        <thead><tr><th>Layout</th><th>Stalls</th><th>Base</th><th>Higher</th><th>Conflicts</th><th>Clearance</th></tr></thead>
        <tbody>
          {cases.map(c=>{
            const conflict=c.route?.status==="conflict";
            const stalls=conflict?0:count(c);
            const base=c.ledger?screenLedger(c.ledger).perCharge:null;
            const high=c.ledger&&c.high!=null?screenLedger(c.ledger,{upgrade:c.high}).perCharge:null;
            return <tr key={c.id}>
              <th scope="row"><button type="button" className="text-link" aria-pressed={item?.id===c.id} onClick={()=>select(c.id)}>{layoutTitle(stalls || count(c), c.title)}</button></th>
              <td>{stalls}{conflict?" conditional":""}</td>
              <td>{conflict?"Withheld":price(base)}</td>
              <td>{conflict?"Withheld":price(high)}</td>
              <td>{conflict?"Access conflict":c.route?.status==="partial"?"Partial route":"None named"}</td>
              <td className={c.checks.some(check=>/short|fail|exceed/i.test(check))?"clearance-fail":undefined}>{c.checks[0]||"Check on site"}</td>
            </tr>;
          })}
        </tbody>
      </table></div>
      <label>Inspect layout
        <select className="secondary" aria-label="Inspect layout" style={{width:"100%",minWidth:0}} value={item?.id ?? ""} onChange={e=>select(e.target.value)}>
          {cases.map(c=>{
            const conflict=c.route?.status==="conflict";
            const stalls=conflict?0:count(c);
            return <option key={c.id} value={c.id}>{layoutLabel(stalls || count(c), c.title)}{conflict?" conditional":""}</option>;
          })}
        </select>
      </label>
    </>}
    {item ? <Inspect data={data} item={item} image={image} select={select}/>
      : <p>No validated drawing yet. Trace parking, unused land and convertible rows, then mark access and keep-clear areas.</p>}
    <AreaRegister data={data}/>
  </div>;
}
