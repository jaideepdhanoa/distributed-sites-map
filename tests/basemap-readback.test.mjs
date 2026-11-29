import assert from "node:assert/strict";
import test from "node:test";
import { comparePaint, isStreetTile } from "../scripts/verify-production-basemap.mjs";

test("only OpenFreeMap street tiles count as network evidence", () => {
  assert.equal(isStreetTile(new URL("https://tiles.openfreemap.org/planet/example/10/110/210.pbf")), true);
  for (const path of ["/styles/positron", "/fonts/example/0-255.pbf", "/styles/sprites/example.png", "/planet"]) {
    assert.equal(isStreetTile(new URL(path, "https://tiles.openfreemap.org")), false);
  }
  assert.equal(isStreetTile(new URL("https://example.test/planet/10/110/210.pbf")), false);
});

test("only widespread visible geographic changes between tile and empty-tile canvases pass", () => {
  const paper = [243, 239, 230], park = [228, 238, 230], pin = [0, 36, 80];
  const blank = Array.from({ length: 1600 }, (_, i) => i % 21 === 0 ? pin : paper);
  assert.equal(comparePaint(blank, blank).painted, false);
  assert.equal(comparePaint(blank.map(() => pin), blank).painted, false);
  assert.equal(comparePaint(blank.map((c, i) => i % 40 < 10 && i < 400 ? park : c), blank).painted, false);
  assert.equal(comparePaint(blank.map(() => park), blank.map(() => null)).painted, false);
  assert.equal(comparePaint(blank.map((c, i) => i % 13 === 0 ? park : c), blank).painted, true);
});
