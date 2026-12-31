"use client";

import { evaluate, startingPrice, type Evaluation, type Economics } from "@/lib/loi/economics";
import { dollars, powerGrid, quoteSummary, type Option } from "@/lib/loi/proposal";
import { Section } from "./Terms";
import s from "./Offers.module.css";

const ceiling=(v:number)=>v<0?"Fails at zero":dollars(Math.floor(v));
const cost=(r:Evaluation)=>r.ok?"$"+r.result.cpc.toFixed(2):"—";
function cell(r:Evaluation) {
  if(!r.ok)return <span title={r.missing.join(", ")}>—</span>;
  return <b className={r.result.passes?s.pass:s.fail}>{cost(r)}{!r.result.passes?" *":""}</b>;
}
function Remedy({test}:{test:Evaluation}){
  if(!test.ok)return <p>Check {test.missing.join(", ")}.</p>;
  const r=test.result;
  if(r.passes)return <p className={s.pass}>{dollars(Math.floor(r.headroom))} annual headroom.</p>;
  return <p className={s.fail}>{r.priceLimit<0?"Even zero price fails.":"Reduce by "+dollars(Math.ceil(r.priceCut))+"."} {r.upgradeLimit<0?"Free power work alone cannot restore parity.":"Alternatively seek "+dollars(Math.ceil(r.contribution))+" toward works."} Recheck terms or exit.</p>;
}
export function Results({o}:{o:Option}){
  const plan=evaluate(o.base), stress=evaluate(o.base,o.stress),area=o.base.structure==="area-lease";
  const both=[plan,stress];
  const status=Object.keys(o.stress).length>0;
  const rows=[
    ["Price ceiling",...both.map(r=>r.ok?ceiling(r.result.priceLimit)+(area?"/mo":""):"—")],
    ["Max. net upgrade",...both.map(r=>r.ok?ceiling(r.result.upgradeLimit):"—")],
    ["Upfront cash",...both.map(r=>r.ok?dollars(Math.round(r.result.upfront)):"—")],
    ["Business cash / yr",...both.map(r=>r.ok?dollars(Math.round(r.result.annualCash)):"—")],
    ["Sessions / yr",...both.map(r=>r.ok?Math.round(r.result.sessions).toLocaleString("en-US"):"—")],
  ];
  if(area||o.base.structure==="leasehold")rows.push(["All-in / mo",...both.map(r=>r.ok?dollars(r.result.monthlyEquivalent):"—")]);
  if(area)rows.push(["All-in ceiling / mo",...both.map(r=>r.ok?ceiling(r.result.monthlyLimit!):"—")]);
  return <section className={s.results} aria-label="Opening economics">
    <div className={s.row}><h4>At opening</h4><span>Depot {dollars(o.base.benchmark)}</span></div>
    <div className={s.scroll}><table><thead><tr><th>Per charge</th><th>Plan</th><th>Downside</th></tr></thead>
      <tbody><tr><th>Cost</th><td>{cell(plan)}</td><td>{status?cell(stress):"Unset"}</td></tr>
        {rows.map(([label,a,b])=><tr key={label}><th>{label}</th><td>{a}</td><td>{status?b:"—"}</td></tr>)}</tbody>
    </table></div>
    {plan.ok&&<p>{area?"Price is starting monthly rent. ":""}{o.powerStatus} · {dollars(o.base.upgrade)} power. {o.powerStatus==="Estimate"?"Verify scope and delivery.":""}</p>}
    {(!plan.ok||!plan.result.passes)&&<Remedy test={plan}/>}
    {status&&<><b>Joint downside</b><Remedy test={stress}/></>}
    {(o.target!=null||o.limit!=null)&&plan.ok&&<p>Target {dollars(o.target)}. {o.approvalRef?"Verify original authority.":"No authority recorded."}</p>}
  </section>;
}
export function Matrix({o,e,title}:{o:Option;e:Economics;title:string}){
  const grid=powerGrid(o),area=e.structure==="area-lease",q=quoteSummary(o);
  const rows:[string,number|null][]=[
    ["Opening",o.base.price],
    ["Target",o.target===null?null:startingPrice(e,o.target)],
    ["Review",o.review===null?null:startingPrice(e,o.review)],["Ask",q.ask],
  ];
  for(const v of o.quotes)if(v.amount!==null&&v.amount!==q.ask)rows.push([v.scope||v.status,v.amount]);
  if(!grid.length)return <p>Add a power cost in Operations.</p>;
  return <Section title={title}>
    <p>{e.stalls??"?"} stalls · {e.posts??"?"} posts · {e.volume??"?"}% sessions. * Above benchmark. A dash means the case is incomplete.</p>
    <div className={s.scroll} tabIndex={0} role="region" aria-label={title}><table><thead><tr><th>{area?"Rent / mo":"Price"}</th>
      {grid.map(x=><th key={x}>{dollars(x)}<br/>power</th>)}<th>Max.<br/>upgrade</th></tr></thead>
      <tbody>{rows.map(([label,price],index)=>{
        if(price===null)return null;
        const result=evaluate(e,{price,upgrade:grid[0]});
        return <tr key={index}><th>{label}<br/>{dollars(price)}</th>
          {grid.map(upgrade=><td key={upgrade}>{cell(evaluate(e,{price,upgrade}))}</td>)}
          <td>{result.ok?ceiling(result.result.upgradeLimit):"—"}</td></tr>;
      })}</tbody></table></div>
    {area&&<p>Targets and thresholds are translated into starting rent. A limit below fixed occupancy costs has no feasible starting rent.</p>}
  </Section>;
}
