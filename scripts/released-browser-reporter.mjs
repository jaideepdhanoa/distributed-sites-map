import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const tests = new Map([
  ["open the released map record and switch evidence sections", "record-navigation"],
  ["open released charging assumptions from the portfolio", "charging-assumptions"],
  ["open released charging ranges from the Phoenix list", "charging-ranges"],
  ["released small-layout outliers reconcile to their annual costs and completed charges", "charging-outliers"],
  ["open released charging combinations at equal utilization", "charging-combinations"],
  ["released market cost buckets partition the visible operating sites", "charging-buckets"],
  ["open a released outline and discussion without writing to the site", "outline-discussion"],
  ["open a released outline in the main map on both source types", "outline-map"],
  ["the released My work queue opens with its real review state", "work-queue"],
  ["released Compare loads statement evidence for operating deals", "compare-statements"],
  ["released Power view filters open and clear on the market map", "power-filters"],
  ["the released site card shows the intake history and evidence for its own record", "card-history"],
  ["open released financials without changing a record", "financials"],
  ["released selection review joins uniquely and serves active rows", "selection-review"],
  ["released shortlist links reproduce every offer and its evidence basis", "shortlist-offers"],
  ["released shared acquisition review reconciles each published drawing and its cost", "shared-acquisition"],
  ["released visit shortlist matches native ranked recommendations and authenticated visit records", "visit-records"],
]);

const projects = new Set(["desktop", "mobile", "browser"]);
const codes = new Set([...tests.values(), "other-test", "run"]);
const phases = new Map([["expect","assertion"], ["pw:api","browser-action"], ["fixture","fixture"],
  ["hook","hook"], ["test.step","journey"]]);
const chargingSteps = new Map([
  ["Reconcile small-layout source cost", "source-cost"],
  ["Reconcile small-layout annual ledger", "annual-ledger"],
  ["Reconcile small-layout headline", "layout-headline"],
]);
const historySteps = new Map([
  ["Load card evidence", "card-evidence"],
  ["Verify intake storage", "intake-storage"],
  ["Verify view coverage", "view-coverage"],
  ["Open site fit on the requested record", "site-fit"],
  ["Match card history and viewer", "history-viewer"],
  ["Match card view rows", "view-rows"],
]);
const sharedSteps = new Map([
  ["Load published acquisition rows", "published-rows"],
  ["Open published acquisition review", "roster-page"],
  ["Check published acquisition revision", "roster-revision"],
  ["Check published acquisition count", "roster-count"],
  ["Check published acquisition order", "roster-order"],
  ["Compare exported acquisition rows", "csv"],
  ["Check acquisition card costs and links", "card-links"],
  ["Check filed ledger costs", "ledger-costs"],
  ["Open filed parcel preview", "parcel-preview"],
  ["Count rendered parcel stalls", "rendered-stalls"],
  ["Open shared parcel on the map", "map-open"],
  ["Return from parcel to its filed ledger", "map-return"],
]);
const phaseCodes = new Set([...sharedSteps.values(), ...historySteps.values(), ...phases.values(), ...chargingSteps.values(), "execution", "startup", "completion"]);
const statuses = new Map([["passed","passed"], ["failed","failed"], ["timedOut","timed-out"],
  ["interrupted","interrupted"], ["skipped","skipped"]]);
const statusCodes = new Set([...statuses.values(), "unavailable", "unexpected-pass"]);
const unavailable = ["run","browser","startup","unavailable"];

function failurePhase(steps, code) {
  for (const step of steps ?? []) {
    if (code === "shared-acquisition" && step.category === "test.step" && step.error && sharedSteps.has(step.title)) {
      return sharedSteps.get(step.title);
    }
    if (code === "charging-outliers" && step.category === "test.step" && step.error && chargingSteps.has(step.title)) {
      return chargingSteps.get(step.title);
    }
    if (code === "card-history" && step.category === "test.step" && step.error && historySteps.has(step.title)) {
      return historySteps.get(step.title);
    }
    const child = failurePhase(step.steps, code);
    if (child) return child;
    if (step.error) return phases.get(step.category) ?? "execution";
  }
}

// The private wrapper discards all stdout/stderr from Playwright, its workers and this reporter.
export default class ReleasedBrowserReporter {
  onBegin(_config, suite) { this.suite = suite; }
  onTestBegin() { this.started = true; }

  onEnd(run) {
    const rows = [];
    for (const test of this.suite?.allTests() ?? []) {
      const result = test.results.at(-1);
      const project = test.parent.project()?.name;
      if (test.outcome() !== "unexpected") {
        if (process.env.SHARED_LAYOUT_READBACK === "1" && tests.get(test.title) === "shared-acquisition" && projects.has(project)) {
          rows.push(["shared-acquisition", project, "completion", statuses.get(result?.status) ?? "unavailable"]);
        }
        continue;
      }
      const status = result?.status === "passed" ? "unexpected-pass" : statuses.get(result?.status) ?? "failed";
      const code = tests.get(test.title) ?? "other-test";
      rows.push([code, projects.has(project) ? project : "browser", failurePhase(result?.steps, code) ?? "execution", status]);
    }
    if (!rows.length) rows.push(["run","browser",run.status === "passed" ? "completion" : this.started ? "execution" : "startup",
      statuses.get(run.status) ?? "failed"]);
    writeFileSync(process.env.RELEASE_BROWSER_STATUS_FILE, JSON.stringify(rows), { mode:0o600 });
  }
}

// A separate process validates the entire receipt before printing any value into the public job log.
export function publicBrowserStatus(raw) {
  try {
    const rows = JSON.parse(raw);
    if (Array.isArray(rows) && rows.length && rows.length <= 256 && rows.every(row =>
      Array.isArray(row) && row.length === 4 && codes.has(row[0]) && projects.has(row[1]) &&
      phaseCodes.has(row[2]) && statusCodes.has(row[3]))) {
      return [...new Set(rows.map(row => row.join(" ")))];
    }
  } catch { /* A missing or malformed receipt has one fixed diagnostic. */ }
  return [unavailable.join(" ")];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let raw;
  try { raw = readFileSync(process.env.RELEASE_BROWSER_STATUS_FILE, "utf8"); } catch { /* Startup failure. */ }
  const lines = publicBrowserStatus(raw);
  for (const line of lines) console.log(line);
  if (process.env.SHARED_LAYOUT_READBACK === "1") {
    const required = ["desktop", "mobile"].map(project => `shared-acquisition ${project} completion passed`);
    if (lines.length !== required.length || !required.every(line => lines.includes(line))) process.exitCode = 1;
  } else if (lines.length !== 1 || lines[0] !== "run browser completion passed") process.exitCode = 1;
}
