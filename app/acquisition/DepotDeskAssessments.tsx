import type { DeskAssessmentView } from "@/lib/acquisition/depotDeskTypes";
import { researchSourceUrl } from "@/lib/acquisition/propertyResearch";
import { displayDate } from "./presentation";

export default function DepotDeskAssessments({assessments}:{assessments:DeskAssessmentView[]}) {
  if (!assessments.length) return null;
  return <section className="shared-research" aria-label="Depot desk assessment">
    <h3>Depot desk assessment</h3>
    {assessments.map((entry,index)=><article className="assessment-reading" key={entry.kind+entry.asOf+index}>
      <small className="research-basis">{entry.provenance==="work-order" ? "Private work order" : entry.kind==="intake" ? "Referral intake" : "Source review"} · <time dateTime={entry.asOf}>{displayDate(entry.asOf)}</time></small>
      {entry.withheld ? <p>The supporting source is unavailable under current access.</p> : <>
        {entry.note && <p>{entry.note}</p>}
        {entry.citations.map((citation,i)=>{
          const href=researchSourceUrl(citation.url);
          return href && <p className="research-citation" key={href+i}><a className="text-link" href={href} target="_blank" rel="noreferrer">{citation.label} ↗</a></p>;
        })}
      </>}
      <p><strong>Next check</strong> · {entry.question}</p>
    </article>)}
  </section>;
}
