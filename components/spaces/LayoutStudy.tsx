import {useMemo, useState} from "react";
import {amounts} from "@/lib/charging/model";
import {layoutStudy, type LayoutTrial} from "@/lib/spaces/layoutStudy";
import {filedApproach, namedSketch} from "@/lib/spaces/layoutAnnotations";
import {sketchCase} from "@/lib/spaces/parcelLayout";
import OptionAerial from "./OptionAerial";

type Study = Parameters<typeof layoutStudy>[0];
const dollars=(value:number|null)=>value==null ? "—" : amounts(value,2);
const difference=(value:number|null)=>value==null ? "—" : Math.abs(value)<.005 ? "Same" :
  (value>0 ? "+" : "−")+amounts(Math.abs(value),2);
const extra=(t:LayoutTrial)=>t.delta===0 ? "Same count" : (t.delta>0?"+":"")+t.delta+(Math.abs(t.delta)===1?" stall":" stalls");

/** A read-only preview. Changing a comparison never changes the map or the shared mix. */
export function LayoutStudy({site,assessment,cases,selected,groups,ledger,baseUtility,higherUtility,workingCondition}:Study) {
  const trials=useMemo(()=>layoutStudy({site,assessment,cases,selected,groups,ledger,baseUtility,higherUtility,workingCondition}),
    [site,assessment,cases,selected,groups,ledger,baseUtility,higherUtility,workingCondition]);
  const [choice,choose]=useState("");
  const [open,setOpen]=useState(false);
  const reference=trials[0], current=trials.find(t=>t.id===choice) ?? trials[1] ?? reference;
  const drawing=useMemo(()=>open && current ? namedSketch(sketchCase(current.layout,site.zones,site.frame),current.layout.rows) : null,
    [current,open,site]);
  if (site.inspectionPaused) return <p role="status">Seller availability on hold. Keep this drawing for reference.</p>;
  if (!reference || !assessment.image) return null;
  if (trials.length===1) return <small>No other layout cleared the current geometry and access checks.</small>;
  const zones=site.zones.filter(z=>current.layout.rows.some(r=>r.area===z.label));
  const priced=reference.base!=null;
  return <details className="disclosure" data-testid="layout-comparison" onToggle={e=>setOpen(e.currentTarget.open)}
    style={{fontSize:13,lineHeight:1.45,overflowWrap:"anywhere",marginBlock:10}}>
    <summary className="disclosure" style={{cursor:"pointer",fontWeight:700}}>
      Compare alternatives · {trials.length-1}
    </summary>
    {open && <>
      <label>Preview only
        <select className="secondary" aria-label="Preview alternative" value={current.id}
          style={{width:"100%",minHeight:44}} onChange={e=>choose(e.target.value)}>
          {trials.map(t=><option key={t.id} value={t.id}>{t.stalls} · {t.label}</option>)}
        </select>
      </label>
      <div aria-live="polite">
        <strong>{current.label}</strong>
        <div>{current.stalls} conditional stalls · {extra(current)} vs {reference.stalls}</div>
        {drawing && <OptionAerial image={assessment.image} zones={site.zones.filter(z=>zones.includes(z) || z.kind==="clear")}
          sketch={drawing} focus={zones} guide={false}/>}
        {priced && current.base!=null ? <>
          <table style={{width:"100%",fontVariantNumeric:"tabular-nums",textAlign:"right",fontSize:12}}>
            <caption style={{textAlign:"left",fontWeight:700}}>Cost per charge</caption>
            <thead><tr><th scope="col" style={{textAlign:"left"}}>Utility</th><th scope="col">Selected</th><th scope="col">Trial</th><th scope="col">Change</th></tr></thead>
            <tbody>{(["Base","Higher"] as const).map((label,i)=><tr key={label}>
              <th scope="row" style={{textAlign:"left"}}>{label}</th>
              <td>{dollars(i?reference.high:reference.base)}</td>
              <td>{dollars(i?current.high:current.base)}</td>
              <td>{difference(i?current.highChange:current.change)}</td>
            </tr>)}</tbody>
          </table>
          <small>Same site terms, utility budgets, operating cash and utilization. Reprice service, construction changes and lost income before adopting a trial.</small>
        </> : <small>{current.annualRoom!=null ? "Conversion costs and displaced income still need pricing." : "Geometry only. A matching current cost basis is required."}</small>}
          {current.annualRoom!=null && <p>{current.annualRoom>=0 ?
            amounts(current.annualRoom)+"/year available for added costs before losing the base advantage." :
            amounts(-current.annualRoom)+"/year above break-even before added costs."}</p>}
        <p><b>Check on site</b> · {current.check}</p>
        <small>{filedApproach(drawing).length ? "Confirm the proposed route and exit." : "Trace entry, turns and exit."} Verify use rights and peak circulation.</small>
        {workingCondition && <p>Review the shared acquisition conditions below before changing this layout.</p>}
      </div>
    </>}
  </details>;
}
