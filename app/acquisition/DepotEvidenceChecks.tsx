"use client";

import { depotEvidenceChecks } from "@/lib/acquisition/depotEvidenceChecks";
import type { DepotDocumentView } from "@/lib/acquisition/depotDocuments";

type Props = {document:DepotDocumentView; onSelect:(page:number,region:number)=>void};

export default function DepotEvidenceChecks({document,onSelect}:Props) {
  const checks=depotEvidenceChecks(document);
  if (!checks.length) return null;
  return <section className="depot-finding" aria-label="Document consistency checks">
    <h5>Checks from this document</h5>
    {checks.map(check=><div key={check.title}>
      <p><strong>{check.title}</strong></p>
      <p>{check.detail}</p>
      <ul>{check.passages.map(p=><li key={p.page+"/"+p.region}>
        {p.label}{" "}
        <button type="button" className="text-link" onClick={()=>onSelect(p.page,p.region)}
          aria-label={"Show page "+p.page+", passage "+(p.region+1)}>Page {p.page} · passage {p.region+1}</button>
      </li>)}</ul>
    </div>)}
  </section>;
}
