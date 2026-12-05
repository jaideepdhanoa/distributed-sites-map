"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DealProps, SiteProps } from "@/lib/types";
import type { Note } from "@/lib/actions/notes";
import { canWrite, useActionStatus } from "./actions/panel";
import {
  layoutApproaches, layoutName, operatingCriteria, operatingFacts, operatingNoteBody, operatingStatuses,
  powerCommitmentCovers, readOperatingNote, scopeApplies, type OperatingCriterion, type OperatingFinding,
} from "@/lib/selection/operatingReview";

type Props = { deal: DealProps; site?: SiteProps | null };
type Entry = { note: Note; finding: OperatingFinding };

async function readEntries(id: string, signal?: AbortSignal): Promise<Entry[]> {
  const query = new URLSearchParams({targetKind: "deal", targetId: id});
  const response = await fetch("/api/actions/notes?" + query, {signal, cache: "no-store"});
  if (!response.ok) throw new Error("Unable to load operating reviews.");
  const {notes} = await response.json() as {notes: Note[]};
  return notes.flatMap(note => {
    const finding = !note.deleted && !note.parentId && note.targetId === id && readOperatingNote(note.body);
    return finding ? [{note, finding}] : [];
  }).sort((a, b) => b.note.createdAt.localeCompare(a.note.createdAt));
}

function Source({value}: {value: string}) {
  return /^https?:\/\/[^\s]+$/i.test(value)
    ? <a className="text-link" href={value} target="_blank" rel="noopener noreferrer">Open source ↗</a>
    : <>{value}</>;
}

function CommitmentCheck({finding}: {finding: OperatingFinding}) {
  const [load, setLoad] = useState("");
  const [date, setDate] = useState("");
  const covered = powerCommitmentCovers(finding, Number(load), date);
  return <details className="disclosure">
    <summary className="disclosure">Check a load and opening date against this commitment</summary>
    <label>Proposed charging load (kW)<input className="field" type="number" min="1" value={load} onChange={event => setLoad(event.target.value)}/></label>
    <label>Proposed opening date<input className="field" type="date" value={date} onChange={event => setDate(event.target.value)}/></label>
    {covered !== null && <p role="status">{covered ? "Within the recorded load and date for this scope." : "Outside the recorded load or date for this scope."}</p>}
  </details>;
}

