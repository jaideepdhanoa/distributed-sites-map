import { useState } from "react";
import { defaultConfidence,groupStages,markets,numericFields,privateSiteFields,siteTypes,stages } from "@/lib/tracker/model";
import type { Fields,Row,Value } from "@/lib/tracker/types";
import { Choice,display,labels,matches,patch,type Context } from "./viewShared";

const sections=[
  ["Site","address","market","siteType","stage","confidence","operational","owner","mooveLead","priority","health"],
  ["Capacity","chargingQty","fdrQty","parkingQty","stallCount","offhailQty","employeeQty","additionalQty"],
  ["Commercial and delivery","provider","dealStructure","waymoReview","utility","powerStatus","costPerCharger","fdob","fdobQuarter","ldoo","targetLoi","targetLease"],
  ["Next actions and risks","nextStep","dueDate","riskCategory","riskLevel","keyRisk","mitigation","notes"],
  ["Closeout","closedDate","closeReason","revisitBy"]
];
const groupSections=[["Delivery","site","market","siteId","rating","stage","confidence","enabled","comments"]];
const choices:Record<string,readonly string[]>={
  market:markets,siteType:siteTypes,stage:stages,
  priority:["P1","P2","P3","Other"],health:["On Track","Watch","At Risk","Blocked","Other"],
  riskLevel:["High","Medium","Low","Other"],
  riskCategory:["Power","Zoning / Permitting","Commercial","Legal / Title","Landlord","Waymo Requirements","Construction","Timeline","Other"],
  powerStatus:["Not Started","Application Submitted","Study / Design","Upgrade Required","Confirmed","Energized","Other"],
  dealStructure:["Lease","Sublease","Ground Lease + CSA","Charging Services Order","License","Lease Assignment","Acquisition","Lease + CSA","Other"]
};
const notes=["comments","notes","nextStep","keyRisk","mitigation"];
const dates=["fdob","ldoo","dueDate","targetLoi","targetLease","closedDate","revisitBy"];
const defaultStage=stages.find(s=>s==="Shortlist Pursuit")??stages[0];
function normalize(value:Value){return String(value??"").toLowerCase().replace(/[^a-z0-9]/g,"");}

