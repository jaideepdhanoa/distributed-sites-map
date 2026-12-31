import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { agentSiteFacts } from "../../lib/agent/siteFacts";
import { SEGMENT_GROUPS } from "../../lib/segments";
import { migrate } from "../../lib/actions/migrate";
import { InputError } from "../../lib/actions/text";
import { applyBatch } from "../../lib/changes/apply";
import { loadMirrorRows, mirrorGridNeedsGrowth, mirrorGridRequests, planCreatedSiteMirror, planSiteMirror, sheetsFailureMessage, type SheetTable } from "../../lib/changes/mirror";
import { validateBatch, type Actor, type SitePayload } from "../../lib/changes/schema";
import { MIRROR_FIELD_HEADERS } from "../../lib/changes/site";
import { readConflict } from "../../lib/conflicts/record";
import { memorySql } from "../helpers/sql";

const muse: Actor = { id: "muse", kind: "agent" };
const indie: Actor = { id: "indie", kind: "agent" };
const human: Actor = { id: "ada", kind: "human", role: "contributor" };
const FOLDER = "https://drive.google.com/drive/folders/SampleFolderId01";

function siteChange(payload: Record<string, unknown>, expected = 1, siteId = "PIPE-PHX-9101") {
  return {
    entity_type: "site",
    site_id: siteId,
    expected_version: expected,
    source: "Sample listing",
    payload,
  };
}

function fieldsOf(actor: Actor, key: string, payload: Record<string, unknown>, expected = 1): SitePayload {
  const batch = validateBatch(actor, key, { changes: [siteChange(payload, expected)] });
  const parsed = batch.changes[0]?.payload;
  assert.ok(parsed && "fields" in parsed);
  return parsed;
}

test("Indie can set a Drive folder and identity fields, and Muse cannot", () => {
  const folder = fieldsOf(indie, "indie-folder", { folder_url: FOLDER });
  assert.equal(folder.facts.folder_url, FOLDER);
  assert.throws(
    () => fieldsOf(indie, "indie-folder-bad", { folder_url: "https://example.com/folder" }),
    (error: unknown) => error instanceof InputError && error.field === "folder_url",
  );
  assert.throws(() => fieldsOf(muse, "muse-folder", { folder_url: FOLDER }), /cannot write that field/);

  const identity = fieldsOf(indie, "indie-address", {
    address: "100 Placeholder Lane",
    apn: "000-00-001",
    lat: 33.4,
    lng: -112.1,
    sources: { address: "Sample map", apn: "Sample map", lat: "Sample map", lng: "Sample map" },
  });
  assert.equal(identity.fields.address, "100 Placeholder Lane");
  assert.equal(identity.fields.apn, "000-00-001");
  assert.equal(identity.sources.address, "Sample map");
  assert.throws(
    () => fieldsOf(indie, "indie-address-bare", { address: "200 Placeholder Lane" }),
    /address needs a source/,
  );
  assert.throws(
    () => fieldsOf(muse, "muse-address", { address: "200 Placeholder Lane", sources: { address: "Sample map" } }),
    /cannot write that field/,
  );
  assert.doesNotThrow(() =>
    fieldsOf(human, "human-address", { address: "300 Placeholder Lane" }),
  );
});

test("ChatGPT combines capture and verification on an existing site, with provenance", () => {
  const agent: Actor = { id: "chatgpt", kind: "agent" };
  const payload = {
    address: "Sample site address", open_land_sqft: 1200, folder_url: FOLDER,
    sources: { address: "Sample parcel", open_land_sqft: "Sample aerial" },
  };
  const verified = fieldsOf(agent, "combined", payload);
  assert.equal(verified.facts.open_land_sqft, "1200");
  assert.equal(verified.sources.address, "Sample parcel");
  assert.throws(() => fieldsOf(agent, "missing-source", { address: payload.address }), /needs a source/);
  assert.throws(() => fieldsOf(muse, "capture-only", payload), /cannot write/);
});

