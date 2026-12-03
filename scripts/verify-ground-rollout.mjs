import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

export async function verifyGroundRollout(read) {
  const get = async path => {
    const response = await read(path);
    if (!response.ok) throw Error("The signed-in assessment request failed.");
    return response.json();
  };
  const portfolio = await get("/api/data/space-options?view=portfolio");
  if (!Array.isArray(portfolio.rows) || !portfolio.rows.length || !portfolio.observationsAvailable) {
    throw Error("Portfolio or operating observations unavailable.");
  }
  const seen = new Set();
  const counts = {pipeline:0,universe:0,supported:0,conditional:0,held:0,awaitingEvidence:0};
  const screens = {drawnAreas:0,areasWithEvidence:0,parcelAerialOnly:0,planOnly:0,awaitingPlanOrSource:0};
  for (const row of portfolio.rows) {
    if (!row.id || seen.has(row.id) || !["pipeline","universe"].includes(row.kind)) throw Error("Invalid portfolio identity.");
    seen.add(row.id);
    counts[row.kind]++;
    const screen = row.screenCoverage;
    if (!screen || !Array.isArray(screen.questions) || !Number.isSafeInteger(screen.areas) ||
        !Number.isSafeInteger(screen.areasWithEvidence) || screen.areas < screen.areasWithEvidence || screen.areasWithEvidence < 0)
      throw Error("Incomplete area evidence inventory.");
    screens.drawnAreas += screen.areas;
    screens.areasWithEvidence += screen.areasWithEvidence;
    if (screen.basis === "parcel-aerial") screens.parcelAerialOnly++;
    if (screen.basis === "site-plan") screens.planOnly++;
    if (screen.basis === "pending") screens.awaitingPlanOrSource++;
    if (!row.groundFit) { counts.awaitingEvidence++; continue; }
    const {low, high, status} = row.groundFit;
    if (![low,high].every(Number.isSafeInteger) || low < 0 || low > high) throw Error("Invalid supported or conditional stall range.");
    if (status === "verified") counts.supported++;
    else if (status === "conditional") counts.conditional++;
    else if (status === "hold") counts.held++;
    else throw Error("Missing assessment status.");
  }
  // Read one normal site journey in each population without logging private identifiers or notes.
  for (const kind of ["pipeline","universe"]) {
    const row = portfolio.rows.find(r => r.kind === kind);
    if (!row) continue;
    const query = new URLSearchParams({site:row.id});
    const assessment = await get("/api/data/space-options?" + query);
    if (!Array.isArray(assessment.linkedSiteIds) || !assessment.observationsAvailable)
      throw Error("Effective assessment does not expose the evidence state.");
    query.set("view","frontage");
    const frontage = await get("/api/data/space-options?" + query);
    if (!["filed","available","lookup","unknown","unavailable"].includes(frontage.status) || "stalls" in frontage)
      throw Error("The orientation record is invalid.");
  }
  if (!isDeepStrictEqual(portfolio.groundInventory, {records:counts, screening:screens})) {
    throw Error("The signed-in coverage summary did not match the portfolio.");
  }
  return {records:counts,screening:screens,eligibleForDraft:portfolio.coverage?.eligibleSource ?? null,
    recordsWithPermittedGroundPhotos:portfolio.coverage?.withEligibleGroundImages ?? null};
}

export async function verifySavedPhotoReview(read) {
  const deadline = Date.now() + 20 * 60_000;
  do {
    const summary = await read("/api/data/space-options?view=photo-screening");
    if (!summary.ok) throw Error("Signed-in automatic coverage request failed.");
    const {automaticScreening} = await summary.json();
    const id = automaticScreening?.sampleReviewedId;
    if (id) {
      const response = await read("/api/data/space-options?" + new URLSearchParams({site:id}));
      if (!response.ok) throw Error("Signed-in photo review request failed.");
      const {automatedGroundReview:review} = await response.json();
      if (review?.status === "reviewed" && review.model?.startsWith("gpt-") && review.reviewedAt &&
          review.findings?.length && review.findings.every(f => f.sourceUrl && f.date && f.observation && f.attribution)) return;
    }
    await new Promise(resolve => setTimeout(resolve, 30_000));
  } while (Date.now() < deadline);
  throw Error("No saved and attributed OpenAI photo review was available within the release check window.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const read = await signedInReleaseReader("https://distributedsites.com", {
    username:process.env.E2E_USERNAME,password:process.env.E2E_PASSWORD
  });
  if (process.argv.includes("--saved-photo-review")) {
    await verifySavedPhotoReview(read);
  } else {
    await verifyGroundRollout(read);
  }
}
