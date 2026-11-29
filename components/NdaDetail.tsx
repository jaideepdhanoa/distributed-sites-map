"use client";

import { useEffect, useRef, useState } from "react";
import CommentThread from "./comments/CommentThread";
import { ndaAnchor } from "@/lib/comments/anchor";
import { coveredSites, preferSaved, stageLabel, ndaWorkLabel, type NdaQueueItem } from "@/lib/nda";
import { noteEntries } from "@/lib/ndaNotes";

const STAGES = [
  "requested",
  "our_form_sent",
  "their_form_received",
  "redline_with_them",
  "redline_with_us",
  "with_moove_legal",
  "routing_for_signature",
  "counterparty_signed",
  "executed",
  "financials_requested",
  "financials_received",
  "deferred",
  "declined",
  "not_required",
  "expired",
] as const;

const COURTS = [
  ["us", "Our court"],
  ["them", "Their court"],
  ["seller", "Seller"],
  ["none", "None"],
] as const;

const KINDS = ["docusign", "clm", "drive", "email", "other"] as const;

type Account = { id: string; name: string };
type Mail = { id: string; at: string; direction: "in" | "out"; person: string; subject: string; summary: string; href: string; thread: string };

const GENERIC_SCOPE = /^(site-specific|broker-level|none|—|-)$/i;