test("a top-level spare area is stored as a fact, and an unknown key is rejected", () => {
  const top = fieldsOf(muse, "top-spare", {
    open_land_sqft: 1200,
    open_land_basis: "Sample aerial",
    sources: { open_land_sqft: "Sample aerial" },
  });
  assert.equal(top.facts.open_land_sqft, "1200");
  assert.equal(top.facts.open_land_basis, "Sample aerial");
  const nested = fieldsOf(muse, "nested-spare", {
    facts: { open_land_sqft: 800 },
    sources: { open_land_sqft: "Sample aerial" },
  });
  assert.equal(nested.facts.open_land_sqft, "800");
  assert.throws(
    () => fieldsOf(muse, "unknown-key", { nickname: "nope" }),
    /That field is not accepted/,
  );
});

test("Indie can verify positive acreage against the parcel and read the exact result", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const seed = siteChange({ name: "Example wash", market: "PHX", apn: "000-00-001",
    acreage: 0.9, sources: { acreage: "Sample listing" } }, 0);
  await applyBatch(sql, human, "parcel-seed", { changes: [seed] });
  const citation = "Example County assessor APN 00000001";
  const parcel = { acreage: 0.1234, sources: { acreage: citation } };
  for (const bad of [null, -1, 0]) {
    assert.throws(() => fieldsOf(indie, "invalid", { ...parcel, acreage: bad }), /positive acreage/);
  }
  assert.throws(() => fieldsOf(indie, "bare", { acreage: 1 }), /needs a source/);
  assert.throws(() => fieldsOf(indie, "broker", { acreage: 1, sources: { acreage: "Listing 00000001" } }), /county parcel/);
  assert.throws(() => fieldsOf(indie, "basis", { land_acres_basis: "Listing" }), /cannot write/);
  await assert.rejects(applyBatch(sql, indie, "wrong-parcel", { changes: [
    siteChange({ ...parcel, sources: { acreage: "County assessor 000000011" } }),
  ] }), /matching parcel/);
  const request = { changes: [siteChange(parcel)] };
  const saved = await applyBatch(sql, indie, "parcel-acres", request);
  assert.equal((await applyBatch(sql, indie, "parcel-acres", request)).replayed, true);
  const site = await agentSiteFacts(sql, indie.id, seed.site_id, "");
  assert.ok(site);
  assert.equal(site.version, saved.results[0].version);
  assert.equal(site.acreage, parcel.acreage);
  assert.equal(site.acreage_source, citation);
  assert.equal(site.apn, "000-00-001");
  assert.equal(await agentSiteFacts(sql, "shared", seed.site_id, ""), null);
  const prior = await readConflict(sql, "CF-000001");
  assert.equal(prior?.subject, "field");
  assert.equal(prior?.field, "acreage");
  assert.deepEqual(prior?.sources.map(s => s.value), ["0.9", "0.1234"]);
  assert.equal(prior?.status, "open");
  const stored = await sql.query("SELECT sheet_writes FROM sites WHERE site_id = $1", [seed.site_id]);
  assert.equal(stored.rows[0].sheet_writes["Land (acres)"], "0.1234");
  assert.equal(stored.rows[0].sheet_writes["Land basis"], citation);
});

test("Indie overriding a stored address records both values and both sources", async () => {
  const sql = await memorySql();
  await migrate(sql);
  await applyBatch(sql, human, "seed-address", {
    changes: [siteChange({
      name: "Sample lube",
      market: "PHX",
      address: "100 Placeholder Lane",
    }, 0)],
  });
  await applyBatch(sql, indie, "override-address", {
    changes: [siteChange({
      address: "200 Placeholder Lane",
      sources: { address: "Sample map" },
    }, 1)],
  });
  const rows = await sql.query<{ subject: string; source_a_value: string; source_b_value: string; source_a_document: string; source_b_document: string; value_in_use: string }>(
    `SELECT subject, source_a_value, source_b_value, source_a_document, source_b_document, value_in_use FROM data_conflicts`,
  );
  assert.equal(rows.rows.length, 1);
  const row = rows.rows[0];
  assert.equal(row?.subject, "address");
  assert.equal(row?.source_a_value, "100 Placeholder Lane");
  assert.equal(row?.source_b_value, "200 Placeholder Lane");
  assert.equal(row?.source_a_document, "on file");
  assert.equal(row?.source_b_document, "Sample map");
  assert.equal(row?.value_in_use, "200 Placeholder Lane");
  const stored = await readConflict(sql, (await sql.query<{ entity_id: string }>(`SELECT entity_id FROM data_conflicts`)).rows[0]!.entity_id);
  assert.equal(stored?.field, "address");
});

