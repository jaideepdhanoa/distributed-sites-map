"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { IdentityChange, IdentityRelation } from "@/lib/acquisition/identityReview";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { locationInputs } from "@/lib/acquisition/location";
import { externalSource } from "./presentation";
import { propertyCandidates } from "@/lib/acquisition/identityCandidates";

const labels: Record<IdentityRelation,string> = { possible:"Possible match", same_place:"Same place", distinct:"Distinct places" };
type Props = {siteId:string; sites:AcquisitionSite[]; onChange():void};

export default function IdentityReview(props: Props) {
  return <Review key={props.siteId} {...props} />;
}

function ReferralIdentity({site}:{site:AcquisitionSite}) {
  const sources=site.sources.filter(row=>row.isCurrent && !row.surveySourceSiteId);
  const {dossier}=locationInputs(sources);
  const premises=[...new Set(sources.flatMap(row=>Object.entries(row.facts)
    .filter(([key,value])=>/^(?:(?:offered|listed) premises|premises|suite|unit(?: number)?|building number)$/i.test(key) && value.trim())
    .map(([,value])=>value)))];
  return <section><h4>{site.name}</h4><dl className="acq-facts">
    <div><dt>Address</dt><dd>{site.address || "Unconfirmed"} · {site.market}</dd></div>
    <div><dt>Offered premises</dt><dd>{premises.join(" · ") || "Unrecorded"}</dd></div>
    <div><dt>Parcel in source</dt><dd>{dossier.parcels.map(row=>row.value).join(" · ") || "Unrecorded"}</dd></div>
    <div><dt>Pin in source</dt><dd>{dossier.point ? dossier.point.latitude.toFixed(5)+", "+dossier.point.longitude.toFixed(5) : "Unconfirmed"}</dd></div>
  </dl>{sources.slice(0,3).map(row=>{
    const url=externalSource(row.sourceUrl);
    return url ? <div key={row.sourceSystem+"|"+row.sourceKey}><a className="text-link" href={url} target="_blank" rel="noreferrer">Open {row.sourceSystem} source ↗</a></div> : null;
  })}</section>;
}

function Review({siteId, sites, onChange}: Props) {
  const router=useRouter();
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
    setReady(false);
    fetch("/api/acquisition/identity?siteId=" + encodeURIComponent(siteId), {cache:"no-store",signal:controller.signal})
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error || "Unable to load relationship history.");
        if (!controller.signal.aborted) { setHistory(data.history); setReady(true); }
      }).catch(error => { if (!controller.signal.aborted) setNotice(error.message); });
    return () => controller.abort();
  }, [siteId, epoch]);
  const site = sites.find(s => s.id === siteId);
  const other = sites.find(s => s.id === otherId);
  const options = useMemo(() => site ? propertyCandidates(site, sites, query, new Set(history.map(r=>r.otherId))) : [],
    [site, sites, query, history]);
  const events = history.filter(change => change.otherId === otherId).sort((a,b) => b.revision - a.revision);
  const current = events[0];
  function select(id: string) {
    setOtherId(id); setChoice(""); setReason(""); setNotice("");
  }

  async function save(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current || !ready || !site || !other || !choice || !reason.trim()) return;
    const body = JSON.stringify({
      siteId, otherId, siteVersion:site.version, otherVersion:other.version, expectedRevision:current?.revision ?? 0,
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
      <div className="acq-grid"><ReferralIdentity site={site}/><ReferralIdentity site={other}/></div>
      <p>{[...new Set(other.sources.map(s=>s.sourceSystem))].join(" · ")} · {current?.relation ? labels[current.relation] : "Relationship unreviewed"}</p>
      {current?.relation==="same_place" && (current.needsReconfirmation
        ? <p role="status">The physical identity needs reconfirmation. Compare the current sources before reusing the research.</p>
        : <Link className="text-link" href={"/properties/"+site.id+"?section=evidence"}>Open property research</Link>)}
      <form className="acq-form" onSubmit={save}>
        <label>Relationship<select className="secondary" value={choice} disabled={busy || !ready}
          onChange={e=>setChoice(e.target.value as typeof choice)} required>
          <option value="">Choose an assessment</option>
          {Object.entries(labels).map(([k,v])=><option key={k} value={k} disabled={current?.relation===k && !(k==="same_place" && current.needsReconfirmation)}>{k==="same_place" && current?.needsReconfirmation ? "Reconfirm same place" : v}</option>)}
          {current && <option value="reverse">Reverse the latest change</option>}
        </select></label>
        <label>Reason<textarea className="field" rows={2} maxLength={2000} required disabled={busy || !ready}
          value={reason} onChange={e=>setReason(e.target.value)}/></label>
        <div><button type="submit" className="paper-btn" disabled={!ready || busy || !choice || !reason.trim()}>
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
