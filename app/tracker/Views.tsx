import { useRef,useState } from "react";
import { demandId,forecast,markets,measures,months } from "@/lib/tracker/model";
import type { Patch,Row } from "@/lib/tracker/types";
import { Balance,display,gap,labels,monthLabels,Period,type Context,type Props } from "./viewShared";
import { Editor,Sites } from "./TrackerRecords";
import { Performance,Reports } from "./TrackerReports";
import "./views.css";

export default function Views(p:Props){
  const [market,setMarket]=useState(markets[0]);
  const [month,setMonth]=useState(()=>{
    const now=new Date().toISOString().slice(0,7);
    return months.find(m=>m>=now)??months[months.length-1];
  });
  const rows=p.snapshot.rows.filter(r=>!r.fields.archived);
  const c:Context={...p,market,setMarket,month,setMonth,rows,sites:rows.filter(r=>r.kind==="site"),
    editable:p.snapshot.role!=="viewer"&&!p.snapshot.readOnly};
  return <div className="tv" key={p.tab+"-"+p.snapshot.role}>
    {p.tab==="dashboard"&&<Plan c={c} outlook={false}/>}
    {p.tab==="outlook"&&<Plan c={c} outlook/>}
    {p.tab==="sites"&&<Sites c={c}/>}
    {p.tab==="add"&&(c.snapshot.role!=="viewer"?<Editor c={c} kind="site" done={()=>c.navigate("sites")}/>:<p>Site editing is unavailable in read-only mode.</p>)}
    {p.tab==="performance"&&<Performance c={c}/>}
    {p.tab==="reports"&&<Reports c={c}/>}
  </div>;
}

function Overview({c}:{c:Context}){
  const {market,month}=c;
  const selected=forecast(c.snapshot.rows,market,month);
  const data=months.map(m=>({key:m,...forecast(c.snapshot.rows,market,m)}));
  const peak=Math.max(1,...data.map(d=>Math.max(d.gross,d.demand??0)));
  return <>
    <div className="tv-kpis">
      <div><span>Demand</span><strong>{display(selected.demand)}</strong><small>Charging · {monthLabels[month]}</small></div>
      <div><span>Gross supply</span><strong>{selected.gross}</strong><small>{selected.operating} operating · {selected.contracted} contracted · {selected.pipeline} pipeline</small></div>
      <div><span>Weighted supply</span><strong>{display(selected.weighted)}</strong><small>{selected.unknown?selected.unknown+" groups need confidence":"Operating and contracted at 100%"}</small></div>
      <div><span>Weighted balance</span><strong><Balance value={gap(selected.weighted,selected.demand)}/></strong>
        <small>Gross balance <Balance value={gap(selected.gross,selected.demand)}/></small></div>
    </div>
    <section className="tv-panel">
      <div className="tv-line">
        <h3>{market} charging outlook</h3>
        <div className="tv-legend"><span>Demand</span><span>Gross</span><span>Weighted</span></div>
      </div>
      <div className="tv-scroll">
        <div className="tv-chart">
          {data.map((d,i)=>{
            const summary=monthLabels[d.key]+" · Demand "+display(d.demand)+" · Gross "+d.gross+" · Weighted "+d.weighted;
            return <button key={d.key} className="text-link tv-bar" type="button" title={summary} aria-label={summary} aria-pressed={d.key===month} onClick={()=>c.setMonth(d.key)}>
              <span className="tv-bars"><i style={{height:(d.demand??0)/peak*100+"%"}}/><i style={{height:d.gross/peak*100+"%"}}/><i style={{height:d.weighted/peak*100+"%"}}/></span>
              <span>{i%3===0?monthLabels[d.key].slice(0,3)+" ’"+d.key.slice(2,4):""}</span>
            </button>;
          })}
        </div>
      </div>
      <p className="tv-note">Choose a month to inspect its figures. A dash indicates missing demand. Balances are supply minus demand.</p>
    </section>
    <section className="tv-panel">
      <div className="tv-line"><h3>Charging by market · {monthLabels[month]}</h3></div>
      <div className="tv-scroll"><table className="tv-table" aria-label="Charging by market"><thead><tr>
        {["Market","Demand","Operating","Contracted","Pipeline","Gross","Weighted","Weighted balance"].map(s=><th key={s}>{s}</th>)}
      </tr></thead><tbody>{markets.map(m=>{
        const f=forecast(c.snapshot.rows,m,month);
        return <tr key={m}><th scope="row">{m}</th><td>{display(f.demand)}</td><td>{f.operating}</td><td>{f.contracted}</td>
          <td>{f.pipeline}</td><td>{f.gross}</td><td>{display(f.weighted)}</td><td><Balance value={gap(f.weighted,f.demand)}/></td></tr>;
      })}</tbody></table></div>
    </section>
  </>;
}