export function Editor({c,kind,row,done}:{c:Context;kind:"site"|"group";row?:Row;done:()=>void}){
  const group=kind==="group";
  const [base]=useState<Row>(()=>row??{
    id:crypto.randomUUID(),kind,fields:{},versions:{},updatedAt:""
  });
  const [values,setValues]=useState<Fields>(():Fields=>row?{...row.fields}:group?
    {market:c.market,stage:"Pipeline",enabled:true,site:""}:
    {market:c.market,stage:defaultStage,confidence:defaultConfidence(defaultStage),operational:false,address:""});
  const [busy,setBusy]=useState(false);
  const [links,setLinks]=useState(false);
  const current=c.snapshot.rows.find(r=>r.id===base.id);
  const admin=c.snapshot.role==="admin";
  const allowLink=admin&&!!c.snapshot.canLink&&!group;
  const changed=(v:Fields)=>Object.fromEntries(Object.entries(v).filter(([k,x])=>
    x!==base.fields[k]&&(!["referralId","caseId"].includes(k)||allowLink)));
  const delta=changed(values);
  const [dirty,setDirty]=useState(false);
  const viewer=c.snapshot.role==="viewer";
  const disabled=busy||!c.editable;
  const linkedGroups=group?[]:c.rows.filter(r=>r.kind==="group"&&r.fields.siteId===base.id);
  const outdated=current?.fields.archived===true;
  const labelKey=group?"site":"address";
  const similar=normalize(values[labelKey]);
  const duplicates=similar.length>=4?c.rows.filter(s=>s.kind===kind&&s.fields.market===values.market&&s.id!==base.id&&
    normalize(s.fields[labelKey]).includes(similar)):[];

  function set(key:string,value:Value){
    const next={...values,[key]:value};
    if(group&&key==="market")next.siteId="";
    if(!group&&key==="stage"&&values.confidence===defaultConfidence(String(values.stage))&&current?.versions.confidence===base.versions.confidence)
      next.confidence=defaultConfidence(String(value));
    const modified=!row||Object.keys(changed(next)).length>0;
    setValues(next); setDirty(modified);c.markDirty(modified);
  }
  function leave(){
    c.markDirty(false);
    done();
  }
  async function submit(archive=false){
    if(disabled||outdated)return;
    const fields=archive?{archived:!base.fields.archived}:delta;
    if(!Object.keys(fields).length)return;
    if(archive&&!confirm((base.fields.archived?"Restore ":"Archive ")+values[labelKey]+"?"+(dirty?" This will discard unsaved edits.":"")))return;
    setBusy(true);
    try{
      if(await c.save([patch(base,fields)],archive?(base.fields.archived?"Restore":"Archive")+" "+kind:"Save "+kind)){
        if(group)c.setMarket(String(values.market));
        leave();
      }
    }finally{setBusy(false);}
  }
  function input(key:string){
    const value=values[key]??"";
    const required=["stage","market","address","site"].includes(key);
    const options=group&&key==="stage"?groupStages:choices[key];
    const qty=numericFields.includes(key)||key==="confidence";
    const title=group&&key==="stage"?"Delivery stage":labels[key];
    const stale=!!row&&current&&(current.versions[key]??0)!==(base.versions[key]??0);
    if(viewer&&privateSiteFields.includes(key))return null;
    if(key==="enabled"||key==="operational")return <label key={key} className="tv-check">
      <input className="check" type="checkbox" checked={value===true} onChange={e=>set(key,e.target.checked)}/>{title}
      {stale&&<small>Saved {display(current?.fields[key])}</small>}</label>;
    const date=dates.includes(key)&&(!value||/^\d{4}-\d{2}-\d{2}$/.test(String(value)));
    return <label key={key} className={notes.includes(key)||key==="address"?"tv-label tv-wide":"tv-label"}>{title}
      {key==="siteId"?<select className="secondary" value={String(value)} onChange={e=>set(key,e.target.value)}>
        <option value="">Standalone schedule</option>
        {value&&!c.sites.some(s=>s.id===value&&s.fields.market===values.market)&&<option value={String(value)}>Unavailable link</option>}
        {c.sites.filter(s=>s.fields.market===values.market).map(s=><option key={s.id} value={s.id}>{String(s.fields.address)} · {display(s.fields.siteType)}</option>)}
      </select>:options?<select required={required} className="secondary" value={String(value)} onChange={e=>set(key,e.target.value)}>
        {!required&&<option value="">Choose…</option>}
        {value&&!options.includes(String(value))&&<option value={String(value)}>{value}</option>}
        {options.map(o=><option key={o} value={o}>{o}</option>)}
      </select>:notes.includes(key)?<textarea className="field" rows={3} value={String(value)} maxLength={32000} onChange={e=>set(key,e.target.value)}/>:
      <input className="field" type={qty?"number":date?"date":"text"} value={String(value)}
        required={required} min={qty?0:undefined} max={qty?(key==="confidence"?100:1000000):undefined}
        step={qty?(key==="confidence"?"any":1):undefined} maxLength={1024}
        onChange={e=>set(key,qty?(e.target.value===""?null:Number(e.target.value)):e.target.value)}/>}
      {stale&&<small>New saved value · {display(current?.fields[key])}</small>}
    </label>;
  }
  return <form className="tv-editor" onSubmit={e=>{e.preventDefault();void submit();}}>
    <div className="tv-line">
      <div><h2>{row?(c.editable?"Edit ":"View ")+kind:group?"Add group":"Add site"}</h2>
        <p className="tv-note">{group?"Enter monthly supply in Outlook after saving the group.":"Only scheduled groups contribute to the monthly charging outlook."}</p></div>
      <button className="close" type="button" aria-label="Close editor" disabled={busy} onClick={()=>{if(!dirty||confirm("Discard unsaved changes?"))leave();}}>✕</button>
    </div>
    {outdated&&<p className="tv-warning">This record was archived by another editor. Save a copy of your draft and reopen the record after it has been restored.</p>}
    {linkedGroups.length>0&&<p className="tv-note">Linked Outlook groups · {linkedGroups.map(r=>r.fields.site).join(", ")}. Unlink or archive these groups before moving or archiving this site.</p>}
    {duplicates.length>0&&<p className="tv-warning">Possible existing records · {duplicates.slice(0,4).map(r=>String(r.fields[labelKey])).join(", ")}. Check before adding another.</p>}
    {(group?groupSections:sections).map(([heading,...keys])=><fieldset className="tv-panel" disabled={disabled} key={heading}>
      <legend>{heading}</legend><div className="tv-form">{keys.map(input)}</div>
    </fieldset>)}
    {allowLink&&<section className="tv-panel">
      <button type="button" className="paper-btn" disabled={disabled} aria-expanded={links} onClick={()=>setLinks(!links)}>Acquisition link</button>
      {links&&<div className="tv-form">{input("referralId")}{input("caseId")}</div>}
    </section>}
    <div className="tv-actions">
      {admin&&row&&c.editable&&<button className="text-link" type="button" disabled={busy||outdated||linkedGroups.length>0} onClick={()=>submit(true)}>{row.fields.archived?"Restore":"Archive"}</button>}
      {row&&!viewer&&<button type="button" className="paper-btn" disabled={busy||dirty} onClick={()=>c.history(row)}>History</button>}
      {c.editable&&<button className="primary" type="submit" disabled={busy||outdated||!Object.keys(delta).length}>{busy?"Saving…":"Save "+kind}</button>}
    </div>
  </form>;
}

