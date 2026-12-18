import assert from "node:assert/strict";
import test from "node:test";
import type { Sql } from "../../lib/actions/db";
import {
  PROTECTED_SITE_ID, assertReadBack, loadMirrorRows, mirrorGridRequests,
  planCreatedSiteMirror, planPendingComms, planSiteMirror, siteMirrorHeaders, type SheetTable,
} from "../../lib/changes/mirror";
import { NDA_HEADERS, NDA_REGISTER, planNdaMirror, type NdaMirrorRow } from "../../lib/changes/ndaMirror";

function register(): SheetTable {
  return { title: NDA_REGISTER, headerRow: 1, headers: [...NDA_HEADERS].reverse(), rows: [] };
}
function state(extra: Partial<NdaMirrorRow> = {}): NdaMirrorRow {
  return {
    nda_id: "NDA-9801", stage: "deferred", status: "", court: "none", waiting_on: "",
    since_day: null, last_action_date: "2026-04-08", covered_refs: [],
    firm: null, scope: null, opened_day: null, executed_day: null, ...extra,
  };
}
function row(table: SheetTable, values: Record<string, string>) {
  const placed = { row: table.rows.length + 2, cells: table.headers.map(h => values[h] || ""), formulas: [] as string[] };
  table.rows.push(placed);
  return placed;
}

function serial(day: string): string {
  return String((Date.parse(day + "T00:00:00Z") - Date.UTC(1899, 11, 30)) / 86400000);
}

test("a newer register action holds the entire row, not other tracker updates", () => {
  for (const newer of ["2026-04-09", serial("2026-04-09") + ".25"]) {
    const table = register();
    const prior = row(table, { "NDA ID": "NDA-9801", "NDA last action date": newer,
      "NDA waiting-on since date": "2026-04-01", "NDA waiting on": "Seller", "NDA status": "Requested" });
    const before = structuredClone(prior);
    row(table, { "NDA ID": "NDA-9802", "NDA last action date": "2026-04-07" });
    const plan = planNdaMirror(table, [
      state({ stage: "executed", executed_day: "2026-04-08", covered_refs: ["Sample scope"] }),
      state({ nda_id: "NDA-9802" }),
    ]);
    assert.deepEqual(plan.held, [{ id: "NDA-9801", header: "NDA last action date" }]);
    assert.deepEqual(prior, before);
    assert.deepEqual([...new Set(plan.changes.map(c => c.id))], ["NDA-9802"]);
    assert.equal(plan.appended, 0);
  }
});

test("a missing or malformed action date never permits a destructive update", () => {
  for (const [date, current] of [
    [null, "2026-04-07"], ["", ""], ["2026-02-30", "2026-02-01"], ["2026-04-08", "unknown"],
  ] as const) {
    const table = register();
    row(table, { "NDA ID": "NDA-9801", "NDA last action date": current, "NDA waiting on": "Seller" });
    const plan = planNdaMirror(table, [state({ last_action_date: date })]);
    assert.deepEqual(plan.changes, []);
    assert.equal(plan.held.length, 1);
  }
});

test("tracker action day controls the register independently of the earlier court date", () => {
  const table = register();
  const prior = row(table, { "NDA ID": "NDA-9801", "NDA last action date": serial("2026-04-07"),
    "NDA status": "Requested", "NDA waiting on": "Seller" });
  const records = [state({ court: "us", stage: "routing_for_signature", since_day: "2026-04-02" })];
  const plan = planNdaMirror(table, records);
  assert.equal(plan.held.length, 0);
  assert.equal(plan.changes.find(c => c.header === "NDA last action date")?.after, "2026-04-08");
  assert.equal(plan.changes.find(c => c.header === "NDA waiting-on since date")?.after, "2026-04-02");
  for (const change of plan.changes) prior.cells[change.column - 1] = change.after;
  prior.cells[table.headers.indexOf("NDA last action date")] = serial("2026-04-08");
  const repeat = planNdaMirror(table, records);
  assert.deepEqual(repeat.changes, []);
  assert.deepEqual(repeat.held, []);
  const correction = planNdaMirror(table, [state()]);
  assert.equal(correction.held.length, 0);
  assert.equal(correction.changes.some(c => c.header === "NDA status"), true);
  assert.equal(correction.changes.some(c => c.header === "NDA last action date"), false);
});

test("tracker stage and court replace stale labels without touching the register baseline or clocks", () => {
  const table = register();
  const placed = row(table, { "NDA ID": "NDA-9801", "NDA status": "Requested", "NDA waiting on": "Seller",
    "NDA waiting-on since date": "2026-04-01", Notes: "Keep", "NDA form": "Keep", "Site IDs": "Sample scope" });
  placed.formulas[table.headers.indexOf("Days open")] = "=TODAY()";
  const records = [state({ status: "Requested", waiting_on: "Seller" })];
  const plan = planNdaMirror(table, records);
  assert.deepEqual(Object.fromEntries(plan.changes.map(c => [c.header, c.after])), {
    "NDA status": "Deferred", "NDA waiting on": "—", "NDA last action date": "2026-04-08", "NDA waiting-on since date": "",
  });
  for (const c of plan.changes) placed.cells[c.column - 1] = c.after;
  assert.deepEqual(planNdaMirror(table, records).changes, []);
});