type Input={qty:number|null;expected:number;original:number|null};
type Cells=Record<string,Record<string,Input>>;
function Plan({c,outlook}:{c:Context;outlook:boolean}){
  const {rows,editable,market,month,markDirty}=c;
  const [draft,setDraft]=useState<Cells>({});
  const [editing,setEditing]=useState<Row|"new"|null>(null);
  const [busy,setBusy]=useState(false);
  const focused=useRef<{id:string;month:string;base:Input}|null>(null);
  const grid=useRef<HTMLDivElement>(null);
  const groups=rows.filter(r=>r.kind==="group"&&r.fields.market===market);
  const lines=outlook?groups:measures.map((measure):Row=>{
    const id=demandId(market,measure);
    return rows.find(r=>r.id===id)??{kind:"demand",id,fields:{market,measure},versions:{},updatedAt:""};
  });
  const removed=Object.keys(draft).filter(id=>!lines.some(row=>row.id===id));
  const count=Object.values(draft).reduce((n,row)=>n+Object.keys(row).length,0);
  const blocked=busy||count>0;
  const totals=outlook?months.map(m=>forecast(c.snapshot.rows,market,m)):[];
  if(editing)return <Editor c={c} kind="group" row={editing==="new"?undefined:editing} done={()=>setEditing(null)}/>;
  function change(id:string,m:string,base:Input,qty:number|null){
    const line={...draft[id]};
    const previous=line[m]??(focused.current?.id===id&&focused.current.month===m?focused.current.base:base);
    if(previous.original===qty)delete line[m];
    else line[m]={...previous,qty};
    const next={...draft,[id]:line};
    if(!Object.keys(line).length)delete next[id];
    setDraft(next);
    markDirty(Object.keys(next).length>0);
  }
  function reset(){
    setDraft({});focused.current=null;markDirty(false);
  }
  async function commit(){
    if(!editable||busy||!count||removed.length)return;
    const patches:Patch[]=Object.entries(draft).map(([id,cells])=>{
      const patch:Patch={kind:outlook?"group":"demand",id,changes:{},expected:{}};
      if(!outlook){
        const row=lines.find(l=>l.id===id)!;
        for(const key of ["market","measure"])if(row.versions[key]===undefined){
          patch.changes[key]=row.fields[key];patch.expected[key]=0;
        }
      }
      for(const [m,cell] of Object.entries(cells)){
        patch.changes[m]=cell.qty;patch.expected[m]=cell.expected;
      }
      return patch;
    });
    setBusy(true);
    try{if(await c.save(patches,outlook?"Monthly supply":"Monthly demand"))reset();}
    finally{setBusy(false);}
  }
  return <>
    <div className="tv-line">
      <div><h2>{outlook?"Charging outlook":"Capacity dashboard"}</h2><p className="tv-note">{outlook?"Each group has its own schedule and delivery stage.":"Monthly charging supply and demand across markets."}</p></div>
      <Period c={c} lock={blocked}/>
    </div>
    {!outlook&&<Overview c={c}/>}
    <section className="tv-panel">
      <div className="tv-line">
        <div><h3>{outlook?"Monthly supply":"Monthly demand"} · {market}</h3>
          <p className="tv-note">{count?count+" unsaved cells. Totals reflect saved data.":editable?"Leave an unknown value blank. Enter zero for a known zero.":"Read-only figures. A dash indicates a missing value."}</p>
        </div>
        <div className="tv-tools">
          <button className="paper-btn" type="button" onClick={()=>{
            const el=grid.current?.querySelector<HTMLElement>("[data-period='"+month+"']");
            if(el&&grid.current)grid.current.scrollLeft=el.offsetLeft-(el.parentElement?.firstElementChild?.clientWidth??0);
          }}>Go to {monthLabels[month]}</button>
          {outlook&&editable&&<button type="button" disabled={blocked} className="paper-btn" onClick={()=>setEditing("new")}>Add group</button>}
          {count>0&&<button className="paper-btn" disabled={busy} type="button" onClick={()=>{if(confirm("Discard unsaved monthly changes?"))reset();}}>Discard</button>}
          {editable&&<button className="primary" type="button" disabled={busy||!count||removed.length>0} onClick={commit}>Save changes</button>}
        </div>
      </div>
      {removed.map(id=><p className="tv-warning" key={id}>
        A group in this draft was moved or archived. Copy your edits before discarding this draft. {display(c.snapshot.rows.find(r=>r.id===id)?.fields.site)} · {Object.entries(draft[id]).map(([m,v])=>m+" = "+display(v.qty)).join(", ")}
      </p>)}
      <div className="tv-scroll tv-planning" ref={grid}>
        <table className="tv-table" aria-label={outlook?"Monthly supply":"Monthly demand"}>
          <thead><tr><th className="tv-first">{outlook?"Group":"Measure"}</th>{months.map(m=><th key={m} data-period={m} className={m===month?"tv-current":""}>{monthLabels[m]}</th>)}</tr></thead>
          <tbody>
            {lines.map(row=>{
              const name=outlook?String(row.fields.site):labels[String(row.fields.measure)];
              const linked=c.sites.find(s=>s.id===row.fields.siteId);
              return <tr key={row.id}>
                <th scope="row" className="tv-first">
                  {outlook&&editable?<button type="button" className="text-link" disabled={blocked} onClick={()=>setEditing(row)}>{name}</button>:name}
                  {outlook&&<><small>{row.fields.enabled?"":"Excluded · "}{display(row.fields.stage)}{row.fields.confidence!=null?" · "+row.fields.confidence+"%":""}</small>
                    <small>{linked?String(linked.fields.address):"Standalone"}{row.fields.rating?" · "+row.fields.rating:""}</small>
                    {row.fields.comments&&<small>{String(row.fields.comments)}</small>}</>}
                  {row.updatedAt&&c.snapshot.role!=="viewer"&&<button className="text-link" type="button" disabled={blocked} onClick={()=>c.history(row)}>History</button>}
                </th>
                {months.map(m=>{
                  const original=typeof row.fields[m]==="number"?Number(row.fields[m]):null;
                  const base={original,qty:original,expected:row.versions[m]??0};
                  const touched=draft[row.id]?.[m];
                  const stale=touched&&touched.expected!==base.expected;
                  return <td key={m} className={stale?"tv-stale":touched?"tv-changed":m===month?"tv-current":""}>
                    {editable?<input aria-label={name+" · "+m} className="field tv-cell" type="number" min="0" step="1" inputMode="numeric" disabled={busy}
                      placeholder="—" value={(touched?touched.qty:original)??""}
                      onFocus={()=>{focused.current={id:row.id,month:m,base};}} onBlur={()=>{focused.current=null;}}
                      onChange={e=>change(row.id,m,base,e.target.value===""?null:Number(e.target.value))}/>:display(original)}
                    {stale&&<small>Saved {display(original)}</small>}
                  </td>;
                })}
              </tr>;
            })}
          </tbody>
          {outlook&&<tfoot>{["Demand","Gross supply","Gross balance","Weighted supply","Weighted balance"].map((name,i)=>
            <tr key={name}><th className="tv-first" scope="row">{name}</th>
              {totals.map((t,j)=><td key={months[j]}>{i===0?display(t.demand):i===1?t.gross:i===2?<Balance value={gap(t.gross,t.demand)}/>:i===3?display(t.weighted):<Balance value={gap(t.weighted,t.demand)}/>}</td>)}
            </tr>)}</tfoot>}
        </table>
      </div>
      {outlook&&!groups.length&&<p className="tv-note">No supply groups for this market.</p>}
      {outlook&&<p className="tv-note">Weighted supply includes operating and contracted quantities in full. Unweighted pipeline quantities appear in gross supply only.</p>}
    </section>
  </>;
}