test("Land Sites growth is planned when a write passes the last row", () => {
  const column = 89;
  const change = {
    sheet: "Land Sites",
    row: 178,
    column,
    header: "Folder",
    id: "LAND-PHX-9101",
    before: "",
    after: FOLDER,
    valueInput: "RAW" as const,
  };
  const grid = { sheetId: 42, columnCount: 80, rowCount: 162 };
  assert.equal(mirrorGridNeedsGrowth([change], grid), true);
  const body = mirrorGridRequests([change], grid);
  const appends = body.requests.filter((request) => "appendDimension" in request);
  assert.deepEqual(
    appends.map((request) => request.appendDimension),
    [
      { sheetId: 42, dimension: "COLUMNS", length: column - 80 },
      { sheetId: 42, dimension: "ROWS", length: 178 - 162 },
    ],
  );
  assert.ok(body.requests.findIndex((request) => "appendDimension" in request) < body.requests.findIndex((request) => "updateCells" in request));
});

test("the segment list matches the workbook vocabulary", () => {
  const source = readFileSync("scripts/vocabulary.py", "utf8");
  const block = source.match(/KNOWN_SEGMENT_GROUPS = \{([\s\S]*?)\n\}/)?.[1] || "";
  const python = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]).sort();
  assert.deepEqual(python, [...SEGMENT_GROUPS].sort());
});

test("Indie can set Gas station and c-store and the label stays verbatim", () => {
  const written = fieldsOf(indie, "segment-fuel", {
    segment: "Gas station and c-store",
    segment_group: "gas station and c-store",
    sources: { segment: "Sample classification" },
  });
  assert.equal(written.fields.category, "Gas station and c-store");
  assert.equal(written.facts.segment_group, "Gas station and c-store");
});

test("Indie can set a known segment, and Muse cannot change one", async () => {
  const written = fieldsOf(indie, "segment", {
    segment: "Quick lube",
    segment_group: "quick lube",
    sources: { segment: "Sample classification" },
  });
  assert.equal(written.fields.category, "Quick lube");
  assert.equal(written.facts.segment_group, "Quick lube");
  assert.throws(
    () => fieldsOf(indie, "segment", { segment: "Bakery", sources: { segment: "Sample classification" } }),
    /Segment must be one of the known segment groups/,
  );
  assert.throws(
    () => fieldsOf(indie, "segment", { segment: "Quick lube" }),
    /segment needs a source/,
  );
  assert.throws(
    () => fieldsOf(muse, "segment", { segment: "Quick lube", sources: { segment: "Sample classification" } }),
    /cannot write that field/,
  );
  const created = validateBatch(muse, "muse-create-segment", {
    changes: [{
      entity_type: "site",
      expected_version: 0,
      source: "Sample listing",
      payload: {
        kind: "pipeline",
        listing_id: "L-9101",
        name: "Sample lube",
        market: "PHX",
        segment: "Quick lube",
        sources: { name: "Sample listing", market: "Sample listing", segment: "Sample classification" },
      },
    }],
  });
  const minted = created.changes[0]?.payload;
  assert.ok(minted && "fields" in minted);
  assert.equal(minted.fields.category, "Quick lube");
  assert.equal(minted.facts.segment_group, "Quick lube");
});

