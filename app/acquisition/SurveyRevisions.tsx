"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { SurveyChange, SurveyHistoryEntry, SurveyPreviewRow } from "@/lib/acquisition/surveyRevisions";
import { externalSource } from "./presentation";

const endpoint = "/api/acquisition/survey-revisions";
const kinds = { original: "Original offer", repeat: "Same terms", correction: "Corrected terms" };

function when(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function EvidenceLink({ url }: { url: string }) {
  const href = externalSource(url);
  return href ? <a className="text-link" href={href} target="_blank" rel="noreferrer">Open original email ↗</a> : null;
}

function Changes({ changes }: { changes: SurveyChange[] }) {
  return changes.length > 0 ? <dl className="acq-facts">{changes.map(change =>
    <div key={change.field}><dt>{change.field}</dt><dd>
      <span className="acq-pre">Earlier · {change.before ?? "Unreported"}</span><br />
      <span className="acq-pre">Incoming · {change.after ?? "Unreported"}</span>
    </dd></div>)}</dl> : null;
}

type SurveyPage = { nextCursor: string | null; total: number };
async function readPages<T, K extends string>(query: URLSearchParams, signal: AbortSignal, field: K) {
  type Page = SurveyPage & Record<K, T[]> & { primaryId?: string; primaryVersion?: number };
  const rows: T[] = [];
  const seen = new Set<string>();
  let first: Page | undefined;
  for (;;) {
    const response = await fetch(endpoint + "?" + query, { cache: "no-store", signal });
    const page = await response.json();
    if (!response.ok) throw Error(page.error || "Unable to load the survey.");
    const current: Page = page;
    first ??= current;
    if (current.total !== first.total || !Array.isArray(current[field])) throw Error("The survey changed. Reload the comparison.");
    rows.push(...current[field]);
    if (!current.nextCursor) {
      if (rows.length !== current.total) throw Error("The survey changed. Reload the comparison.");
      return { rows, primaryId: first.primaryId, primaryVersion: first.primaryVersion };
    }
    if (seen.has(current.nextCursor)) throw Error("Unable to verify the next survey page.");
    seen.add(current.nextCursor);
    query.set("cursor", current.nextCursor);
  }
}

export default function SurveyRevisions({ site, sites, canReview, onChange }: {
  site: AcquisitionSite; sites: AcquisitionSite[]; canReview: boolean; onChange(): void;
}) {
  const router = useRouter();
  const [entries, setEntries] = useState<SurveyHistoryEntry[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyPrimary, setHistoryPrimary] = useState({ id: "", version: 0 });
  const [undo, setUndo] = useState<number | null>(null);
  const [undoReason, setUndoReason] = useState("");
  const [matching, setMatching] = useState(false);
  const [query, setQuery] = useState("");
  const [primaryId, setPrimaryId] = useState("");
  const [preview, setPreview] = useState<SurveyPreviewRow[] | null>(null);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [epoch, setEpoch] = useState(0);
  const sending = useRef(false);
  const receipt = useRef({ body: "", key: "" });
  useEffect(() => {
    const controller = new AbortController();
    setHistoryError(""); setEntries([]);
    readPages<SurveyHistoryEntry, "entries">(new URLSearchParams({ siteId: site.id }), controller.signal, "entries")
      .then(data => { if (!controller.signal.aborted) {
        if (!data.primaryId || data.primaryVersion === undefined) throw Error("Unable to verify survey history.");
        setEntries(data.rows); setHistoryPrimary({ id: data.primaryId, version: data.primaryVersion });
      } })
      .catch(error => { if (!controller.signal.aborted) setHistoryError(error.message); });
    return () => controller.abort();
  }, [site.id, site.version, epoch]);

  useEffect(() => {
    setPreview(null); setChecked(new Set()); setSelection({}); setReason(""); setNotice("");
    if (!primaryId || !matching) return;
    const controller = new AbortController();
    readPages<SurveyPreviewRow, "options">(new URLSearchParams({ primaryId, incomingId: site.id }), controller.signal, "options")
      .then(data => { if (!controller.signal.aborted) setPreview(data.rows); })
      .catch(error => { if (!controller.signal.aborted) setNotice(error.message); });
    return () => controller.abort();
  }, [matching, primaryId, site.id, site.version, epoch]);

  const anchor = (site.address || site.name).trim().toLowerCase();
  const needle = query.trim().toLowerCase();
  const options = sites.flatMap(other => {
    if (other.id === site.id || other.recordKind !== "lead") return [];
    const mail = other.sources.find(source => source.isCurrent && source.sourceSystem === "gmail");
    if (!mail) return [];
    const address = (other.address || other.name).trim().toLowerCase();
    const matches = needle ? [other.address, other.name, other.market].some(value => value?.toLowerCase().includes(needle)) : address === anchor;
    return matches || other.id === primaryId ? [{ other, at: mail.sourceUpdatedAt || mail.observedAt }] : [];
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  function candidate(row: SurveyPreviewRow) {
    const chosen = selection[row.incoming.siteId];
    return chosen ? row.candidates.find(item => item.primary.siteId === chosen) :
      row.candidates.length === 1 ? row.candidates[0] : undefined;
  }
  function toggle(id: string, value: boolean) {
    setChecked(previous => {
      const next = new Set(previous);
      if (value) next.add(id); else next.delete(id);
      return next;
    });
  }

  async function save() {
    if (sending.current || !canReview || !preview || !reason.trim() || !checked.size) return;
    const matches = preview.flatMap(row => {
      const pair = candidate(row), incoming = row.incoming;
      if (!pair || !checked.has(incoming.siteId)) return [];
      const { primary, predecessor } = pair;
      return [{ primaryId: primary.siteId, incomingId: incoming.siteId, predecessorId: predecessor.siteId,
        primaryVersion: primary.version, incomingVersion: incoming.version, predecessorVersion: predecessor.version,
        primaryKey: primary.key, primaryRevision: primary.revision, incomingKey: incoming.key, incomingRevision: incoming.revision,
        predecessorKey: predecessor.key, predecessorRevision: predecessor.revision,
        sameOffer: true, sameSuite: true, reason: reason.trim() }];
    });
    if (matches.length !== checked.size) return;
    const body = JSON.stringify({ options: matches });
    if (receipt.current.body !== body) receipt.current = { body, key: crypto.randomUUID() };
    sending.current = true; setBusy(true); setNotice("");
    try {
      const res = await fetch(endpoint, { method: "POST", body,
        headers: { "content-type": "application/json", "idempotency-key": receipt.current.key } });
      const result = await res.json();
      if (!res.ok) {
        if (res.status === 409) { setChecked(new Set()); setPreview(null); }
        throw Error(result.error || "Unable to save the survey review.");
      }
      const redirect = matches.find(match => match.incomingId === site.id);
      setPrimaryId(""); setMatching(false); setEpoch(value => value + 1);
      if (redirect) router.replace("/properties/" + redirect.primaryId + "?section=history");
      onChange();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to save the survey review."); }
    finally { sending.current = false; setBusy(false); }
  }

  const latest = entries.filter(entry => entry.active && entry.reviewId !== null)
    .reduce<SurveyHistoryEntry | undefined>((last, entry) => (entry.reviewId ?? 0) > (last?.reviewId ?? 0) ? entry : last, undefined);
  async function withdraw(entry: SurveyHistoryEntry) {
    if (sending.current || !canReview || !undoReason.trim() || !historyPrimary.id || latest?.reviewId !== entry.reviewId) return;
    const body = JSON.stringify({ withdraw: { primaryId: historyPrimary.id, incomingId: entry.siteId, reviewId: entry.reviewId,
      primaryVersion: historyPrimary.version, incomingVersion: entry.version, reason: undoReason.trim() } });
    if (receipt.current.body !== body) receipt.current = { body, key: crypto.randomUUID() };
    sending.current = true; setBusy(true); setNotice("");
    try {
      const response = await fetch(endpoint, { method: "POST", body,
        headers: { "content-type": "application/json", "idempotency-key": receipt.current.key } });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409) { setUndo(null); setEpoch(value => value + 1); }
        throw Error(result.error || "Unable to separate the latest submission.");
      }
      setUndo(null); setUndoReason(""); setEpoch(value => value + 1); onChange();
    } catch (error) { setNotice(error instanceof Error ? error.message : "Unable to separate the submission."); }
    finally { sending.current = false; setBusy(false); }
  }

  return <section aria-label="Broker survey revisions" className="acq-card">
    <div className="acq-heading"><h3>Broker survey revisions</h3>
      {canReview && <button className="paper-btn" type="button" disabled={busy}
        onClick={() => { setMatching(!matching); setQuery(""); setPrimaryId(""); }}>
        {matching ? "Cancel comparison" : "Compare with earlier survey"}</button>}
    </div>
    {entries.length > 1 && <ol className="acq-history">{entries.map(entry =>
      <li key={entry.reviewId ?? "original"}><strong>{kinds[entry.kind]}{!entry.active && entry.kind !== "original" && " · Link withdrawn"}</strong> · {when(entry.sourceAt)}
        <div>{entry.name}</div>{entry.actor && <p>{entry.actor} · {entry.reason}</p>}
        {entry.withdrawal && <p>Separated by {entry.withdrawal.actor} · {entry.withdrawal.reason}</p>}
        <Changes changes={entry.changes} /><EvidenceLink url={entry.sourceUrl} />
        {entry.predecessor && <details className="disclosure"><summary className="disclosure">Earlier version used for this comparison</summary>
          <p className="acq-meta" style={{ overflowWrap: "anywhere" }}>Source revision {entry.predecessor.revision}</p>
          {externalSource(entry.predecessor.sourceUrl) && <a className="text-link" target="_blank" rel="noreferrer"
            href={externalSource(entry.predecessor.sourceUrl)!}>Open earlier email ↗</a>}
        </details>}
        {canReview && latest === entry && <div>
          <button className="text-link" type="button" disabled={busy}
            onClick={() => { setUndo(undo === entry.reviewId ? null : entry.reviewId); setUndoReason(""); }}>
            {undo === entry.reviewId ? "Cancel" : "Separate latest submission"}</button>
          {undo === entry.reviewId && <div className="acq-form"><label>Reason for separating this offer
            <textarea className="field" disabled={busy} value={undoReason} maxLength={2000} rows={2}
              onChange={e => setUndoReason(e.target.value)} /></label>
            <button type="button" className="paper-btn" disabled={busy || !undoReason.trim()}
              onClick={() => withdraw(entry)}>Restore separate referral</button></div>}
        </div>}
      </li>)}</ol>}
    {historyError && <p role="status">{historyError} <button className="text-link" type="button"
      onClick={() => setEpoch(value => value + 1)}>Reload history</button></p>}
    {matching && canReview && <div className="acq-form">
      <p>Choose an option from the earlier email to compare both surveys. Confirm each offer and suite that belongs together.</p>
      <label>Find the earlier survey<input className="field" type="search" value={query} disabled={busy} maxLength={200}
        placeholder={site.address || site.name} onChange={e => { setQuery(e.target.value); setPrimaryId(""); }} /></label>
      <label>Earlier survey option<select className="secondary" value={primaryId} disabled={busy}
        onChange={e => setPrimaryId(e.target.value)}>
        <option value="">Choose an earlier option</option>{options.map(({ other, at }) =>
          <option key={other.id} value={other.id}>{other.name} · {other.market} · {when(at)}</option>)}
      </select></label>
      {!options.length && <p>Search by address, site name or market to find the earlier email.</p>}
      {primaryId && !preview && !notice && <p role="status">Comparing survey options…</p>}
      {preview?.map(row => {
        const id = row.incoming.siteId, pair = candidate(row);
        return <section className="acq-source" aria-label={row.incoming.name} key={id}>
          <h4>{row.incoming.name}</h4>
          <p>{row.incoming.address !== row.incoming.name && row.incoming.address ? row.incoming.address + " · " : ""}{row.incoming.market} · {when(row.incoming.sourceAt)}</p>
          {row.issue && <p>{row.issue}</p>}
          {row.candidates.length > 1 && <label>Earlier offer<select className="secondary" value={selection[id] || ""} disabled={busy}
            onChange={e => { toggle(id, false); setSelection(previous => ({ ...previous, [id]: e.target.value })); }}>
            <option value="">Choose a matching offer</option>
            {row.candidates.map(c => <option key={c.primary.siteId} value={c.primary.siteId}>{c.primary.name} · {c.primary.address} · {when(c.primary.sourceAt)}</option>)}
          </select></label>}
          {pair && <>
            <p><strong>{kinds[pair.kind]}</strong> · {pair.predecessor.name} · {when(pair.predecessor.sourceAt)}</p>
            <Changes changes={pair.changes} />
            <details className="disclosure"><summary className="disclosure">Compare source excerpts</summary>
              <h4>Earlier email</h4><p className="acq-pre">{pair.predecessor.sourceText}</p><EvidenceLink url={pair.predecessor.sourceUrl} />
              <h4>Incoming email</h4><p className="acq-pre">{row.incoming.sourceText}</p><EvidenceLink url={row.incoming.sourceUrl} />
            </details>
            <label><input type="checkbox" className="check" disabled={busy || (checked.size >= 100 && !checked.has(id))} checked={checked.has(id)}
              onChange={e => toggle(id, e.target.checked)} /> I verified the same offer and suite for {row.incoming.name}</label>
          </>}
        </section>;
      })}
      {checked.size === 100 && <p>Save these 100 reviewed options before reviewing the next set.</p>}
      {!!checked.size && <label>Basis for these matches<textarea className="field" required rows={2}
        maxLength={2000} disabled={busy} value={reason} onChange={e => setReason(e.target.value)} /></label>}
      {preview && <button className="primary" type="button" disabled={busy || !checked.size || !reason.trim()} onClick={save}>
        {busy ? "Saving…" : "Save reviewed options (" + checked.size + ")"}</button>}
    </div>}
    {notice && <p role="status">{notice} {primaryId && !preview && <button type="button" className="text-link"
      onClick={() => setEpoch(value => value + 1)}>Refresh comparison</button>}</p>}
  </section>;
}
