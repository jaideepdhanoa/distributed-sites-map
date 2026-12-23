import Link from "next/link";
import { useEffect, useState } from "react";
import { siteDossierHref } from "@/lib/siteLink";
import type { ConnectionOption, ConnectionReview } from "@/lib/tracker/connectionTypes";
import type { Row } from "@/lib/tracker/types";
import { display } from "./viewShared";
import "./connections.css";

type Results = Map<string, ConnectionOption[]>;
type Props = {revision:number; sites:Row[]; editable:boolean; openSite:(row:Row)=>void};

// The parent unmounts this view on a revision or grant change. Never merge
// these private, independently changing records into tracker or editor state.
function useConnections(revision:number) {
  const [result,setResult]=useState<Results|string|null>(null);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let pending:AbortController|undefined;
    async function refresh(){
      if(document.hidden){
        pending?.abort();
        setResult(null);
        return;
      }
      pending?.abort();
      const request=pending=new AbortController();
      try {
        const response=await fetch("/api/acquisition/tracker?connections=1",{
          cache:"no-store",signal:AbortSignal.any([request.signal,AbortSignal.timeout(12000)])
        });
        if(request.signal.aborted)return;
        if(response.status===401||response.status===403){
          setResult("Acquisition review access is unavailable.");
          return;
        }
        if(!response.ok)throw Error();
        const data:ConnectionReview=await response.json();
        if(request.signal.aborted)return;
        if(!Number.isInteger(data.revision)||!Array.isArray(data.rows))throw Error();
        if(data.revision!==revision){
          setResult("The tracker changed. Waiting for the latest revision.");
          return;
        }
        const options:Results=new Map();
        for(const row of data.rows){
          if(!row.id||options.has(row.id)||!Array.isArray(row.options))throw Error();
          options.set(row.id,row.options);
        }
        setResult(options);
      }catch{
        if(!request.signal.aborted)setResult("Could not load acquisition records. The comparison is unavailable.");
      }
    }
    void refresh();
    const timer=setInterval(refresh,60000);
    window.addEventListener("focus",refresh);
    window.addEventListener("online",refresh);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{
      pending?.abort();
      clearInterval(timer);
      window.removeEventListener("focus",refresh);
      window.removeEventListener("online",refresh);
      document.removeEventListener("visibilitychange",refresh);
    };
  },[revision,attempt]);
  return {result,retry:()=>{setResult(null);setAttempt(n=>n+1)}};
}

function CopyReferral({id}:{id:string}){
  const [feedback,setFeedback]=useState<"copied"|"manual"|null>(null);
  useEffect(()=>{
    if(feedback!=="copied")return;
    const timer=setTimeout(()=>setFeedback(null),3500);
    return ()=>clearTimeout(timer);
  },[feedback]);
  async function copy(){
    try{await navigator.clipboard.writeText(id);setFeedback("copied")}
    catch{setFeedback("manual")}
  }
  return <>
    <button type="button" className="text-link" onClick={copy}>Copy referral ID</button>
    {feedback==="copied"&&<span className="tv-covered" role="status">ID copied</span>}
    {feedback==="manual"&&<span role="status">Copy this ID manually <code>{id}</code></span>}
  </>;
}

function sourceDate(value:string){
  const date=new Date(value);
  if(Number.isNaN(date.valueOf()))return value;
  return <time dateTime={value} title={value}>{date.toLocaleString("en-US",{
    dateStyle:"medium",timeStyle:value.length>10?"short":undefined,timeZone:"UTC"
  })}{value.length>10?" UTC":""}</time>;
}

