import { useState } from "react";
import { forecast,markets,months,privateSiteFields,siteFields,siteTypes,stages } from "@/lib/tracker/model";
import type { Fields,Row,Value } from "@/lib/tracker/types";
import { Choice,display,gap,labels,type Context } from "./viewShared";

const activeStages=["Shortlist Pursuit","LOI Pursuit","Lease Negotiation","Contracted"];
const reportLabels:Record<string,string>={
  ...labels,month:"Month",count:"Sites",average:"Mean confidence (%)",operating:"Operating",
  contracted:"Contracted",pipeline:"Pipeline",demand:"Demand",gross:"Gross supply",weighted:"Weighted supply",
  grossGap:"Gross balance",weightedGap:"Weighted balance",unknown:"Groups missing weights"
};
function distribution(rows:Row[],key:string){
  const groups=new Map<string,Row[]>();
  for(const row of rows){
    const name=display(row.fields[key]);
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name)!.push(row);
  }
  return [...groups].map(([name,list]):Fields=>{
    const total=(k:string)=>{
      const values=list.map(r=>r.fields[k]).filter((v):v is number=>typeof v==="number");
      return values.length?values.reduce((a,b)=>a+b,0):null;
    };
    const n=list.filter(r=>typeof r.fields.confidence==="number").length;
    return {[key]:name,count:list.length,chargingQty:total("chargingQty"),fdrQty:total("fdrQty"),parkingQty:total("parkingQty"),
      average:n?(total("confidence")??0)/n:null};
  });
}

export function Performance({c}:{c:Context}){
  const [market,setMarket]=useState("");
  const [filter,setFilter]=useState("All sites");
  const all=c.sites.filter(s=>!market||s.fields.market===market);
  const stats:[string,(s:Row)=>boolean][]=[
    ["All sites",()=>true],
    ["Active pipeline",s=>activeStages.includes(String(s.fields.stage))],
    ["Contracted",s=>s.fields.stage==="Contracted"],
    ["Low confidence",s=>typeof s.fields.confidence==="number"&&s.fields.confidence<25&&
      !["On Hold","Dropped"].includes(String(s.fields.stage))]
  ];
  const chosen=all.filter(stats.find(([key])=>key===filter)![1]);
  return <>
    <div className="tv-line">
      <div><h2>Portfolio performance</h2><p className="tv-note">Counts reflect unarchived site records. Choose a measure to inspect its sites.</p></div>
      <Choice label="Market" options={markets} value={market} set={setMarket} blank="All markets"/>
    </div>
    <div className="tv-kpis">
      {stats.map(([name,condition])=><button type="button" className="paper-btn tv-stat" key={name} aria-pressed={name===filter} onClick={()=>setFilter(name)}>
        <span>{name}</span><strong>{all.filter(condition).length}</strong>
      </button>)}
    </div>
    <p className="tv-note">Active includes shortlist pursuit, LOI pursuit, lease negotiation and contracted. Low confidence is under 25%, excluding holds and drops.</p>
    <div className="tv-pair">
      {["market","stage"].map(key=><section key={key} className="tv-panel">
        <h3>{filter} by {key}</h3>
        {distribution(chosen,key).map(g=><div key={String(g[key])} className="tv-distribution">
          <span>{display(g[key])}</span><span><i style={{width:100*Number(g.count)/chosen.length+"%"}}/></span><strong>{g.count}</strong>
        </div>)}
        {!chosen.length&&<p className="tv-note">No matching sites.</p>}
      </section>)}
    </div>
    <ReportTable data={chosen.map(s=>s.fields)} columns={["address","market","stage","confidence","operational"]}/>
  </>;
}

