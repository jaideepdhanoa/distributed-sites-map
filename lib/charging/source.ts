import { acquisitionPrice } from "../selection/acquisitionPrice";
import { createHash } from "node:crypto";
import type { DealProps } from "../types";
import { actionsEnabled,withSql } from "../actions/db";
import { activeCases } from "./store";
export function sourceRevision(d:DealProps, assumptions=d.purchase?.assumptions ?? d.charging?.screenAssumptions) {
  // Existing revisions already include the research, workbook and planning inputs. Add
  // only price provenance or availability that those inputs did not capture.
  const prices = acquisitionPrice(d);
  const ask = prices.primary;
  const extra = [
    ...(d.asking_price_scope || d.asking_price_as_of ? ["dated-offer", d.asking_price_scope, d.asking_price_as_of] : []),
    ...(prices.conflict && prices.facts.some(f => f.origin === "planning") ? ["reviewed-purchase-scope"] : []),
    ...(ask?.origin === "record" && (ask.source || d.asking_price_source) ? [ask.source, d.asking_price_source] : []),
    ...(["Off-market prospect","Archive listing","Watch availability","Dropped"].includes(d.opportunityReview?.primary.disposition ?? "") ? [d.opportunityReview!.primary.disposition] : []),
  ];
  // A browser viewing receipt is contextual. Publishing a new angle must preserve a saved financial case.
  const fit = d.chargingSpace && {...d.chargingSpace};
  if (fit) {
    delete fit.browserReview;
    if (fit.photoChecks?.some(check=>check.browserViewKey)) {
      const financial=fit.photoChecks.filter(check=>!check.browserViewKey ||
        !check.referenceOnly && (check.anchored ? check.effect==="constraint" : check.effect==="candidate"));
      if (financial.length) fit.photoChecks=financial;
      else delete fit.photoChecks;
    }
  }
  return createHash("sha256").update(JSON.stringify([...extra,assumptions,d.purchase,d.selectionResearch,d.screening,d.asking_price,d.bays_that_fit,d.stage,fit,d.chargingHold,d.listing_removed,d.opportunityReview?.primary.route,d.opportunityReview?.coverage?.cases,...(d.opportunityReview?.planningInputs ? [d.opportunityReview.planningInputs] : [])])).digest("hex").slice(0,24);
}
export async function selectedCases() {
  if(!actionsEnabled())return new Map();
  try {const rows=await withSql(activeCases);return new Map(rows.map(r=>[r.site_id,r]));}
  catch(error){if((error as {code?:string}).code==="42P01")return new Map();throw error;}
}
