import type { AcquisitionSite } from "@/lib/acquisition/serverTypes";
import type { PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { referralUseAssessment, type ScreeningFact } from "@/lib/acquisition/screening";
import type { AssessmentUse } from "@/lib/acquisition/useAssessment";
import { verificationStates, type VerificationRow } from "@/lib/acquisition/verification";
import { DepotFinding } from "./DepotFinding";
import { displayDate, externalSource, systemNames } from "./presentation";

function SourceReading({fact}:{fact:ScreeningFact}) {
  const href = externalSource(fact.sourceUrl);
  return <div className="assessment-reading">
    <small className="research-basis">Reported · {fact.field}</small>
    <p>{fact.value}</p>
    <small className="research-citation">{href ? <a className="text-link" href={href} target="_blank" rel="noreferrer">{systemNames[fact.sourceSystem]} ↗</a> : systemNames[fact.sourceSystem]}
      {" · "+displayDate(fact.sourceUpdatedAt || fact.observedAt)}</small>
  </div>;
}

export default function UseAssessmentReadings({site,family,findings,charging,onReview}:{
  site:AcquisitionSite;family:AssessmentUse;findings:VerificationRow[];
  charging:PropertyResearchView["linkedCharging"];onReview?:(criterion:string)=>void;
}) {
  return <ul className="assessment-readings">{referralUseAssessment(site,family).map(check=>{
    const entries=findings.filter(row=>row.criterion===check.id);
    const reviewed=entries.filter(row=>row.currentSource && !row.withheld);
    const unavailable=entries.some(row=>row.withheld);
    const hasEarlier=entries.some(row=>!row.currentSource);
    const price=check.id==="charge-cost" ? charging?.costPerCharge : null;
    const stalls=check.id==="stall-fit" ? charging?.stalls : null;
    const modeled = price!=null ? price.toLocaleString("en-US",{style:"currency",currency:"USD"})+"/charge" :
      stalls!=null ? stalls.toLocaleString()+" "+(stalls===1?"stall":"stalls") : null;
    const [first,...others]=check.evidence;
    return <li key={check.id}>
      <h4>{check.label}</h4>
      {modeled && charging && <div className="assessment-reading">
        <p className="assessment-value">{modeled}</p>
        <small className="research-citation">{charging.basis}</small>
        <a className="text-link" href={charging.href}>Open linked charging analysis</a>
      </div>}
      {reviewed.map(row=><div className="assessment-reading" key={row.id}>
        <small className={"research-basis "+row.finding.state}>{verificationStates[row.finding.state]}</small>
        <p>{row.finding.note}</p><small className="research-citation">
          {row.finding.sourceUrl ? <a className="text-link" href={row.finding.sourceUrl} target="_blank" rel="noreferrer">{row.finding.source} ↗</a> : row.finding.source}
          {" · "+displayDate(row.finding.asOf)}
        </small>
        <DepotFinding siteId={site.id} finding={row.finding}/>
      </div>)}
      {unavailable && <small className="research-citation">A previous finding is unavailable under current source access.</small>}
      {hasEarlier && <small className="research-citation">Earlier reviewer evidence is available in the finding history.</small>}
      {first && <SourceReading fact={first}/>}
      {others.length>0 && <details className="disclosure"><summary className="disclosure">{others.length} more {others.length===1?"source entry":"source entries"}</summary>
        {others.map(fact=><SourceReading key={fact.sourceSystem+fact.sourceKey+fact.revision+fact.field} fact={fact}/>)}</details>}
      {!first && !modeled && !reviewed.length && <><small className="research-basis">Open question</small><p>{check.nextSource}</p></>}
      {check.state==="conflicting" && <p className="research-basis disputed">Sources disagree</p>}
      {onReview && <button className="text-link" type="button" onClick={()=>onReview(check.id)}>Review {check.label.toLowerCase()}</button>}
    </li>;
  })}</ul>;
}
