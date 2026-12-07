import type { DepotDocumentView, DepotRegion } from "./depotDocuments";
import type { AssessmentUse } from "./useAssessment";

export const depotRegionCriterion: Record<DepotRegion["kind"], string> = {
  identity:"location", plan:"vehicle-path", parking:"parking-fit", service:"service-bays",
  power:"power", access:"access", charging:"stall-fit",
};

export function depotCriterionForUse(criterion: string | undefined, family: AssessmentUse) {
  return criterion === "power" ? {charging:"power",service:"shop-power",parking:"lot-power"}[family] : criterion;
}

export type AssessmentPassage = {
  documentId: string; resultId: string; page: number; region: number;
  title: string; sourceDate: string | null; text: string; annotation: boolean;
};

/** The caller supplies the current document register for this reader. An offer uses only its own matched pages. */
export function depotAssessmentPassages(documents: DepotDocumentView[], siteId: string, family: AssessmentUse) {
  const checks = new Map<string,AssessmentPassage[]>();
  for (const doc of documents) {
    if (doc.siteId !== siteId || doc.status !== "extracted" || !doc.resultId) continue;
    for (const page of doc.pages) {
      if (page.match !== "matched") continue;
      for (const [index,region] of page.regions.entries()) {
        const criterion = depotCriterionForUse(depotRegionCriterion[region.kind],family);
        if (!criterion || !region.text.trim()) continue;
        const passages = checks.get(criterion) ?? [];
        passages.push({documentId:doc.id,resultId:doc.resultId,page:page.page,region:index,
          title:doc.title,sourceDate:doc.sourceDate,text:region.text,annotation:region.basis === "reviewed"});
        checks.set(criterion,passages);
      }
    }
  }
  return checks;
}
