import Link from "next/link";
import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import { screeningUses } from "@/lib/acquisition/screening";
import { assessmentUse, assessmentUses, useChecks, type AssessmentUse } from "@/lib/acquisition/useAssessment";

const planCheck = {charging:"stall-fit", service:"service-bays", parking:"parking-fit"} as const;

export default function DepotDocumentGap({siteId, uses, documents}:{
  siteId:string; uses:string[]; documents:DepotDocumentView[];
}) {
  const own = documents.filter(doc => doc.siteId === siteId);
  if (own.some(doc => doc.status === "extracted" && doc.pages.some(page => page.match === "matched"))) return null;
  const pending = own.some(doc => doc.status === "queued" || doc.status === "processing");
  const families = new Set<AssessmentUse>(screeningUses(uses).map(assessmentUse));
  if (uses.some(label => /\bparking\b/i.test(label))) families.add("parking");
  return <section className="depot-doc-status" aria-label="Evidence for this offer">
    <p>{pending ? "Document review is pending for this offer." : "No matched flyer page is available for this offer under your current access."}</p>
    {!pending && <>
      <p>Request a dated plan that identifies the offered suite, lot or building and its entrances.</p>
      {families.size > 0 && <ul>{Array.from(families, family => {
        const check = useChecks[family].find(item => item.id === planCheck[family]);
        return check && <li key={family}><strong>{assessmentUses[family]}</strong> · {check.nextSource}</li>;
      })}</ul>}
    </>}
    <div className="depot-doc-links">
      <Link className="text-link" href={"/properties/"+encodeURIComponent(siteId)+"?section=history"}>Open referral sources</Link>
      <a className="text-link" href="#property-location-imagery">Inspect location and imagery</a>
      <a className="text-link" href="#property-use-assessments">Review evidence by use</a>
    </div>
  </section>;
}
