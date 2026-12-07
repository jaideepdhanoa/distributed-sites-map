import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";
import type { DeskAssessmentView } from "@/lib/acquisition/depotDeskTypes";
import { researchSourceUrl } from "@/lib/acquisition/propertyResearch";
import DepotLayoutReview from "./DepotLayoutReview";
import { displayDate } from "./presentation";

export default function DepotDeskAssessments({assessments,documents=[]}:{assessments:DeskAssessmentView[];documents?:DepotDocumentView[]}) {
  if (!assessments.length) return null;
  return <section id="depot-desk-assessments" className="shared-research" aria-label="Depot desk assessment">
    <h3>Depot desk assessment</h3>
    {assessments.map((entry,index)=>{
      const layout=entry.layout;
      const original=layout && !entry.withheld ? documents.find(doc=>doc.id===layout.jobId && doc.resultId===layout.resultId &&
        doc.status==="extracted" && doc.pages.some(p=>p.page===layout.page && p.match==="matched")) : undefined;
      const source=researchSourceUrl(original?.documentHref);
      const pageLink=source && layout && /\.pdf$/i.test(new URL(source).pathname) ? source.split("#")[0]+"#page="+layout.page : source;
      return <article className="assessment-reading" key={entry.kind+entry.asOf+index}>
      <small className="research-basis">{entry.provenance==="work-order" ? "Private work order" : entry.kind==="intake" ? "Referral intake" : "Source review"} · <time dateTime={entry.asOf}>{displayDate(entry.asOf)}</time></small>
      {entry.withheld ? <p>The supporting source is unavailable under current access.</p> : <>
        {entry.note && <p>{entry.note}</p>}
        {layout && original && <><DepotLayoutReview plan={layout}/>
          {pageLink && <p><a className="text-link" target="_blank" rel="noreferrer" href={pageLink}>Open layout source · Page {layout.page} ↗</a></p>}</>}
        {entry.citations.map((citation,i)=>{
          const href=researchSourceUrl(citation.url);
          return href && <p className="research-citation" key={href+i}><a className="text-link" href={href} target="_blank" rel="noreferrer">{citation.label} ↗</a></p>;
        })}
      </>}
      <p><strong>Next check</strong> · {entry.question}</p>
    </article>;})}
  </section>;
}
