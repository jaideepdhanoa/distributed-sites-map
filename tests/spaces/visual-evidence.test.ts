import { strict as assert } from "node:assert";
import test from "node:test";
import type { SitePhoto } from "../../lib/types";
import type { Zone } from "../../lib/spaces/options";
import { generationSource, validatedDraft } from "../../lib/spaces/generateOptions";
import { applyGroundObstructions, authorizedPhoto, groundImages, groundReport } from "../../lib/spaces/visualEvidence";

const photo = (n: number, role: string = "street_level", change: Partial<SitePhoto> = {}): SitePhoto => ({
  role, visibility: "map", source: "site_visit", analysis_permission: "team_owned",
  analysis_permission_ref: "sample-capture-record", view_url: "/api/data/photos/" + n.toString(16).padStart(20, "0") + ".jpg",
  as_of: "2025-04-01", ...change,
});
const aerial = photo(0, "lot_aerial", { caption: "County parcel outline", source: "other", analysis_permission: "licensed" });
const deal = { deal_id: "PIPE-PHX-99990", kind: "pipeline", parcel_match: "parcel number", photos: [aerial, photo(1)] };
const zone: Zone = { label: "Rear apron", kind: "apron", points: [[20,20], [40,20], [40,40], [20,40]] };

test("every submitted image requires an identified source and affirmative filed processing rights", () => {
  for (const change of [
    { analysis_permission: undefined }, { analysis_permission_ref: "" }, { visibility: "drive_only" },
    { source: "broker_email" }, { source: "", analysis_permission: "licensed" as const },
    { source: "google_street_view", analysis_permission: "licensed" as const },
    { role: "street_frontage" }, { caption: "Screenshot of Google Maps" },
    { attribution: "Google Street View" }, { attribution: "© 2024 Google" }, { view_url: "https://example.test/a.jpg" },
  ]) assert.equal(authorizedPhoto(photo(1, "street_level", change)), null);
  assert.ok(authorizedPhoto(photo(2, "building", { source: "broker_listing", analysis_permission: "licensed" })));
  assert.equal(generationSource({ ...deal, photos: [{ ...aerial, analysis_permission_ref: undefined }, photo(1)] }), null);
  assert.equal(generationSource({ ...deal, photo_status: "Deferred" }), null);
  assert.equal(generationSource({ ...deal, photos: [aerial, { ...aerial, view_url: photo(7).view_url }] }), null);
});

test("permitted, diverse ground views are limited, deduplicated and ordered independently of source order", () => {
  const views = [photo(1), photo(1), photo(2), photo(3), photo(4), photo(5, "electrical"), photo(6, "access_spare"), photo(7, "building"), photo(8, "listing"), aerial];
  const selected = groundImages(views);
  assert.equal(selected.length, 6);
  assert.deepEqual([...new Set(selected.map(f => f.photo.role))].sort(), ["access_spare", "building", "electrical", "listing", "street_level"]);
  assert.equal(new Set(selected.map(f => f.name)).size, selected.length);
  assert.deepEqual(selected.map(f => f.name), groundImages([...views].reverse()).map(f => f.name));
});

test("licensed observations reference supplied photos and flag a matched conversion alternative for inspection", () => {
  const files = groundImages([photo(1)]);
  const finding = { area: zone.label, observation: "The loading gate opens over the apron.", effect: "obstruction" as const, image: 1 };
  const review = groundReport(files, [finding, { ...finding, area: "Possible rear yard", effect: "candidate" }], [zone])!;
  assert.equal(review.findings[0].photo, files[0].photo.view_url);
  assert.equal(review.findings[1].effect, "unlocated");
  const [held, other] = applyGroundObstructions([zone, { ...zone, label: "Side row" }], review);
  assert.equal(held.fitHold, undefined);
  assert.match(held.check || "", /loading gate/);
  assert.equal(other.check, undefined);
  assert.equal(other.fitHold, undefined);
  assert.throws(() => groundReport(files, [{ ...finding, image: 2 }], [zone]));
  assert.equal(groundReport([], [], [zone]), undefined);
});

test("source identity follows intake IDs, processing rights and ground evidence", () => {
  const original = generationSource(deal)!;
  assert.equal(original.ground.length, 1);
  assert.ok(generationSource({ ...deal, deal_id: "WB-PHX-99990", kind: "universe" }));
  assert.ok(generationSource({ ...deal, deal_id: "PHX-U99990", kind: "universe" }));
  assert.equal(generationSource({ ...deal, kind: "universe" }), null);
  for (const changed of [photo(2), photo(1, "street_level", { analysis_permission_ref: "amended-record" }), photo(1, "building"), photo(1, "street_level", { as_of: "2025-04-02" })]) {
    assert.notEqual(original.key, generationSource({ ...deal, photos: [aerial, changed] })?.key);
  }
  assert.equal(generationSource({ ...deal, photos: [aerial, photo(1, "street_level", { analysis_permission: undefined })] })?.ground.length, 0);
});

test("cached observations follow actual photo bytes, including reuse of the same handle and snapshot", async () => {
  const source = generationSource(deal)!;
  const hashes = new Map([[source.name, "1".repeat(64)], [source.ground[0].name, "2".repeat(64)]]);
  const record = JSON.stringify({
    row: { summary: "Check the rear yard.", status: "hold", recorded: null, baseline: "unconfirmed", zones: [], segment: "", cohort: "active", revision: "0".repeat(12) },
    reviewedOn: "2025-04-01", snapshot: "sample-revision", checksums: [...hashes.values()],
  });
  const revision = { snapshot: "sample-revision", hashes };
  assert.ok(await validatedDraft(source, record, revision));
  hashes.set(source.ground[0].name, "3".repeat(64));
  assert.equal(await validatedDraft(source, record, revision), null);
  assert.equal(await validatedDraft(source, "{}"), null);
});
