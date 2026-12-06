import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { collectBrowserWork } from "./export-browser-review-queue.mjs";
import { signedInReleaseReader } from "./signed-in-release-reader.mjs";

function checkProjection(expected, actual) {
  if (!Array.isArray(actual)) throw Error("Photo decision checks missing from a consumer.");
  // Only compare evidence used in the decision. A consumer may include extra display fields.
  const values = checks => checks.map(({area, observation, effect, nextCheck, sourceUrl, date, attribution, anchored, landmark, proposed,
    route, browserViewKey, referenceOnly}) =>
    JSON.stringify([area, observation, effect, nextCheck, sourceUrl, date, attribution, Boolean(anchored), landmark ?? null, Boolean(proposed),
      route ?? null, browserViewKey ?? null, Boolean(referenceOnly)])).sort();
  if (!isDeepStrictEqual(values(expected), values(actual))) throw Error("Photo decision checks differ across views.");
}

/** Reconcile drawn alternatives separately from the site decision supported by current evidence. */
export function mapChargingRangeMatches(assessed, fit, portfolioRow) {
  if (!assessed || !fit || !portfolioRow ||
      !isDeepStrictEqual(fit.groundFit ?? null, portfolioRow.groundFit ?? null)) return false;
  const mixes = (fit.layouts ?? []).filter(layout => layout.system);
  if (mixes.length !== assessed.combinations || mixes.some(layout =>
    !Number.isSafeInteger(layout.stalls) || layout.stalls <= 0 ||
    !layout.parts?.length || layout.parts.reduce((total, part) => total + part.stalls, 0) !== layout.stalls)) return false;
  const drawnMaximum = Math.max(0, ...mixes.map(layout => layout.stalls));
  const supported = fit.groundFit?.low ?? (fit.photoChecks?.length ? fit.count ?? 0 : mixes[0]?.stalls);
  const ceiling = fit.groundFit?.high ?? drawnMaximum;
  return assessed.drawnMaximum === drawnMaximum && assessed.stalls === supported && assessed.maximum === ceiling;
}

export async function verifyPhotoDecisionProjection(get, portfolioRows) {
  const rows = portfolioRows.filter(row => row.photoChecks?.length);
  if (!rows.length) return 0;
  const [map, deals] = await Promise.all([get("/api/data/space-options?view=map"), get("/api/data/deals")]);
  const mapById = new Map(map.sites.map(site => [site.id, site]));
  const dealsById = new Map(deals.features.map(({properties}) => [properties.deal_id, properties]));
  const selected = new Set([
    rows.find(row => row.photoChecks.some(c=>c.browserViewKey && c.anchored)),
    rows.find(row => row.photoChecks.some(c=>c.browserViewKey && !c.anchored)),
    rows.find(row => row.photoChecks.some(check => check.anchored)),
    rows.find(row => !mapById.has(row.id)),
    rows.find(row => dealsById.get(row.id)?.chargingSpace),
    rows[0],
  ].filter(Boolean));
  // The two portfolio responses already contain every available mapped projection.
  // Compare all affected rows, including a stale check present on only one surface.
  for (const row of portfolioRows) {
    const mapped = mapById.get(row.id);
    const charging = dealsById.get(row.id)?.chargingSpace;
    const expected = row.photoChecks ?? [];
    if (!expected.length && !mapped?.photoChecks?.length && !charging?.photoChecks?.length) continue;
    if (mapped) {
      checkProjection(expected, mapped.photoChecks ?? []);
      if (map.reviewsAvailable && row.groundFit && mapped.assessed &&
          (mapped.assessed.stalls !== row.groundFit.low || mapped.assessed.maximum !== row.groundFit.high))
        throw Error("Ground-supported stall counts differ between map and portfolio.");
    }
    if (charging) {
      checkProjection(expected, charging.photoChecks ?? []);
      if (!isDeepStrictEqual(row.groundFit ?? null, charging.groundFit ?? null))
        throw Error("Ground-supported stall counts differ between portfolio and charging.");
    }
  }
  // Limit individual site requests to representative records; the map and cost
  // comparison above covers the entire returned portfolio with no per-site call.
  for (const row of selected) {
    const detail = await get("/api/data/space-options?" + new URLSearchParams({site:row.id}));
    checkProjection(row.photoChecks, detail.photoChecks);
    if (detail.assessment) checkProjection(row.photoChecks, detail.assessment.row.photoChecks);
  }
  return selected.size;
}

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
  await verifyPhotoDecisionProjection(get, portfolio.rows);
  return {records:counts,screening:screens,eligibleForDraft:portfolio.coverage?.eligibleSource ?? null,
    recordsWithPermittedGroundPhotos:portfolio.coverage?.withEligibleGroundImages ?? null};
}

