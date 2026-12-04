"use client";
import { useRef, useState, type FormEvent } from "react";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { Mutate } from "./presentation";

export default function EvidenceForm({ site, mutate, onSaved }: {
  site?: AcquisitionSite; mutate: Mutate; onSaved: (siteId?: string) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef<{ signature: string; key: string; record: object } | null>(null);
  const sending = useRef(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (sending.current) return;
    const form = new FormData(e.currentTarget);
    const value = (name: string) => String(form.get(name) || "").trim();
    const siteName = site?.name ?? value("name"), market = site?.market ?? value("market");
    const sourceText = value("notes"), sourceUrl = value("sourceUrl");
    const observed = value("observed"), submittedAt = observed ? new Date(observed).toISOString() : "";
    if (!siteName || !market || !sourceText) { setError("Enter a site name, market and evidence note."); return; }
    if (sourceUrl && !/^https:\/\//i.test(sourceUrl)) { setError("Enter an https source link."); return; }
    const fact = value("fact"), reading = value("reading");
    if (Boolean(fact) !== Boolean(reading)) { setError("Enter both a fact name and its observed value."); return; }
    const uses = site?.uses ?? [...new Set(value("uses").split(",").map(s=>s.trim()).filter(Boolean))];
    const address = site?.address || value("address");
    const record = { sourceSystem: "manual", siteName, market, ...(address && {address}),
      uses, sourceText, ...(sourceUrl ? {sourceUrl} : {}), facts: fact ? { [fact]: reading } : {} };
    const internalUs = !site && value("reviewProgram") === "us-internal-referral";
    const signature = JSON.stringify([record, observed, internalUs, site?.version]);
    if (!request.current || request.current.signature !== signature) {
      const key = crypto.randomUUID(), observedAt = submittedAt || new Date().toISOString();
      const facts = site ? record.facts : { ...record.facts, "Submission date": new Date().toISOString().slice(0,10),
        ...(internalUs && { "Referral channel": "Internal referral", "Referral country": "US" }) };
      request.current = { key, signature, record: { ...record, facts, sourceKey: key, revision: key, observedAt } };
    }
    const { key, record: stableRecord } = request.current;
    setBusy(true); sending.current = true; setError("");
    try {
      const result = await mutate("evidence", { ...(site ? {siteId: site.id, expectedVersion: site.version} : {}), record: stableRecord }, key);
      onSaved(result.siteId || site?.id);
      request.current = null;
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save evidence."); }
    finally { setBusy(false); sending.current = false; }
  }
  return <form className="acq-form" onSubmit={submit}><h2>{site ? "Add evidence" : "Add a referral"}</h2>
    {!site && <div className="acq-fields">
      <label>Site name or identifying address<input className="field" name="name" required maxLength={400}/></label>
      <label>Market<input className="field" name="market" required maxLength={120}/></label>
      <label>Street address<input className="field" name="address" maxLength={1000}/></label>
      <label>Possible uses, separated by commas<input className="field" name="uses" maxLength={500} placeholder="Pit stop, service center"/></label>
    </div>}
    {!site && <label>Referral program<select className="field" name="reviewProgram" defaultValue=""><option value="">Unspecified or other</option><option value="us-internal-referral">Internal referral for a confirmed US site</option></select></label>}
    <label>Evidence note<textarea className="field" name="notes" required rows={4} maxLength={8000}
      placeholder="What did the source establish? Include any uncertainty." /></label>
    <div className="acq-fields"><label>Source link, if available<input name="sourceUrl" type="url" className="field" placeholder="https://" maxLength={2000}/></label>
      <label>Observed at, if earlier<input type="datetime-local" name="observed" className="field"/></label></div>
    <div className="acq-fields"><label>Fact name, if available<input name="fact" className="field" maxLength={100} placeholder="Utility capacity"/></label>
      <label>Observed value<input name="reading" className="field" maxLength={2000} placeholder="Include units or source qualification"/></label></div>
    {error && <p className="acq-alert" role="alert">{error}</p>}
    <div><button className="primary" disabled={busy}>{busy ? "Saving…" : site ? "Save evidence" : "Save referral"}</button></div>
  </form>;
}