test("Indie overriding a stored segment records both labels", async () => {
  const sql = await memorySql();
  await migrate(sql);
  await applyBatch(sql, human, "seed-segment", {
    changes: [siteChange({
      name: "Sample lube",
      market: "PHX",
      category: "Car wash",
    }, 0)],
  });
  await applyBatch(sql, indie, "override-segment", {
    changes: [siteChange({
      segment: "Quick lube",
      sources: { segment: "Sample classification" },
    }, 1)],
  });
  const rows = await sql.query<{ subject: string; source_a_value: string; source_b_value: string; value_in_use: string }>(
    `SELECT subject, source_a_value, source_b_value, value_in_use FROM data_conflicts`,
  );
  assert.equal(rows.rows[0]?.subject, "segment");
  assert.equal(rows.rows[0]?.source_a_value, "Car wash");
  assert.equal(rows.rows[0]?.source_b_value, "Quick lube");
  assert.equal(rows.rows[0]?.value_in_use, "Quick lube");
});

test("a stored Universe id copies onto the deal row when it differs", async () => {
  const sql = await memorySql();
  await migrate(sql);
  await sql.query(
    `INSERT INTO sites (site_id, market, name, address, category, apn, universe_id, version, updated_by)
     VALUES ('PIPE-MIA-9101', 'MIA', 'Sample', '40 Sample St', 'Car wash', '', 'WB-MIA-0050', 1, 'test')`,
  );
  const loaded = await loadMirrorRows(sql);
  assert.equal(loaded.sites[0]?.writes["Universe ID"], "WB-MIA-0050");
  const table: SheetTable = {
    title: "Pipeline",
    headerRow: 4,
    headers: ["site id", "Universe ID", "Site"],
    rows: [{ row: 5, cells: ["PIPE-MIA-9101", "", "40 Sample St"] }],
  };
  const plan = planSiteMirror([table], loaded.sites);
  assert.deepEqual(plan.changes.map((change) => change.header), ["Universe ID"]);
  assert.equal(plan.changes[0]?.after, "WB-MIA-0050");
  const land: SheetTable = {
    title: "Land Sites",
    headerRow: 4,
    headers: ["site id", "Site"],
    rows: [{ row: 5, cells: ["PIPE-MIA-9101", "40 Sample St"] }],
  };
  const added = planSiteMirror([land], loaded.sites);
  assert.deepEqual(
    added.changes.map((change) => ({ row: change.row, header: change.header, after: change.after })),
    [
      { row: 4, header: "Universe ID", after: "Universe ID" },
      { row: 5, header: "Universe ID", after: "WB-MIA-0050" },
    ],
  );
});

test("Folder, Segment, and Trade-area checked copy only a non-empty difference", () => {
  assert.equal(MIRROR_FIELD_HEADERS.some((row) => row.headers.includes("Folder") && row.field === "folder_url"), true);
  assert.equal(MIRROR_FIELD_HEADERS.some((row) => row.headers.includes("Segment") && row.field === "category"), true);
  assert.equal(MIRROR_FIELD_HEADERS.some((row) => row.headers.includes("Trade-area checked")), true);
  const table: SheetTable = {
    title: "Pipeline",
    headerRow: 4,
    headers: ["site id", "Segment", "Folder", "Trade-area checked"],
    rows: [
      { row: 5, cells: ["PIPE-PHX-9101", "Car wash", "", ""] },
      { row: 6, cells: ["PIPE-PHX-9102", "Quick lube", FOLDER, "Yes"], formulas: ["", "=A1", "", ""] },
    ],
  };
  const plan = planSiteMirror([table], [
    { site_id: "PIPE-PHX-9101", writes: { Segment: "Quick lube", Folder: FOLDER, "Trade-area checked": "Yes" } },
    { site_id: "PIPE-PHX-9102", writes: { Segment: "Car wash", Folder: "", "Trade-area checked": "Yes" } },
  ]);
  assert.deepEqual(
    plan.changes.map((change) => ({ row: change.row, header: change.header, after: change.after })),
    [
      { row: 5, header: "Segment", after: "Quick lube" },
      { row: 5, header: "Folder", after: FOLDER },
      { row: 5, header: "Trade-area checked", after: "Yes" },
    ],
  );
  const created = planCreatedSiteMirror([{
    title: "Pipeline",
    headerRow: 4,
    headers: ["site id", "stage", "Segment", "Folder"],
    rows: [],
  }], [{
    site_id: "PIPE-PHX-9103",
    kind: "pipeline",
    values: { stage: "1 Desk screen", name: "Sample lube", category: "Quick lube", folder_url: "", id: "PIPE-PHX-9103" },
  }]);
  assert.equal(created.changes.some((change) => change.header === "Segment" && change.after === "Quick lube"), true);
  assert.equal(created.changes.some((change) => change.header === "Folder"), false);
});

