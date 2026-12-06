import assert from "node:assert/strict";
import { test } from "node:test";
import { marketAreas } from "../../lib/acquisition/marketAreas";

test("only aggregate recognized, unambiguous market areas; unknowns never get a location", () => {
  const areas = marketAreas(["Tokyo", "Tokyo", "Birmingham", "Example unlocated market", "__proto__"]);
  assert.deepEqual(areas, [{ market: "Tokyo", count: 2, center: [139.7, 35.7] }]);
});
test("the known Distributed Sites markets retain their market camera center", () => {
  const areas = marketAreas(["Las Vegas"]);
  assert.deepEqual(areas, [{ market: "Las Vegas", count: 1, center: [-115.16, 36.13] }]);
});