function exportCsv(columns:string[],data:Fields[]){
  function csv(v:Value|undefined){
    let value=v==null?"":String(v);
    if(typeof v==="string"&&/^\s*[=+@\-\t\r\n]/.test(value))value="'"+value;
    return '"'+value.replace(/"/g,'""')+'"';
  }
  const text=[columns.map(k=>csv(reportLabels[k])).join(","),...data.map(row=>columns.map(k=>csv(row[k])).join(","))].join("\r\n");
  const href=URL.createObjectURL(new Blob(["\uFEFF",text],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a"); a.href=href;
  a.download="tracker-"+new Date().toISOString().slice(0,10)+".csv";
  a.click();
  setTimeout(()=>URL.revokeObjectURL(href),1000);
}

function ReportTable({data,columns}:{data:Fields[];columns:string[]}){
  return <div className="tv-panel tv-scroll tv-list">
    {columns.length===0?<p>Choose one or more fields.</p>:data.length===0?<p>No matching records.</p>:
    <table className="tv-table" aria-label="Report results"><thead><tr>{columns.map(k=><th key={k}>{reportLabels[k]}</th>)}</tr></thead>
      <tbody>{data.map((r,i)=><tr key={i}>{columns.map(k=><td key={k}>{display(r[k])}</td>)}</tr>)}</tbody>
    </table>}
  </div>;
}

export function Reports({c}:{c:Context}){
  const [market,setMarket]=useState("");
  const [stage,setStage]=useState("");
  const [type,setType]=useState("");
  const [group,setGroup]=useState("");
  const [month,setMonth]=useState("");
  const [monthly,setMonthly]=useState(false);
  const [fields,setFields]=useState(["address","market","siteType","stage","confidence","chargingQty","fdrQty","parkingQty"]);
  const [showFields,setShowFields]=useState(false);
  const visible=siteFields.filter(k=>c.snapshot.role!=="viewer"||!privateSiteFields.includes(k));
  const filtered=c.sites.filter(r=>(!market||r.fields.market===market)&&(!stage||r.fields.stage===stage)&&(!type||r.fields.siteType===type));
  const data:Fields[]=monthly?(market?[market]:markets).flatMap(m=>(month?[month]:months).map(key=>{
    const f=forecast(c.snapshot.rows,m,key);
    return {market:m,month:key,...f,grossGap:gap(f.gross,f.demand),weightedGap:gap(f.weighted,f.demand)};
  })):group?distribution(filtered,group):filtered.map(r=>r.fields);
  const columns=monthly?["market","month","demand","operating","contracted","pipeline","gross","weighted","grossGap","weightedGap","unknown"]:
    group?[group,"count","chargingQty","fdrQty","parkingQty","average"]:fields.filter(k=>visible.includes(k));
  return <>
    <div className="tv-line">
      <div><h2>Reports</h2>
        <p className="tv-note">{monthly?"Monthly charging figures use the same groups as Outlook.":"Site quantities reflect the site record. Group averages use known confidence values only."}</p></div>
      <div className="segmented" role="group" aria-label="Report basis">
        <button type="button" aria-pressed={!monthly} className={monthly?"segmented":"segmented on"} onClick={()=>setMonthly(false)}>Sites</button>
        <button type="button" aria-pressed={monthly} className={monthly?"segmented on":"segmented"} onClick={()=>setMonthly(true)}>Monthly supply</button>
      </div>
    </div>
    <div className="tv-tools">
      <Choice label="Market" value={market} options={markets} set={setMarket} blank="All markets"/>
      {monthly?<Choice label="Month" value={month} options={months} set={setMonth} blank="All months"/>:<>
        <Choice label="Stage" value={stage} options={stages} set={setStage} blank="All stages"/>
        <Choice label="Type" value={type} options={siteTypes} set={setType} blank="All types"/>
        <Choice label="Group by" value={group} options={["market","stage","siteType","operational","owner","provider"].filter(k=>visible.includes(k))} set={setGroup} blank="Individual sites"/>
        {!group&&<button type="button" className="paper-btn" aria-expanded={showFields} onClick={()=>setShowFields(!showFields)}>Fields · {columns.length}</button>}
      </>}
    </div>
    {showFields&&!group&&!monthly&&<div className="tv-panel tv-form">
      {visible.map(k=><label className="tv-check" key={k}>
        <input type="checkbox" className="check" checked={fields.includes(k)} onChange={e=>setFields(e.target.checked?[...fields,k]:fields.filter(f=>f!==k))}/>{labels[k]}
      </label>)}
    </div>}
    {group&&!monthly&&data.length>0&&<section className="tv-panel">
      <h3>Site count by {labels[group].toLowerCase()}</h3>
      {data.map(g=><div key={String(g[group])} className="tv-distribution">
        <span>{display(g[group])}</span><span><i style={{width:100*Number(g.count)/filtered.length+"%"}}/></span><strong>{g.count}</strong>
      </div>)}
    </section>}
    <div className="tv-line"><h3>{data.length} rows · revision {c.snapshot.revision}</h3>
      {c.snapshot.role!=="viewer"&&<button className="primary" type="button" disabled={!data.length||!columns.length} onClick={()=>exportCsv(columns,data)}>Export CSV</button>}
    </div>
    <ReportTable data={data} columns={columns}/>
  </>;
}
