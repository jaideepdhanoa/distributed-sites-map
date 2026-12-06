"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { IdentityChange, IdentityRelation } from "@/lib/acquisition/identityReview";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ComparedReferral } from "@/lib/acquisition/propertyLink";
import { externalSource } from "./presentation";
import { propertyCandidates } from "@/lib/acquisition/identityCandidates";

const labels: Record<IdentityRelation,string> = { possible:"Possible match", same_place:"Same place", distinct:"Distinct places" };
type Props = {siteId:string; sites:AcquisitionSite[]; onChange():void};

export default function IdentityReview(props: Props) {
  return <Review key={props.siteId} {...props} />;
}

function ReferralIdentity({site}:{site:ComparedReferral}) {
  return <section><h4>{site.name}</h4>
    {site.uncertain && <p role="status">Resolve the corrected broker submission before confirming this property.</p>}
    {site.sources.map((source,index)=>{
      const url=externalSource(source.url ?? "");
      return <div key={index}>
        <strong>{source.name} · {source.market}</strong>
        <dl className="acq-facts">
          {source.fields.map(({field,value},i)=><div key={i}><dt>{field[0].toUpperCase()+field.slice(1)}</dt>
            <dd>{Array.isArray(value) ? value.join(", ") : value}</dd></div>)}
        </dl>
        {!source.fields.length && <p>Only a property name and market have been supplied.</p>}
        {url && <a className="text-link" href={url} target="_blank" rel="noreferrer">Open {source.system} source ↗</a>}
      </div>;
    })}
  </section>;
}

