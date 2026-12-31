import {amounts} from "@/lib/charging/model";
import type {LayoutTrial} from "@/lib/spaces/layoutStudy";
const dollars=(value:number|null)=>value==null ? "—" : amounts(value,2);
const difference=(value:number|null)=>value==null ? "—" : Math.abs(value)<.005 ? "Same" :
  (value>0 ? "+" : "−")+amounts(Math.abs(value),2);
const extra=(t:LayoutTrial)=>t.delta===0 ? "Same count" : (t.delta>0?"+":"")+t.delta+(Math.abs(t.delta)===1?" stall":" stalls");

export function TrialDetails({reference,current}:{reference:LayoutTrial;current:LayoutTrial}) {
  const priced=reference.base!=null;
  return <div data-testid="layout-comparison" style={{fontSize:13,lineHeight:1.45,overflowWrap:"anywhere"}}>
    <p>{extra(current)} vs {reference.stalls} in the selected site layout.</p>
    <p><b>Check on site</b> · {current.check}</p>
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
  </div>;
}
