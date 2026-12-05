import { redactGmailPayload } from "../displayText";
import { readGeneratedOptional } from "../snapshot/read";
import { parseOpportunities } from "./opportunity";

let previous: unknown;
let current: ReturnType<typeof parseOpportunities> | undefined;
export function opportunityRegister() {
  const raw = readGeneratedOptional("opportunity-reviews.json");
  if (previous !== raw) {
    current = raw ? parseOpportunities(raw) : undefined;
    // Project editable field notes for every reader, including off-map pricing
    // records. The private snapshot still contains the exact native source.
    if (current?.fieldVisitSource) {
      for (const row of Object.values(current.sites)) {
        if (row.fieldVisit) row.fieldVisit = redactGmailPayload(row.fieldVisit);
      }
      if (current.unmatchedFieldVisits) current.unmatchedFieldVisits = redactGmailPayload(current.unmatchedFieldVisits);
    }
    previous = raw;
  }
  return current;
}