function Clamp({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 140;
  const shown = !long || open ? text : `${text.slice(0, 140).replace(/\s+\S*$/, "").trim()}…`;
  return (
    <p>
      {shown}
      {long ? <button type="button" className="text-link" onClick={() => setOpen((value) => !value)}>{open ? "Less" : "More"}</button> : null}
    </p>
  );
}

function gateRows(value: string): { label: string; state: string }[] {
  const text = value.trim();
  if (!text || /^none\b/i.test(text) || /not gating/i.test(text)) return [];
  return text.split(/\s*;\s*|\n+/).map((part) => part.trim()).filter(Boolean).map((part) => {
    const split = part.split(/\s+[—–-]\s+/);
    if (split.length >= 2) return { label: split[0], state: split.slice(1).join(" — ") };
    const known: Record<string, string> = {
      "proof of funds": "Pending",
      package: "Pending",
      discussion: "Open",
      "location + details": "Pending",
    };
    return { label: part, state: known[part.toLowerCase()] || "Open" };
  });
}

function NdaMail({ ndaId, sites, onEmail, onBusy }: { ndaId: string; sites: string[]; onEmail: (email: string) => void; onBusy: (busy: boolean) => void }) {
  const [rows, setRows] = useState<Mail[]>([]);
  const [pending, setPending] = useState(true);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useEffect(() => {
    let cancel = false;
    setPending(true);
    onBusy(true);
    fetch(`/api/data/nda?activity=${encodeURIComponent(ndaId)}`).then(async (response) => {
      if (cancel) return;
      if (!response.ok) {
        setRows([]);
        return;
      }
      const body = await response.json() as { items?: Mail[]; contact_email?: string };
      setRows(Array.isArray(body.items) ? body.items : []);
      if (body.contact_email) onEmail(body.contact_email);
    }).catch(() => {
      if (!cancel) setRows([]);
    }).finally(() => {
      if (!cancel) {
        setPending(false);
        onBusy(false);
      }
    });
    return () => {
      cancel = true;
    };
  }, [ndaId]);
  if (pending) {
    return (
      <ul className="nda-mail" aria-busy="true" aria-label="Loading email">
        {[0, 1, 2].map((item) => <li key={item} className="nda-hold"><span className="skeleton nda-skel" /><span className="skeleton nda-skel wide" /></li>)}
      </ul>
    );
  }
  if (!rows.length) {
    return <p className="note" data-testid="nda-no-site">{sites.length ? "No email on this NDA yet." : "No site row. No email is linked yet."}</p>;
  }
  const shown = open ? rows : rows.slice(0, 8);
  const groups: { thread: string; subject: string; items: Mail[] }[] = [];
  for (const item of shown) {
    const group = groups.find((entry) => entry.thread === item.thread);
    if (group) group.items.push(item);
    else groups.push({ thread: item.thread, subject: item.subject, items: [item] });
  }
  return (
    <div className="nda-mail">
      {groups.map((group) => (
        <section key={group.thread} className="nda-thread">
          <p className="nda-thread-subject">{group.subject}</p>
          {group.items.map((item) => (
            <div key={item.id} className="nda-mail-item">
              <p className="nda-mail-meta">
                <span className={`nda-dir ${item.direction}`}>{item.direction === "out" ? "Out" : "In"}</span>
                <span>{item.at}</span>
                {item.person ? <span>{item.person}</span> : null}
              </p>
              {item.summary ? <p className={expanded[item.id] ? "nda-summary open" : "nda-summary"} data-testid="nda-summary">{item.summary}</p> : null}
              {item.summary.length > 90 ? <button type="button" className="text-link" onClick={() => setExpanded((value) => ({ ...value, [item.id]: !value[item.id] }))}>{expanded[item.id] ? "Show less" : "Show all"}</button> : null}
              {item.href ? <a className="text-link" href={item.href} target="_blank" rel="noopener noreferrer">Open in Gmail ↗</a> : null}
            </div>
          ))}
        </section>
      ))}
      {rows.length > 8 ? <button type="button" className="text-link" onClick={() => setOpen((value) => !value)}>{open ? "Show less" : `Show all ${rows.length}`}</button> : null}
    </div>
  );
}

function dossierFields(row: NdaQueueItem) {
  return {
    stage: row.stage || "",
    court: row.court || "",
    owner: row.owner || "",
    next_step: row.next_step || "",
    next_step_due: row.next_step_due || "",
    document_url: row.document_url || "",
    document_kind: row.document_kind || "",
    contact_name: row.contact_name || "",
    contact_email: row.contact_email || "",
    contact_phone: row.contact_phone || "",
  };
}

type EditRequest = { fields: string; key: string; body: string };

export default function NdaDetail({
  row,
  today,
  names = {},
  actor,
  onOpenSite,
  onSaved,
  onBack,
  onClose,
  onMenu,
  backLabel,
}: {
  row: NdaQueueItem;
  today: string;
  names?: Record<string, string>;
  actor?: string;
  onOpenSite: (id: string) => void;
  onSaved: () => void;
  onBack: () => void;
  onClose: () => void;
  onMenu: () => void;
  backLabel: string;
}) {
  const covered = coveredSites(row.site_ids || "");
  const sites = Array.from(new Set([...covered.ids, ...(row.covered_refs || []).filter((item) => /^(?:PIPE|LAND)-/.test(item))]));
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => dossierFields(row));
  const [source, setSource] = useState("");
  const [note, setNote] = useState("");
  const retry = useRef<EditRequest | null>(null);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [mailEmail, setMailEmail] = useState("");
  const [discussCount, setDiscussCount] = useState(0);
  const [mailBusy, setMailBusy] = useState(true);
  const overdue = Boolean(row.next_step_due && row.next_step_due < today);
  // NdaQueue remounts the dossier when its record version changes.
  const original = dossierFields(row);
  const fields: Record<string, string> = {};
  for (const key of Object.keys(original) as (keyof typeof original)[]) {
    const value = draft[key].trim();
    if (value !== original[key].trim()) fields[key] = value;
  }
  if (fields.stage) fields.status = stageLabel(fields.stage);
  if (note.trim()) fields.note = note.trim();
  if (source.trim()) fields.source_ref = source.trim();
  const changed = Object.keys(fields).length > 0;
  function update(key: keyof typeof draft, value: string) {
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  function startEdit() {
    setDraft(dossierFields(row));
    setNote("");
    setSource("");
    setError("");
    retry.current = null;
    setEditing(true);
  }

  useEffect(() => {
    if (!editing) return;
    const form = document.getElementById("nda-edit-fields");
    const first = form?.querySelector("select, input, textarea");
    if (first instanceof HTMLElement) first.focus({ preventScroll: true });
    const pin = () => { if (form) form.scrollTop = 0; };
    pin();
    const frame = requestAnimationFrame(pin);
    return () => cancelAnimationFrame(frame);
  }, [editing]);

  useEffect(() => {
    let cancel = false;
    fetch("/api/actions/accounts")
      .then(async (response) => (response.ok ? await response.json() as { accounts?: Account[] } : { accounts: [] }))
      .then((body) => {
        if (!cancel) setAccounts(body.accounts || []);
      })
      .catch(() => undefined);
    return () => {
      cancel = true;
    };
  }, []);

  async function save() {
    if (pending || !changed) return;
    if (fields.stage && !fields.note) {
      setError("A status change needs a note.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const signature = JSON.stringify(fields);
      if (retry.current?.fields !== signature) {
        retry.current = {
          fields: signature,
          key: crypto.randomUUID(),
          body: JSON.stringify({
            changes: [{
              entity_type: "nda",
              site_id: row.nda_id,
              expected_version: row.version || 0,
              source: "NDA queue",
              payload: { action: "edit", ...fields, at: new Date().toISOString().replace(/Z$/, "+00:00") },
            }],
          }),
        };
      }
      const response = await fetch("/api/changes", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": retry.current.key },
        body: retry.current.body,
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        if (response.status === 409) throw new Error("This dossier changed. Reload the page and review the latest fields before saving.");
        throw new Error(body.error || "That change was not saved.");
      }
      retry.current = null;
      setEditing(false);
      setNote("");
      onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That change was not saved.");
    } finally {
      setPending(false);
    }
  }

  const scopeText = GENERIC_SCOPE.test(row.scope || "") ? (covered.note || "No site row") : (row.scope || covered.note || "—");
  const gates = gateRows(row.nda_gates || "");
  const email = preferSaved(row.contact_email, mailEmail);
  const phone = (row.contact_phone || "").trim();
  const documentLink = (row.document_url || "").trim();
  const notes = noteEntries(row.notes || "");
  const shownNotes = notesOpen ? notes : notes.slice(0, 2);
  const historyNewest = row.history.slice().sort((left, right) => (right.at || "").localeCompare(left.at || ""));
  const ownerLabel = row.owner_name || row.owner || "Unassigned";
  const since = (row.court_since || "").slice(0, 10);
  const waitingOn = row.nda_waiting_on && row.nda_waiting_on !== "—" ? row.nda_waiting_on : "";
  const waitingLine = waitingOn ? `Waiting on ${waitingOn}${since ? ` since ${since}` : ""}` : (since ? `Since ${since}` : "No wait on file");
  const nextLine = ndaWorkLabel(row);
  return (
    <div className={`nda-detail${mailBusy ? " busy" : ""}`} data-testid="nda-detail" aria-busy={mailBusy}>
      <div className="layers-bar nda-bar">
        <div className="nda-backline">
          <button type="button" className="text-link" data-testid="nda-back" onClick={onBack}>{backLabel}</button>
          <h2>{row.counterparty_firm || row.nda_id}</h2>
          <span className="note">{row.nda_id}</span>
        </div>
        <div className="nda-bar-actions">
          <button type="button" className="text-link nda-discussion-jump" data-testid="nda-discussion-jump" onClick={() => document.getElementById("nda-discussion")?.scrollIntoView({ block: "start" })}>Discussion{discussCount ? ` ${discussCount}` : ""}</button>
          <button type="button" className="icon-btn only-mobile" aria-label="Menu" onClick={onMenu}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button>
          <button type="button" className="paper-btn" data-testid="nda-edit" onClick={startEdit}>Edit</button>
          <button type="button" className="close" aria-label="Close NDA queue" onClick={onClose}><span aria-hidden="true">×</span></button>
        </div>
      </div>
      <div className="nda-dossier">
        <div className="nda-stack">
          {row.conflict ? <p className="note" data-testid="nda-conflict">{row.conflict}</p> : null}
          <section className="nda-block" data-testid="nda-summary-card">
            <p className="note">{row.nda_id}</p>
            <h2>{row.counterparty_firm || "No counterparty"}</h2>
            <p className="nda-chips"><span className="stage-pill">{stageLabel(row.stage) || "—"}</span>{row.court_pill ? <span className={`court-pill ${row.court === "us" ? "us" : "them"}`}>{row.court_pill}</span> : null}</p>
            <p><span className="note">Owner</span> <strong>{ownerLabel}</strong></p>
            <p><span className="note">Wait</span> <strong>{waitingLine}</strong></p>
            <p className={overdue ? "nda-overdue" : ""}><span className="note">Next</span> <strong>{nextLine}{row.next_step_due ? ` · ${row.next_step_due}` : ""}</strong></p>
          </section>
          <section className="nda-block">
            <h3>Contact</h3>
            <p><span className="note">Name</span> <strong>{row.contact_name || "No contact name"}</strong></p>
            <p><span className="note">Email</span> <strong data-testid="nda-email">{email || (mailBusy ? "…" : "No email on file")}</strong></p>
            <p><span className="note">Phone</span> <strong data-testid="nda-phone">{phone || "No phone on file"}</strong></p>
            <p><span className="note">Document</span> <strong data-testid="nda-document">{documentLink ? <a className="text-link" href={documentLink} target="_blank" rel="noopener noreferrer">{row.document_kind || "Open document"}</a> : "No document yet"}</strong></p>
          </section>
          <section className="nda-block nda-discussion" id="nda-discussion" data-testid="nda-discussion">
            <h3>Discussion{discussCount ? ` ${discussCount}` : ""}</h3>
            <CommentThread siteId={row.nda_id} anchor={ndaAnchor(row.nda_id)} variant="inline" source="NDA" onCount={setDiscussCount} />
          </section>
          {gates.length ? (
            <section className="nda-block">
              <h3>Gates</h3>
              <ul className="nda-gates">
                {gates.map((gate) => {
                  const done = /done|clear|received|yes|executed/i.test(gate.state);
                  return (
                    <li key={`${gate.label}-${gate.state}`}>
                      <span className={done ? "nda-check on" : "nda-check"} aria-hidden="true" />
                      <span>{gate.label}</span>
                      <span className="note">{gate.state}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <section className="nda-block">
            <h3>Covered listings</h3>
            {sites.length ? (
              <p className="nda-chips">{sites.map((id) => (
                <button key={id} type="button" className="chip" onClick={() => onOpenSite(id)}>{names[id] || "Covered site"}</button>
              ))}</p>
            ) : <p className="note">{covered.note || scopeText}</p>}
          </section>
          <section className="nda-block">
            <h3>Status history</h3>
            <div data-testid="nda-clears">
              <ol className="nda-timeline" data-testid="nda-history">
                {historyNewest.map((item, index) => (
                  <li key={`${item.at}-${index}`} hidden={!historyOpen && index >= 3}>
                    <span className="nda-dot" aria-hidden="true" />
                    <div>
                      <p className="note">{item.at ? item.at.slice(0, 10) : "No date"}</p>
                      <p><strong>{item.status || "—"}</strong></p>
                      {item.note ? <Clamp text={item.note} /> : null}
                    </div>
                  </li>
                ))}
              </ol>
            </div>
            {historyNewest.length > 3 ? <button type="button" className="text-link" onClick={() => setHistoryOpen((value) => !value)}>{historyOpen ? "Show less" : "Show all"}</button> : null}
          </section>
          {notes.length ? (
            <section className="nda-block">
              <h3>Register notes</h3>
              <ul className="nda-notes">
                {shownNotes.map((entry, index) => <li key={`${index}-${entry.slice(0, 24)}`}><Clamp text={entry} /></li>)}
              </ul>
              {notes.length > 2 ? <button type="button" className="text-link" onClick={() => setNotesOpen((value) => !value)}>{notesOpen ? "Show less" : "Show all"}</button> : null}
            </section>
          ) : null}
        </div>
        <div className="nda-stack">
          <section className="nda-block">
            <h3>Activity</h3>
            <NdaMail ndaId={row.nda_id} sites={sites} onEmail={setMailEmail} onBusy={setMailBusy} />
          </section>
        </div>
      </div>
      {editing ? (
        <div className="nda-edit-sheet" role="dialog" aria-label={`Edit ${row.nda_id}`} data-testid="nda-edit-form">
          <div className="nda-edit-head">
            <div><h2 data-testid="nda-edit-title">Edit {row.nda_id}</h2>{actor ? <span className="note">Saving as {actor}</span> : null}</div>
            <button type="button" className="close" aria-label="Cancel edit" disabled={pending} onClick={() => setEditing(false)}><span aria-hidden="true">×</span></button>
          </div>
          <form id="nda-edit-fields" className="nda-edit" inert={pending} onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <label>Stage<select className="secondary" aria-label="Stage" value={draft.stage} onChange={(event) => update("stage", event.target.value)}>{!original.stage && <option value="" disabled>Choose stage</option>}{STAGES.map((item) => <option key={item} value={item}>{stageLabel(item)}</option>)}</select></label>
            <label>Court<select className="secondary" aria-label="Court" value={draft.court} onChange={(event) => update("court", event.target.value)}><option value="">Unspecified</option>{COURTS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
            <label>Owner<select className="secondary" aria-label="NDA owner" value={draft.owner} onChange={(event) => update("owner", event.target.value)}><option value="">Unassigned</option>{accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}</select></label>
            <label>Due<input className="field" aria-label="Next step due" type="date" value={draft.next_step_due} onChange={(event) => update("next_step_due", event.target.value)} /></label>
            <label className="wide">Next step<input className="field" aria-label="Next step" value={draft.next_step} onChange={(event) => update("next_step", event.target.value)} /></label>
            <label>Document<input className="field" aria-label="Document link" value={draft.document_url} onChange={(event) => update("document_url", event.target.value)} /></label>
            <label>Kind<select className="secondary" aria-label="Document kind" value={draft.document_kind} onChange={(event) => update("document_kind", event.target.value)}><option value="">Unspecified</option>{KINDS.map((item) => <option key={item} value={item}>{item}</option>)}</select></label>
            <label>Contact<input className="field" aria-label="Contact name" value={draft.contact_name} onChange={(event) => update("contact_name", event.target.value)} /></label>
            <label>Email<input className="field" aria-label="Contact email" placeholder={mailEmail || undefined} value={draft.contact_email} onChange={(event) => update("contact_email", event.target.value)} /></label>
            <label>Phone<input className="field" aria-label="Contact phone" value={draft.contact_phone} onChange={(event) => update("contact_phone", event.target.value)} /></label>
            <label className="wide">Source reference (optional)<input className="field" aria-label="Source reference" maxLength={200} placeholder={row.source_ref || "Document or message reference"} value={source} onChange={(event) => setSource(event.target.value)} /></label>
            <label className="wide">Note<textarea className="field" aria-label="Status note" value={note} onChange={(event) => setNote(event.target.value)} rows={3} /></label>
          </form>
          {error ? <p className="note" role="alert">{error}</p> : null}
          <div className="nda-edit-bar">
            <button type="button" className="paper-btn" disabled={pending} onClick={() => setEditing(false)}>Cancel</button>
            <button type="submit" form="nda-edit-fields" className="paper-btn" data-testid="nda-save" disabled={pending || !changed}>Save</button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
