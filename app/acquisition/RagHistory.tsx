"use client";
import { useEffect, useState } from "react";
import type { RagHistoryPage } from "@/lib/acquisition/ragHistory";

export default function RagHistory() {
  const [cursors, setCursors] = useState<(number | null)[]>([null]);
  const [page, setPage] = useState<RagHistoryPage | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const cursor = cursors[cursors.length - 1];

  useEffect(() => {
    const controller = new AbortController();
    const query = cursor === null ? "" : "?cursor=" + cursor;
    fetch("/api/acquisition/rag-history" + query, {cache:"no-store", signal:controller.signal})
      .then(async response => {
        if (!response.ok) throw Error(response.status === 403 || response.status === 401
          ? "Full acquisition reviewer access is required." : "The historical RAG register could not be loaded.");
        const result: RagHistoryPage = await response.json();
        if (!controller.signal.aborted) setPage(result);
      }).catch((err: Error) => { if (!controller.signal.aborted) setError(err.message); });
    return () => controller.abort();
  }, [cursor, attempt]);

  function navigate(next: (number | null)[]) {
    setPage(null);
    setError("");
    setCursors(next);
  }
  return <section>
    <h2>Historical RAG changes</h2>
    <p>Changes as recorded in the source log, in descending row order. Site names are the original labels. Current site decisions appear in Intake.</p>
    {error ? <p className="acq-alert" role="alert">{error} <button className="text-link" type="button" onClick={() => {
      setError(""); setAttempt(n => n + 1);
    }}>Retry</button></p> : !page ? <p role="status">Loading historical changes…</p>
    : page.changes.length ? <div className="acq-table-wrap"><table className="acq-table acq-history-table">
      <thead><tr><th scope="col">Changed at (PT)</th><th scope="col">Site in source</th><th scope="col">Field</th>
        <th scope="col">From</th><th scope="col">To</th><th scope="col">Source</th></tr></thead>
      <tbody>{page.changes.map(({sourceRow,sourceUrl,fields}) => <tr key={sourceRow}>
        <td>{fields["Changed At (PT)"]}</td><th scope="row">{fields.Site}</th><td>{fields.Column}</td>
        <td>{fields["Old Value"] ?? <em>Blank in source</em>}</td><td>{fields["New Value"]}</td>
        <td><a className="text-link" href={sourceUrl} target="_blank" rel="noreferrer">Row {sourceRow} ↗</a></td>
      </tr>)}</tbody>
    </table></div> : <p>No historical changes are available.</p>}
    {(cursors.length > 1 || page?.nextCursor != null) && <nav className="acq-pagination" aria-label="Historical change pages">
      {cursors.length > 1 && <button className="paper-btn" type="button" onClick={() => navigate(cursors.slice(0,-1))}>Previous</button>}
      <span>Page {cursors.length}</span>
      {page?.nextCursor != null && <button className="paper-btn" type="button" onClick={() => navigate([...cursors,page.nextCursor])}>Next</button>}
    </nav>}
  </section>;
}
