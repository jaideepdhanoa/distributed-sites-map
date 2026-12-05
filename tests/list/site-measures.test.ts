import assert from "node:assert/strict";
import test from "node:test";
import { listSpace } from "../../lib/charging/listScreen";
import { displayedPriceDelta, pipelineCost } from "../../lib/charging/pipelineCost";
import { missingColor } from "../../lib/marketContext";
import { chargePin, pinNeedsPerson, readMapMeasure, sitePinFeatures, siteReadings, sortSiteRows, spaceBands, spacePin, type SiteReadings } from "../../lib/siteMeasures";
import type { ChargingSummary } from "../../lib/charging/summary";
import type { DealProps } from "../../lib/types";

function layout(stalls: number, base: number, higher: number, flags: { system?: boolean; parcel?: boolean; hypothetical?: boolean; proxy?: number } = {}) {
  return {
    stalls, system: flags.system, parcel: flags.parcel, condition: "Parking",
    ledger: { hypothetical: flags.hypothetical, proxy: flags.proxy ?? 10, validation: undefined },
    base: { perCharge: base }, downside: { perCharge: higher },
  };
}

function deal(charging: Partial<ChargingSummary> | undefined, space?: DealProps["chargingSpace"], screening?: DealProps["screening"]): DealProps {
  return { deal_id: "sample", charging, chargingSpace: space, screening } as DealProps;
}

test("a blank cost stays blank and a missing stall count is not zero", () => {
  const none = siteReadings(undefined);
  assert.equal(none.cost.label, "No charging case");
  assert.equal(none.cost.pin, "—");
  assert.equal(none.spaces.pin, "—");
  assert.equal(chargePin(4.2), "$4.20");
  assert.equal(spacePin(6, "6 spaces"), "6 spaces");
  assert.equal(spacePin(1, "1 spaces"), "1 space");
  assert.equal(spacePin(0, "0 spaces"), "0 spaces");
  assert.equal(spacePin(4, "4–6 spaces"), "4–6 spaces");
  assert.equal(none.cost.color, missingColor);
  assert.equal(none.cost.sort, null);
  assert.equal(none.spaces.label, "Needs measurement");
  assert.notEqual(none.spaces.label, "0");
  assert.equal(none.spaces.sort, null);
  assert.equal(none.cost.needsPerson, true);
  assert.equal(none.spaces.needsPerson, true);
  assert.equal(pinNeedsPerson(none.cost), true);
  const unverifiedCharging = { fitReview: { status: "unmeasured", count: null, next: "Measure the aisle" }, result: { siteCost: null } } as Partial<ChargingSummary>;
  const unverified = siteReadings(deal(unverifiedCharging));
  assert.equal(unverified.cost.label, pipelineCost(deal(unverifiedCharging).charging).value);
  assert.equal(unverified.spaces.label, "Stall count unverified");
  assert.equal(unverified.spaces.basis, "Measure the aisle");
  assert.notEqual(unverified.spaces.pin, "0");
});

test("cost color follows this site's depot benchmark and does not treat a planning rate as firm", () => {
  const proxy = 10;
  const priced = (base: number, higher: number, flags?: { system?: boolean; parcel?: boolean; hypothetical?: boolean }) =>
    siteReadings(deal({
      preliminary: { layouts: [layout(8, base, higher, { parcel: true, proxy, ...flags })] },
      result: { siteCost: null }, screen: [], stale: false, selected: null,
    } as unknown as Partial<ChargingSummary>, { count: 8, value: "8 spaces", basis: "Filed", layouts: [{ stalls: 8, parcel: true, condition: "Filed" }] }));
  assert.ok(displayedPriceDelta(8, proxy) < 0);
  assert.equal(priced(8, 9).cost.band, "Below both");
  assert.equal(priced(8, 9).cost.mark, "solid");
  assert.equal(priced(8, 9).cost.needsPerson, false);
  assert.equal(priced(8, 11).cost.band, "Base only");
  assert.equal(priced(12, 13).cost.band, "At or above");
  assert.equal(priced(8, 9, { system: true }).cost.mark, "ring");
  assert.equal(priced(8, 9, { system: true }).cost.detail, "System estimate");
  assert.equal(priced(8, 9, { hypothetical: true }).cost.detail, "Assumed count");
  const shown = pipelineCost(deal({
    preliminary: { layouts: [layout(8, 8, 9, { parcel: true, proxy })] },
    result: { siteCost: null },
  } as unknown as Partial<ChargingSummary>).charging);
  assert.equal(priced(8, 9).cost.label, shown.value);
  assert.equal(priced(8, 9).cost.pin, "$8.00");
  assert.notEqual(priced(8, 9).cost.pin, priced(8, 9).cost.label);

  const utility = (basis: string, drawn = true) => siteReadings(deal({
    utility: { basis, price: 8, highPrice: 9, target: 10, stalls: 8, assumed: false, drawn, key: "0" },
    preliminary: { layouts: [layout(8, 8, 9, { parcel: true, system: !drawn, proxy })] },
    result: { siteCost: null },
  } as unknown as Partial<ChargingSummary>));
  assert.equal(utility("Small-service estimate").cost.mark, "ring");
  assert.equal(utility("Small-service estimate").cost.needsPerson, true);
  assert.equal(utility("Small-service estimate").cost.detail, "Utility estimated");
  assert.equal(utility("Larger-service estimate").cost.color, utility("Written net quote", true).cost.color);
  assert.notEqual(utility("Small-service estimate").cost.mark, utility("Written net quote").cost.mark);
  assert.equal(utility("Written net quote").cost.mark, "solid");
  assert.equal(utility("Routed estimate").cost.mark, "solid");
  assert.equal(utility("Existing service").cost.mark, "solid");
  assert.equal(utility("Written net quote", false).cost.mark, "ring");
  assert.match(utility("Small-service estimate").cost.basis, /^8 stalls · /);
});