export function automaticScreeningMatches(summary) {
  if (!summary) return false;
  const states = ["reviewed","noSource","waiting","unconfigured","unavailable"];
  if (![...states,"records","withFindings"].every(key => Number.isSafeInteger(summary[key]) && summary[key]>=0)) return false;
  return states.reduce((sum,key) => sum + summary[key],0) === summary.records &&
    summary.withFindings <= summary.reviewed &&
    (summary.reviewed > 0 ? typeof summary.sampleReviewedId === "string" && !!summary.sampleReviewedId : summary.sampleReviewedId === null);
}

/** Confirm every catalog record is accounted for, including sites still waiting for evidence. */
export async function verifyIntakeCoverage(read) {
  const deadline=Date.now()+20*60_000;
  do {
    const result=await read("/api/data/space-options?view=portfolio&verifyReviewCoverage=1");
    if (!result.ok) throw Error("The signed-in review coverage inventory was unavailable.");
    const {rows,reviewTrackingAvailable,groundReviewsAvailable}=await result.json();
    if (!Array.isArray(rows) || !rows.length || !reviewTrackingAvailable || !groundReviewsAvailable)
      throw Error("The review coverage providers were unavailable.");
    let awaitingRegistration=false;
    const byId=new Set();
    for (const row of rows) {
      if (typeof row.id!=="string" || !row.id || byId.has(row.id)) throw Error("Invalid review identity.");
      byId.add(row.id);
      const track=row.reviewTracking;
      if (!track) { awaitingRegistration=true; continue; }
      if (!["queued","reviewed","blocked","retry"].includes(track.status) ||
          !Number.isFinite(Date.parse(track.firstSeenAt)) || !Number.isFinite(Date.parse(track.queuedAt)) ||
          typeof track.overdue!=="boolean" ||
          (track.status==="reviewed" && !Number.isFinite(Date.parse(track.reviewedAt))) ||
          (["blocked","retry"].includes(track.status) && !track.reason?.trim()))
        throw Error("Incomplete intake review receipt.");
      const view=row.viewCoverage;
      if (!view || !Number.isSafeInteger(view.required) || !Number.isSafeInteger(view.recent) ||
          view.required<1 || view.recent<0 || view.recent>view.required)
        throw Error("Invalid recent angle coverage.");
      const browser=row.browserGroundReview;
      if (browser && (!Number.isSafeInteger(browser.viewCount) || browser.viewCount<0 ||
          ((browser.status==="inspected") !== (browser.viewCount>0)) || !Number.isFinite(Date.parse(browser.reviewedAt))))
        throw Error("Invalid browser observation receipt.");
    }
    if (!awaitingRegistration) {
      const inventory=await collectBrowserWork(read);
      if (inventory.totalRecords!==byId.size || inventory.rows.some(row=>!byId.has(row.id)))
        throw Error("The browser queue differs from the signed-in site inventory.");
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,60_000));
  } while (Date.now()<deadline);
  throw Error("Some published sites still lack a review receipt after the scheduled inventory sweep.");
}

export async function verifySavedPhotoReview(read) {
  const deadline = Date.now() + 20 * 60_000;
  do {
    const summary = await read("/api/data/space-options?view=photo-screening");
    if (!summary.ok) throw Error("Signed-in automatic coverage request failed.");
    const {automaticScreening} = await summary.json();
    if (!automaticScreeningMatches(automaticScreening)) throw Error("Ground-image review totals do not reconcile to the inventory.");
    const id = automaticScreening.sampleReviewedId;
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
    await verifyIntakeCoverage(read);
  }
}
