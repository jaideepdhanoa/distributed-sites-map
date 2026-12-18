import assert from "node:assert/strict";
import test from "node:test";
import { sellerGateRequest } from "../../lib/changes/packageValidation";
import { fixtureSiteId } from "../fixtures/sample-terms.mjs";
import { parseTag } from "../../lib/tags/parse";
import { filedPackageStatus } from "../../lib/tags/package";
import { deriveTags } from "../../lib/tags/mapping";
import { packageOnFile } from "../../lib/pnl/package";
import { applyDecisions, panelFromDeal, withFiledPackage } from "../../lib/financials";
import type { DealProps } from "../../lib/types";

const actor = { id: "muse", kind: "agent" } as const;
const since = "2026-01-02T10:00:00-07:00";
const filing = { family: "package", code: "seller_gated", source_ref: "financial_package", since };

test("filing a gated package requires a capture writer, Pipeline site and source date", () => {
  assert.deepEqual(parseTag(actor, 0, fixtureSiteId, filing), filing);
  assert.throws(() => parseTag({ ...actor, id: "indie" }, 0, fixtureSiteId, filing), /another role/);
  assert.throws(() => parseTag(actor, 0, fixtureSiteId.replace("PIPE-", "LAND-"), filing), /Pipeline/);
  assert.throws(() => parseTag(actor, 0, fixtureSiteId, { ...filing, since: "" }), /since/);
  assert.throws(() => parseTag(actor, 0, fixtureSiteId, { ...filing, source_ref: "" }), /source_ref/);
  assert.throws(() => parseTag(actor, 0, fixtureSiteId, { ...filing, due_on: "2026-01-04" }), /pending/);
});

test("only explicit filings update the package status and the mirror", () => {
  const row = { ...filing, site_id: fixtureSiteId, since_iso: since };
  assert.equal(filedPackageStatus({ ...row, source_ref: "package_status" }), "");
  assert.equal(filedPackageStatus({ ...row, code: "unknown" }), "");
  assert.equal(filedPackageStatus(row), "Gated by seller");
  assert.equal(filedPackageStatus({ ...row, code: "received" }), "Received");
  const derived = deriveTags({ siteId: fixtureSiteId, packageStatus: "Gated by seller" });
  assert.equal(derived.chips.find(chip => chip.family === "package")?.code, "seller_gated");
});

test("a seller gate is distinct from receipt, even with a stale package headline", () => {
  const deal = { kind: "pipeline", package_status: "Requested", package_line: "Package asked for" } as DealProps;
  const panel = panelFromDeal(deal);
  const gated = withFiledPackage(panel, "Gated by seller");
  assert.equal(gated.headline.packageLine, "Package gated by seller");
  assert.equal(gated.checklist[0]?.state, "Gated by seller");
  assert.equal(packageOnFile(gated.packageStatus, "Package on file"), false);
  assert.equal(applyDecisions(gated, [{ mode: "request", status: "applied", items: ["rent"],
    askedOn: "2026-01-01", owner: "", reason: "" }]).packageStatus, "Gated by seller");
  const received = withFiledPackage(panel, "Received");
  assert.equal(received.packageStatus, "Received");
  assert.equal(received.headline.packageLine, "Package on file");
  assert.equal(received.checklist.some(row => row.state === "On file"), false);
  assert.equal(received.figures.some(row => row.text), false);
  assert.equal(withFiledPackage({ ...panel, open: false }, "Received").open, false);
});

test("seller-gate validation updates only the pending cell and preserves the exact dropdown", () => {
  const change = { sheet: "Pipeline", row: 28, column: 22, header: "Package status", id: fixtureSiteId,
    before: "", after: "Gated by seller" };
  const options = ["None", "Requested", "Received", "Refused or unavailable"];
  const sheet = (labels: string[], formattedValue = "") => ({
    properties: { title: "Pipeline", sheetId: 42 },
    data: [{ startRow: 27, startColumn: 21, rowData: [{ values: [{
      formattedValue, dataValidation: { strict: true, inputMessage: "Pick one", showCustomUi: true,
        condition: { type: "ONE_OF_LIST", values: labels.map(userEnteredValue => ({ userEnteredValue })) } },
    }] }] }],
  });
  assert.throws(() => sellerGateRequest(change, sheet(options), false), /approved/);
  assert.throws(() => sellerGateRequest(change, sheet(["None"]), true), /Review/);
  assert.throws(() => sellerGateRequest(change, sheet(options, "Received"), true), /Refresh/);
  const patch = sellerGateRequest(change, sheet(options), true).updateCells;
  assert.deepEqual(patch.start, { sheetId: 42, rowIndex: 27, columnIndex: 21 });
  const expanded = sheet([...options, "Gated by seller"]);
  assert.deepEqual(patch.rows[0].values[0].dataValidation, expanded.data[0].rowData[0].values[0].dataValidation);
  assert.equal(sellerGateRequest(change, expanded, false).updateCells.fields, "userEnteredValue");
});