function Referral({option,editable}:{option:ConnectionOption;editable:boolean}){
  const {id,name,address,market,linked,hint,sourceStatus,decision,sourceUpdatedAt,distributed}=option;
  const stale=linked&&!hint;
  return <div className="tc-referral">
    <div className="tc-meta">
      <strong className="tc-state" data-status={stale?"check":linked?"saved":"suggestion"}>
        {stale?"Check saved link":linked?"Saved link":"Suggestion"}
      </strong>
      <span>{hint||"The saved referral no longer meets the matching criteria."}</span>
    </div>
    <div className="tc-detail">
      <div>
        <strong>{name}</strong>
        <div className="tv-muted">{address!==name&&(address||"Address unavailable")+" · "}{market}</div>
        {sourceUpdatedAt&&<small>Source updated {sourceDate(sourceUpdatedAt)}</small>}
      </div>
      <div><span className="tc-label">Source status</span>{sourceStatus||"Unreported"}</div>
      <div><span className="tc-label">Decision</span>{decision?decision[0].toUpperCase()+decision.slice(1):"None filed"}</div>
    </div>
    <div className="tc-links">
      <Link className="text-link" prefetch={false} href={"/properties/"+encodeURIComponent(id)}>Open referral</Link>
      {hint&&distributed&&<Link className="text-link" prefetch={false}
        href={siteDossierHref(distributed.siteId,distributed.market)}>Distributed Sites · {distributed.name}</Link>}
      {editable&&!linked&&hint&&<CopyReferral id={id}/>}
    </div>
  </div>;
}

export function TrackerConnections({revision,sites,editable,openSite}:Props){
  const {result,retry}=useConnections(revision);
  const rows=sites.map(site=>{
    const options=result instanceof Map?result.get(site.id):undefined;
    const saved=options?.find(option=>option.linked);
    const missing=!!site.fields.referralId&&!saved;
    return {site,options,missing,check:missing||!!saved&&!saved.hint};
  });
  const error=typeof result==="string"?result:rows.some(row=>!row.options)?"The comparison is incomplete.":null;
  return <section className="tc-review" aria-label="Acquisition comparison">
    <div>
      <h3>Acquisition comparison</h3>
      <p className="tv-note">Read-only review. Suggestions are unconfirmed. Check the parcel, unit and offer before linking.
        Distributed Sites links belong to the referral.</p>
      {editable&&<p className="tv-note">To link a verified referral, copy its ID and open the tracker address, then choose <strong>Acquisition link</strong>.</p>}
    </div>
    {result===null?<p className="tv-note" role="status">Loading acquisition records…</p>:
      error?<div className="tv-line tv-warning" role="alert">{error}
        <button className="paper-btn" type="button" onClick={retry}>Retry comparison</button>
      </div>:!rows.length?<p className="tv-note">No matching records.</p>:<>
        <div className="tc-totals">
          <span><b>{rows.filter(r=>r.options?.some(o=>o.linked)&&!r.check).length}</b> linked</span>
          <span><b>{rows.filter(r=>r.check).length}</b> to check</span>
          <span><b>{rows.filter(r=>!r.site.fields.referralId&&r.options?.length).length}</b> with suggestions</span>
          <span><b>{rows.filter(r=>!r.site.fields.referralId&&!r.options?.length).length}</b> without candidates</span>
        </div>
        {rows.map(({site,options,missing})=><article className="tc-site" key={site.id} aria-label={display(site.fields.address)}>
          <div className="tc-tracker">
            <span className="tc-label">Tracker site</span>
            <button className="text-link" type="button" onClick={()=>openSite(site)}>{display(site.fields.address)}</button>
            <div className="tv-muted">{display(site.fields.market)} · {display(site.fields.siteType)}</div>
            <div className="tc-stage"><span className="tc-label">Tracker stage</span>{display(site.fields.stage)}</div>
          </div>
          <div>
            {missing&&<div className="tc-referral tc-meta">
              <strong className="tc-state" data-status="check">Check saved link</strong>
              The saved referral is unavailable.
            </div>}
            {!options?.length&&!missing&&<div className="tc-referral tv-muted">No candidate</div>}
            {options?.map(option=><Referral key={option.id} option={option} editable={editable}/>)}
          </div>
        </article>)}
      </>}
  </section>;
}
