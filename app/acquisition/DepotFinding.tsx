import type { DepotRegion } from "@/lib/acquisition/depotDocuments";
import type { VerificationFinding } from "@/lib/acquisition/verification";

export type PageSelection = {
  documentId: string; resultId: string; page: number; region: number | null; box?: DepotRegion["box"];
};
export type DepotReviewDraft = PageSelection & { title: string; date: string | null; criterion: string };

export function depotPageHref(siteId: string, ref: PageSelection) {
  const search = new URLSearchParams({section:"evidence",doc:ref.documentId,result:ref.resultId,docPage:String(ref.page)});
  if (ref.region !== null) search.set("passage",String(ref.region));
  else if (ref.box) search.set("area",ref.box.join(","));
  return "/properties/" + encodeURIComponent(siteId) + "?" + search + "#depot-documents";
}

export function DepotFinding({siteId,finding}:{siteId:string;finding:VerificationFinding}) {
  const cite = finding.depotCitation;
  if (!cite) return null;
  const labels = {measured:"Measured",conditional:"Conditional",unresolved:"Needs validation"} as const;
  return <div className="depot-finding">
    <strong>{labels[cite.outcome]}{cite.measurement && " · " + cite.measurement.value + " " + cite.measurement.unit}</strong>
    {cite.condition && <p>Condition · {cite.condition}</p>}
    {finding.nextSource && <p>Next validation · {finding.nextSource}</p>}
    <a className="text-link" href={depotPageHref(siteId,cite)}>
      Page {cite.page} · {cite.region === null ? "Marked area" : "Passage " + (cite.region + 1)}
    </a>
  </div>;
}
