import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionPrice, askingView } from "../../lib/selection/acquisitionPrice.ts";
import type { DealProps } from "../../lib/types";
import { sampleTerms } from "../fixtures/sample-terms.mjs";

const old = sampleTerms(true).asking_price!;
const revised = old * 0.8;
const dated = {
  asking_price: revised, asking_price_as_of: "2026-03-01", asking_price_previous: String(old),
  asking_price_source: "Revised memorandum", asking_price_scope: "leasehold",
  selectionResearch: { basis: "Workbook asking price", quote: old, reviewedOn: "2026-02-14" },
  purchase: { inputs: { ask: old, checked: "2026-02-14" } },
} as unknown as DealProps;

test("a dated leasehold quote replaces stale workbook copies without pricing a property", () => {
  const current = acquisitionPrice(dated);
  assert.equal(current.primary?.kind, "restricted");
  assert.equal(current.primary?.value, revised);
  assert.equal(current.primary?.date, dated.asking_price_as_of);
  assert.equal(current.conflict, false);
  assert.equal(askingView(dated).comparable, null);
  assert.match(askingView(dated).text, /Restricted offer.*Revised memorandum/);
  assert.equal(acquisitionPrice({ ...dated, asking_price_scope: "property" }).comparable, revised);
  assert.equal(acquisitionPrice({ ...dated, listing_removed: true }).primary?.kind, "withdrawn");
});

test("independent and newer prices still require reconciliation", () => {
  for (const evidence of [
    { basis: "Public whole-property ask", quote: old, reviewedOn: "2026-01-01" },
    { basis: "Workbook asking price", quote: old, reviewedOn: "2026-03-02" },
    { basis: "Workbook asking price", quote: old * 3, reviewedOn: "2026-02-14" },
  ]) {
    const site = { ...dated, selectionResearch: evidence as DealProps["selectionResearch"] };
    assert.equal(acquisitionPrice(site).conflict, true);
    assert.equal(askingView(site).comparable, null);
  }
  const same = { ...dated, selectionResearch: { basis: "Public whole-property ask", quote: revised } as DealProps["selectionResearch"] };
  assert.equal(acquisitionPrice(same).primary?.kind, "restricted");
  assert.equal(askingView(same).comparable, null);
});
