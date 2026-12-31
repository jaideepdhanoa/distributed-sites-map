"use client";

import { useState } from "react";
import type { VisitAnalysis as Analysis } from "@/lib/spaces/visitAnalysis";
import { type Aerial, kinds, outlineDimensions } from "@/lib/spaces/options";
import { sketchCase, type RowSpec } from "@/lib/spaces/parcelLayout";
import { AISLE_FT, STALL_WIDTH_FT, STALL_DEPTH_FT, stallFootprint } from "@/lib/spaces/slots";
import { screenLedger, validChange, type Changes, type LedgerBasis } from "@/lib/charging/screenLedger";
import OptionAerial from "./OptionAerial";

type Layout=Analysis["cases"][number];
const price=(n?:number|null)=>n==null ? "Pending" : "$"+n.toFixed(2);
const money=(n:number)=>n.toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0});
const count=(c:Layout)=>c.drawing.rows.reduce((sum,r)=>sum+r.count,0);

function RowTest({row}:{row:RowSpec}) {
  const {angle,count}=row, {alongFt,depthFt}=stallFootprint(angle);
  const a=angle*Math.PI/180;
  const span=(count-1)*alongFt+STALL_WIDTH_FT*Math.sin(a)+STALL_DEPTH_FT*Math.cos(a);
  const aisle=AISLE_FT[angle===90?"stalls_90":angle===60?"stalls_60":"stalls_45"];
  return <p><strong>{count} at {angle}°</strong> · {span.toFixed(1)} ft of clear frontage · {depthFt.toFixed(1)} ft deep
    {" + "}{aisle} ft {row.sharedAisle?"shared ":""}aisle. Check poles, curbs and charger setbacks.</p>;
}

function Views({views}:{views:Analysis["views"]}) {
  return <>{views.map(v=><details className="disclosure" key={v.key}>
    <summary className="disclosure">{v.area} · {v.captureDate || "Undated"}{v.historical?" · historical":""}
      {v.heading!=null?" · "+Math.round(v.heading)+"°":""} · {v.visibility}</summary>
    <p>{v.viewpoint} · {v.angle}</p><p>{v.observation}</p>
    <p><strong>Verify on site</strong> · {v.nextCheck}</p>
    <a className="text-link" href={v.sourceUrl} target="_blank" rel="noopener noreferrer">Open Street View</a>
  </details>)}</>;
}

function Cost({ledger,high}:{ledger:LedgerBasis;high?:number}) {
  const [changes,change]=useState<Changes>({});
  const v={...ledger.inputs,...changes};
  const upper=high ?? ledger.inputs.upgrade*1.5;
  const base=screenLedger(ledger,changes), stress=screenLedger(ledger,{...changes,upgrade:upper});
  const fields=ledger.terms==="purchase" ? ["conversion","displaced","cash","volume"] as const : ["conversion","volume"] as const;
  const labels={conversion:"Conversion ($)",displaced:"Lost margin ($/yr)",cash:"Wash or business cash before losses ($/yr)",volume:"Volume (%)"};
  return <div>
    <p aria-live="polite"><strong>{price(base.perCharge)} / {price(stress.perCharge)} per charge</strong>
      {ledger.proxy!=null && <> · Depot {price(ledger.proxy)}</>}</p>
    <p className="layer-meta">{ledger.hypothetical?"Scenario only · ":""}{ledger.terms==="purchase"?"Purchase":"Monthly rent"} {money(v.price)} · Utility {money(v.upgrade)} / {money(upper)}{high==null?" (+50% test)":""}</p>
    <details className="disclosure">
      <summary className="disclosure">Review costs and test lost income</summary>
      <p>{ledger.priceBasis} · {ledger.cashBasis}</p>
      {ledger.source?.startsWith("https://") && <a className="text-link" href={ledger.source} target="_blank" rel="noopener noreferrer">Source {ledger.date}</a>}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(min(100%,140px),1fr))",gap:8}}>
        {fields.map(k=><label key={k}>{labels[k]}
          <input className="field" style={{display:"block",width:"100%",minWidth:0}} type="number" step="any" value={v[k]}
            onChange={e=>{const n=e.currentTarget.valueAsNumber;if(validChange(k,n)) change(old=>({...old,[k]:n}));}}/>
        </label>)}
      </div>
      <p>{Math.round(base.sessions).toLocaleString("en-US")} charges per year · {money(base.annualCost)} / {money(stress.annualCost)} annual cost</p>
      <button className="text-link" type="button" onClick={()=>change({})}>Reset this test</button>
      <p className="layer-meta">Changes stay in this view. Confirm the refit budget and lost income for each layout.</p>
    </details>
  </div>;
}