test("one stall stays singular on the pin, the card, and the list", () => {
  const charging = {
    utility: { basis: "Small-service estimate", price: 8, highPrice: 9, target: 10, stalls: 1, assumed: false, drawn: true, qualifying: false, key: "0" },
    result: { siteCost: null },
  } as unknown as Partial<ChargingSummary>;
  const one = siteReadings(deal(charging, { count: 1, value: "1 stalls", basis: "Small-service estimate" }));
  assert.equal(one.spaces.pin, "1 space");
  assert.equal(one.spaces.label, "1 stall");
  assert.equal(one.cost.basis, "1 stall · Above depot cost · Small-service estimate");
  assert.equal(listSpace({ count: 1, value: "1 stalls", basis: "Small-service estimate" }, deal(charging).charging).value, "1 stall");
  const assumed = siteReadings(deal({
    utility: { basis: "Small-service estimate", price: 8, highPrice: 9, target: 10, stalls: 1, assumed: true, drawn: true, key: "0" },
    result: { siteCost: null },
  } as unknown as Partial<ChargingSummary>));
  assert.equal(assumed.spaces.label, "1 assumed stall");
  assert.equal(assumed.spaces.pin, "1 space");
  const pins = sitePinFeatures([
    { geometry: { type: "Point", coordinates: [-112, 33] }, properties: deal(charging) },
    { geometry: { type: "Point", coordinates: [-112.1, 33.1] }, properties: deal(undefined) },
  ], "spaces");
  assert.deepEqual(pins.map(feature => feature.properties.pill), ["1 space", "—"]);
  assert.match(sitePinFeatures([{ geometry: { type: "Point", coordinates: [-112, 33] }, properties: deal(charging) }], "cost")[0].properties.pill, /^\$/);
});

test("charging spaces use the acquisition bands and keep estimates as rings", () => {
  const spaces = (count: number, extra: Partial<DealProps["chargingSpace"]> = {}) =>
    siteReadings(deal(undefined, { count, value: count + " spaces", basis: extra.basis || "Filed", layouts: extra.layouts })).spaces;
  assert.equal(spaces(3, { basis: "System estimate · parking", layouts: [{ stalls: 3, system: true, parcel: true, condition: "System" }] }).band, "Under 4");
  assert.equal(spaces(3, { basis: "System estimate · parking", layouts: [{ stalls: 3, system: true, parcel: true, condition: "System" }] }).mark, "ring");
  assert.equal(spaces(3, { basis: "System estimate · parking", layouts: [{ stalls: 3, system: true, parcel: true, condition: "System" }] }).estimate, true);
  assert.equal(spaces(4).band, "4–6");
  assert.equal(spaces(6).pin, "6 spaces");
  assert.equal(spaces(6).band, "4–6");
  assert.equal(spaces(7).band, "7–20");
  assert.equal(spaces(20).band, "7–20");
  assert.equal(spaces(21).band, "Over 20");
  assert.deepEqual(spaceBands.map(band => band.label), ["Under 4", "4–6", "7–20", "Over 20"]);
  const filed = spaces(8, { layouts: [{ stalls: 8, parcel: true, condition: "Filed row" }] });
  assert.equal(filed.mark, "solid");
  assert.equal(filed.estimate, false);
  assert.equal(filed.needsPerson, false);
  const workbook = spaces(5, { basis: "Earlier workbook estimate", layouts: undefined });
  assert.equal(workbook.mark, "ring");
  assert.equal(workbook.detail, "Workbook estimate");
  const outline = spaces(2, { basis: "Parking outline estimate" });
  assert.equal(outline.mark, "ring");
  assert.equal(outline.detail, "Outline estimate");
  const open = siteReadings(deal(undefined, { count: 3, value: "3 spaces", basis: "Undeveloped ground outline estimate" }, { priority: "Measure the footprint", instruction: "Check the ground", origin: "Suggested check", fit: "North pad · Below four in both layouts", layoutCheck: true }));
  assert.equal(open.spaces.estimate, true);
  assert.match(open.spaces.detail, /North pad/);
  const verified = siteReadings(deal({ fitReview: { status: "insufficient", count: 2, next: "The verified site-wide maximum is 2 stalls." }, result: { siteCost: null } } as Partial<ChargingSummary>, { count: 2, value: "2 stalls site-wide", basis: "Verified" }));
  assert.equal(verified.spaces.mark, "solid");
  assert.equal(verified.spaces.needsPerson, false);
  assert.equal(verified.spaces.band, "Under 4");
  assert.equal(verified.spaces.label, "2 stalls site-wide");
  assert.match(verified.spaces.basis, /verified site-wide maximum/);
  const rows = [
    { id: "b", site: { spaces: { sort: null } } as SiteReadings },
    { id: "a", site: { spaces: { sort: 0 } } as SiteReadings },
    { id: "c", site: { spaces: { sort: 4 } } as SiteReadings },
  ];
  assert.deepEqual(sortSiteRows(rows, "spaces", false).map(row => row.id), ["a", "c", "b"]);
});

test("cost and charging spaces are pin labels, not market measures", () => {
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=cost"), false), null);
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=spaces"), false), null);
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=cost"), true), null);
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=spaces"), true), null);
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=traffic"), false), "traffic");
  assert.equal(readMapMeasure(new URLSearchParams("marketMetric=constructor"), true), null);
});
