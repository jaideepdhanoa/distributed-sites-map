"use client";

import { useEffect, useState } from "react";
import type { Suggestion } from "@/lib/actions/suggestions";
import type { OpenNeed } from "@/lib/actions/blockers";
import { stripGmailIds } from "@/lib/displayText";

type Props = { kind: "site" | "deal"; recordId: string; canWrite: boolean };
type Loaded = { recordId: string } & ({ items: Suggestion[]; documents: OpenNeed[] } | { error: true });

function openWork(item: Suggestion) {
  return item.field === "proposed_next_step" && !item.doneAt &&
    ["open", "ready", "agreed_waiting", "accepted"].includes(item.status) &&
    (!item.detail || item.detail === "work_item" || item.blockers?.some(blocker => !blocker.closed));
}

const stateLabels: Partial<Record<Suggestion["status"], string>> = {
  open: "Awaiting approval", ready: "Ready for review", agreed_waiting: "Waiting", accepted: "Approved",
};

export function VisitBrokerWork({ kind, recordId, canWrite }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [result, setLoaded] = useState<Loaded | null>(null);
  const loaded = result?.recordId === recordId ? result : null;

  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ targetKind: kind, targetId: recordId });
    async function read() {
      setLoaded(null);
      try {
        const response = await fetch("/api/actions/suggestions?" + query, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const body = await response.json() as { suggestions?: Suggestion[]; needs?: OpenNeed[] };
        if (!Array.isArray(body.suggestions)) throw new Error();
        const items = body.suggestions.filter(openWork);
        const linked = new Set(items.flatMap(item => item.blockers?.filter(blocker => !blocker.closed && blocker.kind === "document_request").map(blocker => blocker.refId) || []));
        const documents = (body.needs || []).filter(need => need.kind === "document_request" && !linked.has(need.refId));
        if (!controller.signal.aborted) setLoaded({ recordId, items, documents });
      } catch {
        if (!controller.signal.aborted) setLoaded({ recordId, error: true });
      }
    }
    const refresh = () => setAttempt(current => current + 1);
    void read();
    window.addEventListener("queue-refresh", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("queue-refresh", refresh);
    };
  }, [expanded, kind, recordId, attempt]);

  function propose() {
    window.dispatchEvent(new CustomEvent("sites-prefill-work-item", { detail: {
      targetId: recordId,
      title: "Check broker permission for a site visit",
      reason: "Review the latest correspondence and confirm what the broker needs before arranging a visit.",
    } }));
  }

  return <section aria-label="Broker follow-up work">
    <button type="button" className="text-link" aria-expanded={expanded}
      onClick={() => { setLoaded(null); setExpanded(current => !current); }}>Review broker follow-up work</button>
    {expanded && <>
      {!loaded && <p role="status">Loading this site's work items…</p>}
      {loaded && "error" in loaded && <p role="alert">Could not load this site's work items.{" "}
        <button type="button" className="text-link" onClick={() => setAttempt(current => current + 1)}>Retry</button>
      </p>}
      {loaded && "items" in loaded && <>
        {loaded.items.length ? <>
          <p>Open an existing site work item if it covers the request.</p>
          <ul>{loaded.items.map(item => {
            const query = new URLSearchParams({ site: recordId, panel: "proposal", workItem: item.id, sheet: "full" });
            return <li key={item.id}>
              <a className="text-link" href={"/?" + query}>{stripGmailIds(item.title || item.proposedValue)}</a>
              <p>{stateLabels[item.status]} · {item.ownerName || item.ownerId || "Unassigned"}{item.targetOn && <> · Due <time dateTime={item.targetOn}>{item.targetOn}</time></>}</p>
              {item.blockers?.filter(blocker => !blocker.closed).map(blocker => <p key={blocker.id}>
                {stripGmailIds(blocker.label)}{blocker.party && " · " + blocker.party}
                {blocker.askedOn && <> · Asked <time dateTime={blocker.askedOn}>{blocker.askedOn}</time></>}
                {blocker.followUpOn && <> · Follow up <time dateTime={blocker.followUpOn}>{blocker.followUpOn}</time></>}
              </p>)}
            </li>;
          })}</ul>
        </> : !loaded.documents.length && <p>No open work item or document request is on file.</p>}
        {loaded.documents.length > 0 && <>
          <p>Document requests awaiting approval</p>
          <ul>{loaded.documents.map(need => <li key={need.refId}>{stripGmailIds(need.label)}
            {need.party && " · Owner " + need.party}
            {need.askedOn && <> · Filed <time dateTime={need.askedOn}>{need.askedOn}</time></>}
            {need.followUpOn && <> · Follow up <time dateTime={need.followUpOn}>{need.followUpOn}</time></>}
          </li>)}</ul>
        </>}
        {canWrite && <button type="button" className="paper-btn" onClick={propose}>Plan broker follow-up</button>}
      </>}
    </>}
  </section>;
}
