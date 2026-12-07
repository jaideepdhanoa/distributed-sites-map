import Link from "next/link";
import { matchedDepotPages, type DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import { researchSourceUrl } from "@/lib/acquisition/propertyResearch";
import { screeningUses } from "@/lib/acquisition/screening";
import { assessmentUse, assessmentUses, useChecks, type AssessmentUse } from "@/lib/acquisition/useAssessment";

const planCheck = {charging:"stall-fit", service:"service-bays", parking:"parking-fit"} as const;

export default function DepotDocumentGap({siteId, uses, documents}:{
  siteId:string; uses:string[]; documents:DepotDocumentView[];
}) {
  const own = documents.filter(doc => doc.siteId === siteId);
  const matched=own.find(doc=>matchedDepotPages(doc).length>0);
  const original=researchSourceUrl(matched?.documentHref);
  const page=matched && matchedDepotPages(matched)[0].page;
  const pdf=original && /\.pdf$/i.test(new URL(original).pathname);
  const pending = own.some(doc => doc.status === "queued" || doc.status === "processing");
  const families = new Set<AssessmentUse>(screeningUses(uses).map(assessmentUse));
  if (uses.some(label => /\bparking\b/i.test(label))) families.add("parking");
  return <section className="depot-doc-status" aria-label="Evidence for this offer">
    <p>{matched ? "A page matches this offer. Check the original for drawings or dimensions missing from the extracted text, including labels in another language." : pending ? "Document review is pending for this offer." : "No matched flyer page is available for this offer under your current access."}</p>
    {(matched || !pending) && <>
      <p>{matched?"If the original lacks a usable drawing, request the dated, scaled exhibit for the offered premises and entrances.":"Request a dated plan that identifies the offered suite, lot or building, its scale and its entrances."}</p>
      {families.size > 0 && <ul>{Array.from(families, family => {
        const check = useChecks[family].find(item => item.id === planCheck[family]);
        return check && <li key={family}><strong>{assessmentUses[family]}</strong> · {check.nextSource}</li>;
      })}</ul>}
    </>}
    <div className="depot-doc-links">
      {original && <a className="text-link" href={pdf?original.split("#")[0]+"#page="+page:original} target="_blank" rel="noreferrer">{pdf?"Open original · Page "+page:"Open document source"}</a>}
      <Link className="text-link" href={"/properties/"+encodeURIComponent(siteId)+"?section=history"}>Open referral sources</Link>
      <a className="text-link" href="#property-location-imagery">Inspect location and imagery</a>
      <a className="text-link" href="#property-use-assessments">Review evidence by use</a>
    </div>
  </section>;
}
