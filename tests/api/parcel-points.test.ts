import assert from "node:assert/strict";
import test from "node:test";
import { approved, plan, verify, type Correction, type Current } from "../../lib/changes/parcelPoints.ts";

const c: Correction = {
  id: "synthetic", linked: "related", market: "XX", address: "100 Example Road", apn: "00-000-X",
  stage: "test stage", old: { lat: 1.111, lng: -2.222 }, point: { lat: 1.112, lng: -2.223 },
  source: "Synthetic parcel record", views: "placeholder",
};
const row: Current = {
  site_id: c.id, universe_id: c.linked, market: c.market, address: "XX " + c.address, apn: "00000X",
  stage: c.stage, lat: String(c.old.lat), lng: String(c.old.lng), version: "2", coord_status: "geocoded",
  photo_status: "Complete", fact_sources: {}, open_fields: 0, reserved: ["unchanged"],
};

test("parcel plan rejects unrelated manifests and refuses stale or conflicting records", () => {
  assert.throws(() => approved(JSON.stringify({ cases: [c, c] })));
  const update = plan(row, c);
  assert.equal(update.expected_version, 2);
  assert.deepEqual(update.payload, { ...c.point, sources: { lat: c.source, lng: c.source } });
  for (const delta of [
    {site_id:"other"}, {universe_id:"other"}, {address:"other"}, {apn:"other"}, {market:"other"},
    {lat:"1.2"}, {lng:"2.3"}, {stage:"other"}, {version:0}, {photo_status:"Deferred"},
    {coord_status:"verified"}, {open_fields:1},
  ]) assert.throws(() => plan({...row,...delta}, c));
});

test("parcel readback guards coordinates, provenance, version and reserved fields", () => {
  const after = { ...row, version:3, lat:String(c.point.lat), lng:String(c.point.lng),
    fact_sources:{lat:c.source, lng:c.source} };
  verify(row, after, c, 3);
  for (const delta of [
    {lat:row.lat}, {lng:row.lng}, {version:4}, {fact_sources:{lat:c.source,lng:""}},
    {fact_sources:{lng:c.source,lat:""}}, {reserved:["changed"]},
  ]) assert.throws(() => verify(row, {...after,...delta}, c, 3));
});