function Inspect({data,item,image}:{data:Analysis;item:Layout;image?:Aerial}) {
  const zones=item.zones ?? data.native;
  const [focus,setFocus]=useState(item.drawing.rows[0]?.area ?? "");
  const zone=zones.find(z=>z.label===focus);
  const frame=item.zones ? data.studyImage : image;
  const sketch=frame && sketchCase(item.drawing,zones,frame);
  const keys=item.links[zone?.id || zone?.label || "route"] ?? [];
  const views=data.views.filter(v=>keys.includes(v.key));
  const dimensions=frame && outlineDimensions(zone,frame.bounds,frame);
  const total=count(item);
  return <>
    <p><strong>{total} drawn</strong> · {item.supported==null?"Support unverified":item.supported+" supported"}
      {total>(item.supported??0) && <> · {total-(item.supported??0)} conditional</>} · {item.rights} with documented rights</p>
    {frame && sketch && <OptionAerial image={frame} zones={zones} sketch={sketch} guide inspectClear active={zone?.label} onSelect={setFocus}/>}
    <p><strong>Field test</strong> · {item.test}</p>
    {item.zones && item.drawing.condition!==item.test && <p>{item.drawing.condition}</p>}
    {item.ledger ? <Cost ledger={item.ledger} high={item.high}/> : data.canPrice && <p>{item.reason || "Cost pending a matching layout and verified commercial inputs."}</p>}
    <label>Inspect an area
      <select className="secondary" style={{width:"100%",minWidth:0}} value={focus} onChange={e=>setFocus(e.target.value)}>
        <option value="">Entry, queue and turning path</option>
        {zones.map(z=><option key={z.id || z.label} value={z.label}>{z.label} · {kinds[z.kind].label}</option>)}
      </select>
    </label>
    {zone && dimensions && <p>Approx. {dimensions[0]} × {dimensions[1]} ft across the outline.</p>}
    {item.drawing.rows.filter(r=>r.area===focus).map((r,i)=><RowTest row={r} key={i}/>)}
    <p>{zone ? zone.check || kinds[zone.kind].check : "Trace a vehicle from entry to exit during the peak queue. Check the accessible route and emergency access. A drawn path still needs a swept-path test."}</p>
    {zone?.useRight && <p>Use rights · {zone.useRight.status} · {zone.useRight.detail}</p>}
    {views.length ? <Views views={views}/> : <p className="layer-meta">No camera linked here. Capture both ends and the approach.</p>}
    <details className="disclosure"><summary className="disclosure">Clearance and access checks</summary>
      <p>Test 9 × 18 ft stalls and the required aisle at the narrowest point. Confirm accessible parking, the pedestrian route, turning room, queue storage and equipment space.</p>
      {item.checks.map((check,i)=><p key={i}>{check}</p>)}
    </details>
  </>;
}

export default function VisitAnalysis({data,image}:{data:Analysis;image?:Aerial}) {
  const [id,select]=useState("");
  const item=data.cases.find(c=>c.id===id) ?? data.cases[0];
  return <div data-testid="area-review" style={{minWidth:0,overflowWrap:"anywhere"}}>
    {data.warnings.map(w=><p key={w}>{w}</p>)}
    {item ? <>
      <p><strong>Compare {data.cases.length} {data.cases.length===1?"layout":"layouts"}</strong>
        {data.asOf && <> · Filed {data.asOf}</>} · Choose one at a time</p>
      <select className="secondary" aria-label="Inspect layout" style={{width:"100%",minWidth:0}} value={item.id} onChange={e=>select(e.target.value)}>
        {data.cases.map(c=><option key={c.id} value={c.id}>{c.title} · {count(c)} stalls{c.ledger?" · "+price(screenLedger(c.ledger).perCharge):""}</option>)}
      </select>
      <Inspect data={data} item={item} image={image} key={item.id}/>
    </> : <p>No validated drawing yet. Trace parking, unused land and convertible rows, then mark access and keep-clear areas.</p>}
    <p className="layer-meta">{data.views.length} camera observations · {data.unlinked.length} without an area link</p>
    {data.unlinked.length>0 && <details className="disclosure"><summary className="disclosure">Check unlinked views for additional space</summary>
      <Views views={data.views.filter(v=>data.unlinked.includes(v.key))}/>
    </details>}
  </div>;
}
