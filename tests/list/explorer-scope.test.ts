import assert from "node:assert/strict";
import test from "node:test";
import { workbookUpdateLabel } from "../../lib/actions/time";
import { detailSiteId, explorerDeals } from "../../lib/explorerDeals";
import type { DealFeature } from "../../lib/types";

function feature(id: string, track: "charging" | "service" | "filed", stage: string) {
  return { type: "Feature", geometry: null, properties: { deal_id: id, kind: "pipeline", pipelineTrack: track, stage_group: stage } } as DealFeature;
}

test("filed and service records resolve from authorized data even outside the acquisition list", () => {
  const rows = [feature("PIPE-PHX-0001", "charging", "desk"), feature("PIPE-PHX-0002", "filed", "dropped"), feature("PIPE-PHX-0003", "service", "desk")];
  const active = explorerDeals(rows, true, "charging", false);
  assert.deepEqual(active.features, rows.slice(0,1));
  assert.equal(active.allById.size, 3);
  assert.deepEqual(active.history, [rows[1].properties]);
  const droppedVisible = explorerDeals(rows, true, "charging", true);
  assert.deepEqual(droppedVisible.features, rows.slice(0,2));
  assert.deepEqual(explorerDeals(rows, true, "service", false).features, rows.slice(2));
});

test("only an existing related Universe id or a Universe link requests a site detail", () => {
  assert.equal(detailSiteId("PIPE-PHX-0001", { universe_id: "WB-PHX-0001" }), "WB-PHX-0001");
  assert.equal(detailSiteId("PIPE-PHX-0001", { universe_id: "" }), "");
  for (const id of ["PIPE-PHX-0001", "LAND-MIA-0002", "L-0003", "unknown"]) assert.equal(detailSiteId(id), "");
  assert.equal(detailSiteId("WB-PHX-0001"), "WB-PHX-0001");
  assert.equal(detailSiteId("known-catalog-id", null, true), "known-catalog-id");
});

test("source timestamps after midnight UTC render on the correct local day while older snapshots preserve their day", () => {
  assert.equal(workbookUpdateLabel("2026-11-29", "2026-11-29T01:34:00+00:00"), "Workbook updated Nov 28, 5:34 PM PT");
  assert.equal(workbookUpdateLabel("2026-11-29"), "Data as of 2026-11-29 (workbook date)");
});
