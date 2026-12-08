import assert from "node:assert/strict";
import { test } from "node:test";
import { marketAreas } from "../../lib/acquisition/marketAreas";

test("only aggregate recognized market areas; unknowns never get a location", () => {
  const areas = marketAreas(["Tokyo", "Tokyo", "Birmingham", "Example unlocated market", "__proto__"]);
  assert.deepEqual(areas, [{ market: "Tokyo", count: 2, center: [139.7, 35.7] }, { market: "Birmingham", count: 1, center: [-1.9, 52.5] }]);
});
test("London and Birmingham resolve to the UK cities, not London, Ontario, East London or Birmingham, Alabama", () => {
  assert.deepEqual(marketAreas(["London", "London", "Birmingham"]),
    [{ market: "London", count: 2, center: [-0.1, 51.5] }, { market: "Birmingham", count: 1, center: [-1.9, 52.5] }]);
  assert.deepEqual(marketAreas(["East London"]).map(area => area.market), ["East London"]);
});
test("the known Distributed Sites markets retain their market camera center", () => {
  const areas = marketAreas(["Las Vegas"]);
  assert.deepEqual(areas, [{ market: "Las Vegas", count: 1, center: [-115.16, 36.13] }]);
});
