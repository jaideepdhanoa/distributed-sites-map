"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { readEnrollmentManifest, requestEnrollment, type EnrollmentManifest, type EnrollmentReceipt } from "./manifest";

const states = { ready: "Ready for preview", previewed: "Preview recorded", completed: "Enrollment confirmed" };

const documentStates: Record<string, string> = {
  queued: "Queued", processing: "Processing", extracted: "Extracted", needs_review: "Needs review",
  unavailable: "Unavailable", unsupported: "Unsupported", revoked: "Revoked"
};

export default function DocumentEnrollment() {
  const [receipt, setReceipt] = useState<EnrollmentReceipt | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<EnrollmentManifest | null>(null);
  const [pending, setPending] = useState(true);
  const [error, setError] = useState("");
  const lock = useRef(false);

  useEffect(() => {
    let active = true;
    requestEnrollment().then(status => { if (active) setReceipt(status); })
      .catch(e => { if (active) setError(e.message); })
      .finally(() => { if (active) setPending(false); });
    return () => { active = false; };
  }, []);

  async function submit(action: "refresh" | "preview" | "apply") {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      if (action === "refresh") {
        setPreview(null);
        setReceipt(await requestEnrollment());
      } else if (action === "preview" && receipt && file) {
        setPreview(null);
        const manifest = await readEnrollmentManifest(file);
        const result = await requestEnrollment("preview", manifest, receipt.release);
        if (result.release !== receipt.release || result.status === "ready") throw new Error("Refresh the enrollment status and preview again.");
        setReceipt(result);
        if (result.status === "previewed") setPreview(manifest);
      } else if (action === "apply" && receipt?.status === "previewed" && preview) {
        setPreview(null);
        await requestEnrollment("apply", preview, receipt.release);
        const confirmed = await requestEnrollment();
        if (confirmed.status !== "completed" || confirmed.digest !== receipt.digest || confirmed.release !== receipt.release) {
          throw new Error("Readback did not confirm the previewed enrollment.");
        }
        setReceipt(confirmed);
        setFile(null);
      }
    } catch (e) {
      if (action === "apply") {
        setReceipt(null);
        setError("Apply could not be confirmed. Refresh the status to check for a recorded receipt.");
      } else {
        setError(e instanceof Error ? e.message : "Enrollment status is unavailable.");
        if (action === "refresh") setReceipt(null);
      }
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <section className="acq-form" aria-label="Source document enrollment" aria-busy={pending}>
    {receipt && <>
      <h2>{states[receipt.status]}</h2>
      <p>This enrollment authorizes source checks for private depot research. Image reuse and sharing have separate approvals.</p>
      <dl className="acq-facts">
        <div><dt>Worksheet scopes</dt><dd>{receipt.counts.worksheets}</dd></div>
        <div><dt>Source links</dt><dd>{receipt.counts.ordinaryLinks}</dd></div>
        <div><dt>Native links</dt><dd>{receipt.counts.nativeLinks}</dd></div>
        <div><dt>Current deployment</dt><dd>{receipt.release}</dd></div>
        <div><dt>Manifest fingerprint</dt><dd>{receipt.digest}</dd></div>
        {receipt.receipt && <div><dt>Recorded by</dt><dd>{receipt.receipt.actor} · <time dateTime={receipt.receipt.when}>{receipt.receipt.when}</time></dd></div>}
        {receipt.receipt?.appliedRelease && <div><dt>Applied deployment</dt><dd>{receipt.receipt.appliedRelease}</dd></div>}
      </dl>
      {receipt.batch && <div>
        <h3>Enrolled links</h3>
        <p>{receipt.batch.current} current · {receipt.batch.held} held · {receipt.batch.superseded} superseded</p>
        <dl className="acq-facts">{Object.entries(receipt.batch.statuses ?? {}).filter(([status]) => Object.hasOwn(documentStates, status))
          .map(([status,count]) => <div key={status}><dt>{documentStates[status]}</dt><dd>{count}</dd></div>)}</dl>
        {receipt.batch.reasons && <div className="acq-table-wrap"><table className="acq-table">
          <caption>Recorded reasons for the enrolled links</caption>
          <thead><tr><th>Result</th><th>Recorded reason</th><th>Links</th></tr></thead>
          <tbody>{receipt.batch.reasons.map((item,i)=><tr key={i}><td>{documentStates[item.status] ?? item.status}</td>
            <td>{item.reason ?? "No additional reason recorded"}</td><td>{item.count}</td></tr>)}</tbody>
        </table></div>}
        <Link className="text-link" href="/acquisition?view=source-review&cohort=enrolled&sourceState=all">Review enrolled sources by offer</Link>
      </div>}
      {receipt.workspace?.status === "ready" && <div>
        <h3>Depot document coverage</h3>
        <p>Of {receipt.workspace.counts.eligibleReferrals} eligible referrals, {receipt.workspace.counts.referralsWithReferences} have document references and {receipt.workspace.counts.referralsWithMatchedPages} have matched pages.</p>
      </div>}
      {receipt.status !== "completed" && <>
        <label>Approved manifest file
          <input type="file" className="field" accept=".json,application/json" disabled={pending} onChange={e => {
            setFile(e.currentTarget.files?.item(0) ?? null); setPreview(null); setError("");
          }} />
        </label>
        {preview
          ? <div><button className="primary" type="button" disabled={pending} onClick={() => submit("apply")}>Apply approved manifest</button></div>
          : <div><button className="primary" type="button" disabled={pending || !file} onClick={() => submit("preview")}>Preview manifest</button></div>}
      </>}
    </>}
    {error && <p className="acq-alert" role="alert">{error}</p>}
    {pending && <p role="status">Checking enrollment…</p>}
    <div><button className="text-link" type="button" disabled={pending} onClick={() => submit("refresh")}>Refresh enrollment status</button></div>
  </section>;
}