function OperatingReviewBody({deal, site}: Props) {
  const id = deal.deal_id;
  const {enabled, actionRole} = useActionStatus();
  const [criterion, setCriterion] = useState<OperatingCriterion>("route");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [localRule, setLocalRule] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const locked = useRef(false);
  const receipt = useRef({body: "", key: ""});
  const alive = useRef(true);
  const requestVersion = useRef(0);
  const [outcome, setOutcome] = useState<OperatingFinding["status"]>("missing");
  const layouts = deal.chargingSpace?.layouts ?? [];
  const scopes: {value: OperatingFinding["scope"]; label: string}[] = [{value: {kind: "site"}, label: "Whole opportunity"}];
  for (const row of layouts) {
    if (row.mixId && !scopes.some(s => s.value.kind === "layout" && s.value.id === row.mixId)) {
      scopes.push({value: {kind: "layout", id: row.mixId}, label: layoutName(row)});
    }
  }
  const routes = new Set(layouts.flatMap(row => layoutApproaches(row, deal.operatingApproaches)));
  for (const route of routes) scopes.push({value: {kind: "approach", id: route}, label: "Approach · " + route});
  const scopeKey = (s: OperatingFinding["scope"]) => s.kind === "site" ? "site" : s.kind + "/" + s.id;
  const facts = operatingFacts(deal, site)[criterion];
  const reviewed = entries.filter(e => e.finding.criterion === criterion);
  const [label, check] = operatingCriteria[criterion];

  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const version = ++requestVersion.current;
    setLoadError(""); setLoaded(false);
    readEntries(id, controller.signal).then(rows => {
      if (!controller.signal.aborted && version === requestVersion.current) { setEntries(rows); setLoaded(true); }
    }).catch(() => { if (!controller.signal.aborted && version === requestVersion.current) setLoadError("Operating reviews unavailable."); });
    return () => controller.abort();
  }, [id, enabled, attempt]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked.current) return;
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const scope = scopes.find(s => scopeKey(s.value) === field("scope"));
    if (!scope) { setMessage("Reopen the review to select a current layout or approach."); return; }
    locked.current = true; setSaving(true); setMessage("");
    try {
      const body = operatingNoteBody({
        criterion, status: outcome, scope: scope.value, source: field("source"), asOf: field("asOf"), detail: field("detail"),
        ...(localRule && {localRule: {appliesTo: field("appliesTo"), authority: field("authority"),
          ...(field("expiresOn") && {expiresOn: field("expiresOn")})}}),
        ...(criterion === "power" && outcome === "supported" && {capacityKw: Number(field("capacity")), availableOn: field("available")}),
      });
      if (receipt.current.body !== body) receipt.current = {body, key: crypto.randomUUID()};
      const response = await fetch("/api/actions/notes", {method: "POST", headers: {
        "Content-Type": "application/json", "Idempotency-Key": receipt.current.key,
      }, body: JSON.stringify({targetKind: "deal", targetId: id, body})});
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to save the review.");
      const rows = await readEntries(id);
      if (!rows.some(row => row.note.id === result.note?.id && row.note.body === body)) throw new Error("Save unconfirmed. Retry this submission.");
      if (!alive.current) return;
      ++requestVersion.current;
      setEntries(rows); setLoaded(true); setLoadError(""); setEditing(false); setMessage("Review saved."); receipt.current = {body: "", key: ""};
      window.dispatchEvent(new Event("queue-refresh"));
    } catch (e) { if (alive.current) setMessage(e instanceof Error ? e.message : "Unable to save the review."); }
    finally { locked.current = false; if (alive.current) setSaving(false); }
  }
  return <div>
    <p className="note">Shadow assessment. Findings are saved alongside the current acquisition decision.</p>
    <label>Operating check <select className="secondary" value={criterion} disabled={saving} onChange={event => {
      setCriterion(event.target.value as OperatingCriterion); setEditing(false); setMessage(""); setOutcome("missing"); setLocalRule(false);
    }}>{Object.entries(operatingCriteria).map(([key, [title]]) => <option key={key} value={key}>{title}</option>)}</select></label>
    <h4>Recorded evidence</h4>
    {facts.length ? <ul>{facts.map((f, i) => <li key={i}>{f.value}{f.source && <> · <Source value={f.source}/></>}{f.date && <> · {f.date}</>}
      {f.checks?.length ? <details className="disclosure"><summary className="disclosure">Outstanding layout checks ({f.checks.length})</summary>
        <ul>{f.checks.map(check=><li key={check}>{check}</li>)}</ul></details> : null}</li>)}</ul>
      : <p>No {label.toLowerCase()} evidence in the current site fields.</p>}
    <p><b>Check</b> · {check}</p>
    {loadError && <p role="alert">{loadError} <button type="button" className="text-link" onClick={() => setAttempt(n => n + 1)}>Retry</button></p>}
    {!enabled && <p>Review history is unavailable.</p>}
    {enabled && !loaded && !loadError && <p>Loading recorded reviews…</p>}
    {loaded && !reviewed.length && <p>No shadow finding recorded for this check.</p>}
    {reviewed.map(({note, finding}) => {
      const applicable = finding.scope.kind === "site" ? [] : layouts.filter(l => scopeApplies(finding.scope, l, deal.operatingApproaches));
      return <section key={note.id}><h4>{operatingStatuses[finding.status]} · {finding.scope.kind === "site" ? "Whole opportunity" : finding.scope.kind === "approach" ? "Approach " + finding.scope.id : "Layout"}</h4>
        <p>{finding.detail}</p>
        {finding.scope.kind !== "site" && <p>{applicable.length ? "Referenced by " + applicable.map(layoutName).join(" / ") : "No matching scope in the current layouts."}</p>}
        {finding.capacityKw !== undefined && <><p>{finding.capacityKw.toLocaleString()} kW · Available {finding.availableOn}</p>
          {finding.criterion === "power" && finding.status === "supported" &&
            (finding.scope.kind === "site" || applicable.length > 0) && <CommitmentCheck finding={finding}/>}</>}
        {finding.localRule && <p>Local applicability · {finding.localRule.appliesTo}<br/>Authority · {finding.localRule.authority}
          {finding.localRule.expiresOn && <> · Valid through {finding.localRule.expiresOn}</>}</p>}
        <small><Source value={finding.source}/> · Evidence dated {finding.asOf} · Recorded by {note.authorId}</small>
      </section>;
    })}
    {message && <p role="status">{message}</p>}
    {enabled && canWrite(actionRole) && loaded && (editing ? <form className="finding-form" onSubmit={save}>
      <label>Scope<select name="scope" className="secondary" disabled={saving}>{scopes.map(s => <option key={scopeKey(s.value)} value={scopeKey(s.value)}>{s.label}</option>)}</select></label>
      <label>Finding<select className="secondary" value={outcome} disabled={saving} onChange={e => setOutcome(e.target.value as OperatingFinding["status"])}>
        {Object.entries(operatingStatuses).map(([k, title]) => <option key={k} value={k}>{title}</option>)}</select></label>
      <label>Observation, conditions or exception authority<textarea className="field" name="detail" required rows={3} maxLength={760} disabled={saving}/></label>
      {criterion === "power" && outcome === "supported" && <>
        <label>Committed charging capacity (kW)<input name="capacity" className="field" type="number" min="0" step="any" required disabled={saving}/></label>
        <label>Utility availability date<input name="available" className="field" type="date" required disabled={saving}/></label>
      </>}
      <label><input type="checkbox" className="check" checked={localRule} onChange={event => setLocalRule(event.target.checked)} disabled={saving}/> Record a local rule or exception</label>
      {localRule && <>
        <label>Applicable use, stage or territory<input name="appliesTo" className="field" maxLength={160} required disabled={saving}/></label>
        <label>Rule or exception authority<input name="authority" className="field" maxLength={140} required disabled={saving}/></label>
        <label>Validity end, if specified<input name="expiresOn" className="field" type="date" disabled={saving}/></label>
      </>}
      <label>Evidence source<input name="source" className="field" required maxLength={450} placeholder="Document, link or field visit" disabled={saving}/></label>
      <label>Evidence date<input name="asOf" className="field" type="date" required disabled={saving}/></label>
      <div className="finding-buttons"><button type="submit" className="paper-btn" disabled={saving}>{saving ? "Saving…" : "Save shadow review"}</button>
        <button type="button" className="text-link" disabled={saving} onClick={() => setEditing(false)}>Cancel</button></div>
    </form> : <button type="button" className="paper-btn" onClick={() => {setEditing(true); setLocalRule(false); setMessage("");}}>Record a shadow finding</button>)}
  </div>;
}

export default function DistributedOperatingReview(props: Props) {
  const [opened, setOpened] = useState(false);
  return <details className="disclosure site-coverage" onToggle={e => {if (e.currentTarget.open) setOpened(true);}}>
    <summary className="disclosure">Operating checks · shadow review</summary>
    {opened && <OperatingReviewBody key={props.deal.deal_id} {...props}/>}
  </details>;
}