test("tracker create evidence can append a closed agreement once, and missing or ambiguous identities fail closed", () => {
  const table = register();
  const record = state({ stage: "executed", firm: "Sample", scope: "Sample agreement", executed_day: "2026-04-07" });
  assert.throws(() => planNdaMirror(table, [state()]), /no register row/);
  const plan = planNdaMirror(table, [record]);
  assert.equal(plan.appended, 1);
  const created = Object.fromEntries(plan.changes.map(c => [c.header, c.after]));
  assert.equal(created["NDA executed date"], "2026-04-07");
  assert.equal(created["NDA status"], "Executed");
  assert.equal(created["NDA ID"], record.nda_id);
  row(table, created);
  assert.equal(planNdaMirror(table, [record]).changes.length, 0);
  row(table, created);
  assert.throws(() => planNdaMirror(table, [record]), /Duplicate/);
  const invalid = register();
  invalid.headers.push("nda ID");
  assert.throws(() => planNdaMirror(invalid, [record]), /ambiguous/);
});

test("register protects references, formulas and source-only cells", () => {
  const table = register();
  const placed = row(table, { "NDA ID": "NDA-9801", "NDA waiting on": "Moove", "NDA last action date": "2026-04-08" });
  placed.formulas[table.headers.indexOf("NDA status")] = "=A1";
  assert.equal(planNdaMirror(table, [state({ covered_refs: [PROTECTED_SITE_ID] })]).skippedProtected, 1);
  const normal = state({ court: "us", since_day: "2026-04-03", stage: "requested" });
  assert.deepEqual(planNdaMirror(table, [normal]).changes.map(c => c.header), ["NDA waiting-on since date"]);
  placed.cells[table.headers.indexOf("Site IDs")] = PROTECTED_SITE_ID;
  assert.equal(planNdaMirror(table, [normal]).changes.length, 0);
});

test("pre-export Comms pass needs no unrelated tables, is append-only and handles growth and readback", async () => {
  const sql = { query: async (statement: string) => {
    assert.match(statement, /FROM comms_entries/);
    return { rows: [
      { entity_id: "CM-9501", payload: { summary: "Correction" } },
      { entity_id: "CM-9502", payload: { summary: "=raw" } },
      { entity_id: "CM-9503", payload: { site_ids: PROTECTED_SITE_ID } },
    ] };
  } } as unknown as Sql;
  const { comms } = await loadMirrorRows(sql, true);
  const table: SheetTable = { title: "Comms Log", headerRow: 1, headers: ["Summary", "Comms ID"], rows: [] };
  row(table, { "Comms ID": "CM-9501", Summary: "Original" });
  const plan = planPendingComms(table, comms);
  assert.equal(plan.appended, 1);
  assert.equal(plan.skippedProtected, 1);
  assert.equal(plan.changes.every(c => c.id === "CM-9502" && c.row === 3), true);
  assert.deepEqual(planPendingComms(table, comms).changes, []);
  const { requests } = mirrorGridRequests(plan.changes, { sheetId: 4, columnCount: 2, rowCount: 2 });
  assert.deepEqual(requests[0], { appendDimension: { sheetId: 4, dimension: "ROWS", length: 1 } });
  assert.match(JSON.stringify(requests), /"stringValue":"=raw"/);
  assert.throws(() => assertReadBack(plan.changes, []), /mismatch/);
  assertReadBack(plan.changes, plan.changes.map(c => ({ ...c, value: c.after })));
});

test("a minted row does not reapply stage or plain broker, and a numeric quote may shrink", () => {
  const headers = ["Site ID", "Name", "Site", "Stage", "Market", "Segment group", "Broker", "Asking price ($)", "Next step"];
  assert.ok(headers.every(h => siteMirrorHeaders().flat().includes(h.toLowerCase())));
  const table: SheetTable = { title: "Pipeline", headerRow: 4, headers, rows: [
    { row: 5, cells: ["PIPE-MIA-9501", "Sample", "Calculated", "Current", "MIA", "Sample", "Stored", "1200", "Check source"],
      formulas: ["", "", "=A5"] },
  ] };
  const minted = planCreatedSiteMirror([table], [{ site_id: "PIPE-MIA-9501", kind: "pipeline",
    values: { name: "Sample", address: "New", stage: "Earlier", broker: "Plain", market: "MIA" } }]);
  assert.deepEqual(minted.changes, []);
  const edited = planSiteMirror([table], [{ site_id: "PIPE-MIA-9501", writes: { "Asking price ($)": "120", "Next step": "Check" } }]);
  assert.deepEqual(edited.changes.map(c => c.header), ["Asking price ($)"]);
  assert.deepEqual(edited.held.map(c => c.header), ["Next step"]);
});