test("a stored APN copies onto an existing row only when it differs", async () => {
  assert.equal(MIRROR_FIELD_HEADERS.some((row) => row.field === "apn" && row.headers.includes("APN or folio") && row.headers.includes("APN")), true);
  const sql = await memorySql();
  await migrate(sql);
  await sql.query(`INSERT INTO sites (site_id, apn, version, updated_by) VALUES ('PIPE-PHX-9101', '000-00-086', 1, 'test'), ('PIPE-PHX-9102', '', 1, 'test')`);
  const rows = await loadMirrorRows(sql);
  const filled = rows.sites.find((row) => row.site_id === "PIPE-PHX-9101");
  const blank = rows.sites.find((row) => row.site_id === "PIPE-PHX-9102");
  assert.equal(filled?.writes["APN or folio"], "000-00-086");
  assert.equal(blank?.writes["APN or folio"], undefined);
  const table: SheetTable = {
    title: "Pipeline",
    headerRow: 4,
    headers: ["site id", "APN"],
    rows: [
      { row: 8, cells: ["PIPE-PHX-9101", ""] },
      { row: 9, cells: ["PIPE-PHX-9102", "000-00-087"], formulas: ["", "=B9"] },
    ],
  };
  const plan = planSiteMirror([table], [
    { site_id: "PIPE-PHX-9101", writes: { "APN or folio": "000-00-086" } },
    { site_id: "PIPE-PHX-9102", writes: { "APN or folio": "" } },
  ]);
  assert.deepEqual(plan.changes.map((change) => ({ row: change.row, header: change.header, after: change.after })), [
    { row: 8, header: "APN", after: "000-00-086" },
  ]);
  assert.throws(
    () => fieldsOf(muse, "muse-apn", { apn: "000-00-099", sources: { apn: "Sample map" } }),
    /cannot write that field/,
  );
});

test("Indie can write trade-area facts, and the road still needs a source", () => {
  const written = fieldsOf(indie, "indie-trade", {
    trade_aadt: 12000,
    trade_aadt_road: "Sample Road",
    trade_growth: 0.0119,
    sources: { trade_aadt: "Sample count", trade_aadt_road: "Sample map", trade_growth: "Sample count" },
  });
  assert.equal(written.facts.trade_aadt, "12000");
  assert.equal(written.facts.trade_aadt_road, "Sample Road");
  assert.equal(written.sources.trade_aadt_road, "Sample map");
  assert.equal(written.facts.trade_growth, "0.0119");
  assert.throws(
    () => fieldsOf(indie, "indie-road-bare", { trade_aadt_road: "Sample Road" }),
    /trade_aadt_road needs a source/,
  );
  assert.throws(
    () => fieldsOf(indie, "indie-trade-unknown", { trade_area_checked: "Yes" }),
    /That field is not accepted/,
  );
});

test("a source longer than 200 characters is rejected on its own", () => {
  assert.throws(
    () => fieldsOf(indie, "long-source", {
      trade_aadt: 12000,
      sources: { trade_aadt: "S".repeat(201) },
    }),
    /Source text is too long \(200 characters max\)/,
  );
});

test("a Sheets failure keeps the status and message and drops a token", () => {
  const message = sheetsFailureMessage(400, JSON.stringify({
    error: { status: "INVALID_ARGUMENT", message: "Range (Land Sites!CK178) exceeds grid limits. ya29.sample-token" },
  }));
  assert.match(message, /400/);
  assert.match(message, /INVALID_ARGUMENT/);
  assert.match(message, /exceeds grid limits/);
  assert.equal(message.includes("ya29"), false);
  assert.equal(message.includes("sample-token"), false);
});
