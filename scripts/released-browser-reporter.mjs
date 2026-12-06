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
  ["released visit shortlist matches native ranked recommendations and authenticated visit records", "visit-records"],
]);

const projects = new Set(["desktop", "mobile", "browser"]);
const codes = new Set([...tests.values(), "other-test", "run"]);
const phases = new Map([["expect","assertion"], ["pw:api","browser-action"], ["fixture","fixture"],
  ["hook","hook"], ["test.step","journey"]]);
const phaseCodes = new Set([...phases.values(), "execution", "startup", "completion"]);
const statuses = new Map([["passed","passed"], ["failed","failed"], ["timedOut","timed-out"],
  ["interrupted","interrupted"], ["skipped","skipped"]]);
const statusCodes = new Set([...statuses.values(), "unavailable", "unexpected-pass"]);
const unavailable = ["run","browser","startup","unavailable"];

function failurePhase(steps) {
  for (const step of steps ?? []) {
    const child = failurePhase(step.steps);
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
      if (test.outcome() !== "unexpected") continue;
      const result = test.results.at(-1);
      const project = test.parent.project()?.name;
      const status = result?.status === "passed" ? "unexpected-pass" : statuses.get(result?.status) ?? "failed";
      rows.push([tests.get(test.title) ?? "other-test", projects.has(project) ? project : "browser",
        failurePhase(result?.steps) ?? "execution", status]);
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
  if (lines.length !== 1 || lines[0] !== "run browser completion passed") process.exitCode = 1;
}
