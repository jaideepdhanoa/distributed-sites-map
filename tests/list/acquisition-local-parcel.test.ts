import assert from "node:assert/strict";
import test from "node:test";
import { screenCachedParcels } from "../../lib/acquisition/localParcelCheck";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";

const square = (min: number, max: number) => [[min,min],[max,min],[max,max],[min,max],[min,min]];
const parcel = (apn: string, properties: Record<string, unknown> = {}) => ({
  type: "Feature", geometry: { type: "Polygon", coordinates: [square(0,2), square(0.7,1.3)] },
  properties: { city: "PHX", county: "Maricopa", role: "parcel", county_apn: apn, ...properties },
});
const point = { latitude: 0.3, longitude: 0.3 };
const at = "2030-03-01T12:00:00+00:00";

test("a county footprint can suggest a parcel without a prior program link", () => {
  const features = [parcel("DEMO-01"), parcel("DEMO01"), parcel("DEMO-02", { role: "adjoining" }), parcel("DEMO-03", { site_id: EXCLUDED_SITE_ID })];
  const result = screenCachedParcels(point, "PHX", { features }, at);
  assert.equal(result.status, "candidate");
  assert.equal(result.parcel?.apn.replaceAll("-", ""), "DEMO01");
  assert.equal(result.parcel?.county, "Maricopa");
  assert.equal(result.snapshotAt, at);
  assert.deepEqual(screenCachedParcels({ latitude: 1, longitude: 1 }, "PHX", { features }, at), { status: "no-match", snapshotAt: at });
});

test("line boundaries, multiple parcels and an unnumbered footprint require review", () => {
  assert.equal(screenCachedParcels({ latitude: 0, longitude: 1 }, "PHX", { features: [parcel("LOT-1")] }, at).status, "ambiguous");
  assert.equal(screenCachedParcels({ latitude: 0.7, longitude: 1 }, "PHX", { features: [parcel("LOT-1")] }, at).status, "ambiguous");
  assert.equal(screenCachedParcels(point, "PHX", { features: [parcel("LOT-1"), parcel("LOT-2")] }, at).status, "ambiguous");
  assert.equal(screenCachedParcels(point, "PHX", { features: [parcel("", { apn: "listing-2" })] }, at).status, "ambiguous");
});

test("distinguishes missing coverage from a pin outside the available cached polygons", () => {
  const features = [parcel("DEMO-01")];
  assert.equal(screenCachedParcels(point, "LAS", { features }, at).status, "unavailable");
  assert.equal(screenCachedParcels(point, "Osaka", { features }, at).status, "unavailable");
  assert.equal(screenCachedParcels(point, "PHX", { features: [parcel("DEMO-1", { quarantine: true })] }, at).status, "unavailable");
  assert.equal(screenCachedParcels({ latitude: 3, longitude: 3 }, "PHX", { features }, at).status, "no-match");
});
