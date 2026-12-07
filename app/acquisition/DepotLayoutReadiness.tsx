import { useState } from "react";
import { layoutCues, type LayoutSourcePage, type LayoutCue } from "@/lib/acquisition/depotLayoutReadiness";
import { depotPageHref, type PageSelection } from "./DepotFinding";

export type FiledLayoutPage={jobId:string;resultId:string;page:number};
const keys=Object.keys(layoutCues) as LayoutCue[];
export default function DepotLayoutReadiness({siteId,pages,filed=[],onSelect}:{siteId?:string;pages:LayoutSourcePage[];filed?:FiledLayoutPage[];onSelect:(ref:PageSelection)=>void}) {
  const [expanded,setExpanded]=useState(false);
  if(!pages.length) return null;
  return <section className="depot-doc-status" aria-label="Layout evidence">
    <h4>Layout evidence</h4>
    {(expanded?pages:pages.slice(0,5)).map((p,index)=>{
      const attached=filed.some(f=>f.jobId===p.jobId && f.resultId===p.resultId && f.page===p.page);
      const absent=keys.filter(k=>p.passages[k]===undefined);
      const title=attached?"Reviewed layout filed":p.drawingCandidate?"Drawing to check for scale":"Source clues for layout review";
      return <details className="disclosure" open={index===0} key={[p.jobId,p.resultId,p.page].join("/")}>
        <summary className="disclosure">{title} · {p.title} · Page {p.page}</summary>
        <p>Offered premises · {p.premises} · {p.source==="ocr"?"OCR passages":p.source==="image"?"Image-page annotations":"Extracted page passages"}</p>
        <ul>{keys.flatMap(k=>{
          const region=p.passages[k];
          if(region===undefined) return [];
          const ref={documentId:p.jobId,resultId:p.resultId,page:p.page,region};
          return [<li key={k}>{layoutCues[k]} · {siteId ?
            <a className="text-link" href={depotPageHref(siteId,ref)} onClick={e=>{
              if(!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && e.button===0){e.preventDefault();onSelect(ref);}
            }}>Passage {region+1}</a> :
            <button className="text-link" type="button" onClick={()=>onSelect(ref)}>Passage {region+1}</button>}</li>];
        })}</ul>
        {!!absent.length && <p>Still to locate on this page · {absent.map(k=>layoutCues[k].toLowerCase()).join(", ")}.</p>}
        {attached?<a className="text-link" href="#depot-desk-assessments">View reviewed layout and position counts</a>:<p>{p.drawingCandidate
          ?"Next check · Match the scale reference to the offered working area on the original. Trace vehicle routes and protected operations before modeling positions."
          :"Next check · Obtain the scaled exhibit for the offered area and match these passages to its vehicle route and retained operations."}</p>}
      </details>;
    })}
    {pages.length>5 && <button className="text-link" type="button" onClick={()=>setExpanded(!expanded)}>{expanded?"Show first five pages":"Show all "+pages.length+" candidate pages"}</button>}
  </section>;
}