function Review({siteId, sites, onChange}: Props) {
  const router=useRouter();
  const [comparison,setComparison]=useState<ComparedReferral[]>([]);
  const [history, setHistory] = useState<IdentityChange[]>([]);
  const [query, setQuery] = useState("");
  const [otherId, setOtherId] = useState("");
  const [choice, setChoice] = useState<IdentityRelation | "reverse" | "">("");
  const [reason, setReason] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [epoch, setEpoch] = useState(0);
  const receipt = useRef({payload:"", key:""});
  const sending = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    setReady(false);setComparison([]);
    const params=new URLSearchParams({siteId});
    if (otherId) params.set("otherId",otherId);
    fetch("/api/acquisition/identity?" + params, {cache:"no-store",signal:controller.signal})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Unable to load relationship history.");
        if (!controller.signal.aborted) { setHistory(data.history); setComparison(data.comparison ?? []);setReady(true); }
      }).catch(error => { if (!controller.signal.aborted) setNotice(error.message); });
    return () => controller.abort();
  }, [siteId,otherId,epoch]);
  const site = sites.find(s => s.id === siteId);
  const other = sites.find(s => s.id === otherId);
  const first=comparison.find(item=>item.id===siteId),second=comparison.find(item=>item.id===otherId);
  const comparable=Boolean(first?.eligible && second?.eligible);
  const options = useMemo(() => site ? propertyCandidates(site, sites, query, new Set(history.map(r=>r.otherId))) : [],
    [site, sites, query, history]);
  const events = history.filter(change => change.otherId === otherId).sort((a,b) => b.revision - a.revision);
  const current = events[0];
  function select(id: string) {
    setOtherId(id); setChoice(""); setReason(""); setNotice("");
  }

  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current || !ready || !first || !second || !choice || !reason.trim()) return;
    const body = JSON.stringify({
      siteId, otherId, siteVersion:first.version, otherVersion:second.version, expectedRevision:current?.revision ?? 0,
      fingerprints:{site:first.digest,other:second.digest},
      reason:reason.trim(), ...(choice === "reverse" ? {action:"reverse"} : {action:"set",relation:choice}),
    });
    if (receipt.current.payload !== body) receipt.current = { payload:body, key:crypto.randomUUID() };
    setBusy(true); sending.current=true; setNotice("");
    try {
      const res = await fetch("/api/acquisition/identity", { method:"POST", body,
        headers:{"content-type":"application/json","idempotency-key":receipt.current.key} });
      const result = await res.json();
      if (!res.ok) {
        if (res.status === 409) { setEpoch(v=>v+1); onChange(); }
        throw Error(result.error || "Unable to save relationship.");
      }
      receipt.current = {payload:"",key:""}; setChoice(""); setReason("");
      setNotice("Relationship saved."); setEpoch(v=>v+1); onChange(); router.refresh();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to save relationship."); }
    finally { setBusy(false); sending.current=false; }
  }

  if (!site) return null;
  const visible = options.slice(0,30);
  return <section aria-label="Related property records">
    <h3>Related property records</h3>
    <p>Confirm the same offered premises to reuse physical research across referrals. Each referral keeps its own uses, terms and decision.</p>
    <label>Find a property<input className="field" type="search" value={query} maxLength={200} disabled={busy}
      onChange={e=>setQuery(e.target.value)} placeholder="Name, address or market"/></label>
    {ready && !options.length && !other && <p>{query ? "No matching records." : "Search for a property to compare."}</p>}
    {options.length > visible.length && <p>Showing {visible.length} of {options.length}. Refine the search to see other records.</p>}
    {(visible.length > 0 || other) && <label>Compare with<select className="secondary" value={otherId}
      disabled={busy || !ready} onChange={e=>select(e.target.value)}>
      <option value="">Choose a property</option>
      {other && !visible.some(o=>o.site.id===other.id) && <option value={other.id}>{other.name} · {other.market}</option>}
      {visible.map(o=><option key={o.site.id} value={o.site.id}>{o.site.name} · {o.site.market}{o.hint ? " · " + o.hint : ""}</option>)}
    </select></label>}
    {other && <>
      {first && second ? <div className="acq-grid"><ReferralIdentity site={first}/><ReferralIdentity site={second}/></div>
        : <p role="status">Loading current premises for comparison…</p>}
      <p>{[...new Set(other.sources.map(s=>s.sourceSystem))].join(" · ")} · {current?.relation ? labels[current.relation] : "Relationship unreviewed"}</p>
      {current?.relation==="same_place" && (current.needsReconfirmation
        ? <p role="status">The physical identity needs reconfirmation. Compare the current sources before reusing the research.</p>
        : <Link className="text-link" href={"/properties/"+site.id+"?section=evidence"}>Open property research</Link>)}
      <form className="acq-form" onSubmit={save}>
        <label>Relationship<select className="secondary" value={choice} disabled={busy || !ready}
          onChange={e=>setChoice(e.target.value as typeof choice)} required>
          <option value="">Choose an assessment</option>
          {Object.entries(labels).map(([k,v])=><option key={k} value={k} disabled={(k==="same_place" && !comparable) || (current?.relation===k && !(k==="same_place" && current.needsReconfirmation))}>{k==="same_place" && current?.needsReconfirmation ? "Reconfirm same place" : v}</option>)}
          {current && <option value="reverse">Reverse the latest change</option>}
        </select></label>
        <label>Reason<textarea className="field" rows={2} maxLength={2000} required disabled={busy || !ready}
          value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div><button type="submit" className="paper-btn" disabled={!ready || !first || !second || busy || !choice || !reason.trim()}>
          {busy ? "Saving…" : "Save relationship"}</button></div>
      </form>
      {events.length > 0 && <ol aria-label="Relationship history">{events.map(event=><li key={event.revision}>
        <strong>{event.relation ? labels[event.relation] : "Unreviewed"}{event.action==="reverse" ? " · Reversal" : ""}</strong>
        <div>{event.reason}</div><small>{event.actor} · {new Date(event.at).toLocaleString()}</small>
      </li>)}</ol>}
    </>}
    {!ready && <button className="paper-btn" type="button" onClick={()=>setEpoch(v=>v+1)}>Reload relationships</button>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