export function Sites({c}:{c:Context}){
  const [query,setQuery]=useState("");
  const [market,setMarket]=useState("");
  const [stage,setStage]=useState("");
  const [kind,setKind]=useState("");
  const [order,setOrder]=useState("Recently updated");
  const [row,setRow]=useState<Row|null>(null);
  const results=c.sites.filter(s=>matches(s,query)&&(!market||s.fields.market===market)&&
    (!stage||s.fields.stage===stage)&&(!kind||s.fields.siteType===kind)).sort((a,b)=>
      order==="Recently updated"?b.updatedAt.localeCompare(a.updatedAt):order==="Name"?String(a.fields.address??a.fields.site).localeCompare(String(b.fields.address??b.fields.site)):
      Number(b.fields.confidence??-1)-Number(a.fields.confidence??-1));
  if(row)return <Editor c={c} row={row} kind={row.kind==="site"?"site":"group"} done={()=>setRow(null)}/>;
  const columns=["market","siteType","stage","confidence","chargingQty","fdrQty","parkingQty","owner","powerStatus","nextStep"]
    .filter(k=>c.snapshot.role!=="viewer"||!privateSiteFields.includes(k));
  return <>
    <div className="tv-line"><h2>Sites · {results.length}</h2>
      <div className="tv-tools">
        {c.editable&&<button className="primary" type="button" onClick={()=>c.navigate("add")}>Add site</button>}
      </div>
    </div>
    <div className="tv-tools">
      <label className="tv-label">Search<input className="field" type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Site or keyword"/></label>
      <Choice label="Market" value={market} set={setMarket} options={markets} blank="All markets"/>
        <Choice label="Stage" value={stage} set={setStage} options={stages} blank="All stages"/>
        <Choice label="Type" value={kind} set={setKind} options={siteTypes} blank="All types"/>
      <Choice label="Sort by" value={order} set={setOrder} options={["Recently updated","Name","Confidence"]}/>
    </div>
    <div className="tv-scroll tv-panel tv-list"><table className="tv-table" aria-label="Sites">
      <thead><tr><th className="tv-first">Site or group</th>{columns.map(k=><th key={k}>{labels[k]}</th>)}</tr></thead>
      <tbody>{results.map(s=><tr key={s.id}>
        <th scope="row" className="tv-first">
          <button type="button" className="text-link" onClick={()=>setRow(s)}>{String(s.fields.address??s.fields.site)}</button>
          {s.fields.operational&&<small>Operational</small>}
        </th>
        {columns.map(k=><td key={k}>{display(s.fields[k])}</td>)}
      </tr>)}</tbody>
    </table>
    {!results.length&&<p className="tv-note">No matching records.</p>}</div>
  </>;
}
