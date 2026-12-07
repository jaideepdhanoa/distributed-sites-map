"use client";
import Link from "next/link";
import { useMemo, useRef, useState, type FormEvent } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import { existingReferralMatches, manualReferral } from "@/lib/acquisition/manualReferral";
import type { Mutate } from "./presentation";

export default function EvidenceForm({ site, mutate, onSaved, existingSites }: {
  site?: AcquisitionSite; existingSites?: AcquisitionSite[]; mutate: Mutate; onSaved: (siteId?: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<{ signature: string; key: string; record: object } | null>(null);
  const sending = useRef(false);
  const [candidate,setCandidate] = useState({name:"",address:"",market:"",sourceUrl:""});
  const matches = useMemo(() => existingSites ? existingReferralMatches(existingSites,candidate.name,candidate.address,candidate.market,candidate.sourceUrl) : [],[existingSites,candidate]);
  function change(key: keyof typeof candidate, value: string) {
    setCandidate(current=>({...current,[key]:value}));
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current) return;
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) || "").trim();
    try {
      const record = manualReferral({
        name:value("name"), address:value("address"), market:value("market"), uses:value("uses"),
        sourceUrl:value("sourceUrl"), documentUrl:value("documentUrl"), notes:value("notes"), fact:value("fact"), reading:value("reading"),
      }, site);
      const internalUs = !site && value("reviewProgram") === "us-internal-referral";
      const observed = value("observed");
      const signature = JSON.stringify([record, observed, internalUs, site?.version]);
      if (!request.current || request.current.signature !== signature) {
        const key = crypto.randomUUID(), now = new Date();
        const observedAt = observed ? new Date(observed).toISOString() : now.toISOString();
        const facts = site ? record.facts : { ...record.facts, "Submission date": now.toISOString().slice(0,10),
          ...(internalUs && { "Referral channel": "Internal referral", "Referral country": "US" }) };
        request.current = { key, signature, record: { ...record, facts, sourceKey: key, revision: key, observedAt } };
      }
      const { key, record: stableRecord } = request.current;
      setBusy(true); sending.current = true; setError("");
      const result = await mutate("evidence", { ...(site ? {siteId: site.id, expectedVersion: site.version} : {}), record: stableRecord }, key);
      onSaved(result.siteId || site?.id);
      request.current = null;
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save evidence."); }
    finally { setBusy(false); sending.current = false; }
  }
  return <form className="acq-form" onSubmit={submit}><h2>{site ? "Add evidence" : "Add a referral"}</h2>
    {!site && <>
      <label>Site name or identifying address, or paste a listing link<input className="field" name="name" onChange={e=>change("name",e.target.value)} maxLength={2000} placeholder="Street address, property name or https://…"/></label>
      <p className="acq-meta">A listing link is enough to start. Add the street address when known so the team can locate the property.</p>
    </>}
    <div className="acq-fields">
      {(!site || !site.address) && <label>Street address<input className="field" name="address" onChange={e=>change("address",e.target.value)} maxLength={1000} autoComplete="off"/></label>}
      {(!site || site.market === "Unassigned") && <label>Market<input className="field" name="market" onChange={e=>change("market",e.target.value)} maxLength={120}/></label>}
      {!site && <label>Possible uses, separated by commas<input className="field" name="uses" maxLength={500} placeholder="Pit stop, service center"/></label>}
      <label>Listing or source link, if available<input name="sourceUrl" onChange={e=>change("sourceUrl",e.target.value)} type="url" className="field" placeholder="https://" maxLength={2000}/></label>
      <label>Flyer or site plan link, if available<input name="documentUrl" type="url" className="field" placeholder="https://" maxLength={2000}/></label>
    </div>
    {matches.length > 0 && <section className="acq-source" aria-label="Possible existing properties"><h3>Possible existing properties</h3>
      <p>Open a matching property to add evidence there, or continue with a separate referral.</p>
      <ul>{matches.slice(0,5).map(({site:match,reason})=><li key={match.id}><Link className="text-link" href={{pathname:"/acquisition",query:{site:match.id}}}>{match.name}</Link> · {match.market} · {reason}</li>)}</ul>
      {matches.length > 5 && <p>{matches.length - 5} more matches. Add the market or use the intake search to narrow them.</p>}
    </section>}
    {!site && <label>Referral program<select className="secondary" name="reviewProgram" defaultValue=""><option value="">Unspecified or other</option><option value="us-internal-referral">Internal referral for a confirmed US site</option></select></label>}
    <label>Evidence note<textarea className="field" name="notes" rows={3} maxLength={8000}
      placeholder="What did the source establish?" /></label>
    <div className="acq-fields"><label>Fact name, if available<input name="fact" className="field" maxLength={100} placeholder="Utility capacity"/></label>
      <label>Observed value<input name="reading" className="field" maxLength={2000} placeholder="Include units or source qualification"/></label>
      <label>Observed at, if earlier<input type="datetime-local" name="observed" className="field"/></label>
    </div>
    {error && <p className="acq-alert" role="alert">{error}</p>}
    <div><button className="primary" disabled={busy}>{busy ? "Saving…" : site ? "Save evidence" : "Save referral"}</button></div>
  </form>;
}
