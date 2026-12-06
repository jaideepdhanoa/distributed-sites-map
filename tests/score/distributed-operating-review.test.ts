import test from "node:test";
import assert from "node:assert/strict";
import type { DealProps, SiteProps } from "../../lib/types";
import { sourceRevision } from "../../lib/charging/source";
import type { MapSpaceSite } from "../../lib/spaces/mapCatalog";
import type { Assessment, Zone } from "../../lib/spaces/options";
import { pipelineFit, type ChargingFootprint } from "../../lib/spaces/pipelineFit";
import {
  canAssessDistributedDeal, operatingCriteria, operatingFacts, operatingNoteBody, operatingNotePrefix,
  powerCommitmentCovers, readOperatingNote, scopeApplies, type OperatingFinding,
} from "../../lib/selection/operatingReview";
import { formatNoteBlocks } from "../../lib/noteDisplay";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";

const dealId = "PIPE-PHX-9876";
const review: OperatingFinding = {
  criterion: "route", status: "conditional", scope: {kind: "approach", id: "shared-entry"},
  source: "Synthetic access walk", asOf: "2026-02-04", detail: "Test the crossing during the evening rush.",
};
const footprints: ChargingFootprint[] = [
  {mixId: "apron", stalls: 4, condition: "Peak-hour walk pending", approachesByArea: {apron: ["shared-entry"]}},
  {mixId: "rear", stalls: 12, condition: "Customer row separation pending", approachesByArea: {rear: ["shared-entry"]}},
  {mixId: "side", stalls: 4, condition: "Separate gate", approachesByArea: {side: ["other-entry"]}},
];

test("operating findings retain independent routes and layouts, including withdrawn layouts", () => {
  const rows = (scope: OperatingFinding["scope"]) => footprints.filter(layout => scopeApplies(scope, layout)).map(layout => layout.mixId);
  assert.deepEqual(rows(review.scope), ["apron", "rear"]);
  assert.deepEqual(rows({kind: "approach", id: "other-entry"}), ["side"]);
  assert.deepEqual(rows({kind: "layout", id: "apron"}), ["apron"]);
  assert.deepEqual(rows({kind: "layout", id: "retired"}), []);
  assert.deepEqual(rows({kind: "site"}), ["apron", "rear", "side"]);
});

test("enabling a named access overlay leaves the priced footprint and selected-case revision intact", () => {
  const frame = {width: 200, height: 200, metersPerPixel: .3048};
  const zone: Zone = {label: "Parking", kind: "parking", points: [[20,30],[40,30],[40,40],[20,40]],
    driveAisle: [[19,17],[43,17],[43,30],[19,30]],
    approaches: [0,1,2,3].map(edge => ({edge, id: "shared-entry"})),
    useRight: {status: "unconfirmed", detail: "Confirm parking allocation."}};
  const site = {frame, zones:[zone]} as MapSpaceSite;
  const assessment = {status: "reviewed", zones: [zone]} as Assessment;
  const legacy = pipelineFit(site, assessment, true, null);
  const routes: Record<string, string[]> = {};
  const shadow = pipelineFit(site, assessment, true, null, (layout, ids) => {routes[layout] = ids;});
  assert.equal(legacy.count, 4);
  assert.deepEqual(shadow, legacy);
  const match = shadow.layouts?.find(layout => scopeApplies(review.scope, layout, routes));
  assert.ok(match);
  assert.deepEqual(match.rights, {documented: 0, pending: 4, checks: ["Confirm parking allocation."]});
  const deal = {deal_id: dealId, kind: "pipeline", chargingSpace: legacy} as DealProps;
  assert.equal(sourceRevision(deal), sourceRevision({...deal, chargingSpace: shadow, operatingApproaches: routes}));
  assert.equal(sourceRevision(deal), sourceRevision({...deal,chargingSpace:{...shadow,browserReview:{
    status:"inspected",reviewedAt:"2026-12-01",viewCount:3,note:"The entrance was visible."
  }}}));
});

test("parking rights, a restricted operating window and all-hours evidence stay separate in the shadow viewer", () => {
  const checks=["Confirm a separate gate after closing."];
  const restricted:ChargingFootprint = {stalls:4,condition:"Evening rows",rights:{documented:3,pending:1,checks},
    groundFit:{status:"conditional",low:0,high:4,period:"after closing",windowLow:3,checks}};
  const allHours:ChargingFootprint = {stalls:2,condition:"Gate open",groundFit:{status:"verified",low:2,high:2,checks:[]}};
  const opaque:ChargingFootprint = {stalls:9,condition:"Drawn spaces"};
  const deal = {chargingSpace:{layouts:[restricted,allHours,opaque]}} as DealProps;
  const [first,second,...other] = operatingFacts(deal).separation;
  assert.match(first.value,/3 with documented use rights · 1 pending rights/);
  assert.match(first.value,/0 supported for all-hours operation/);
  assert.match(first.value,/3 supported for the recorded window \(after closing\)/);
  assert.deepEqual(first.checks,checks);
  assert.match(second.value,/2 supported for all-hours operation/);
  assert.equal(second.checks,undefined);
  assert.deepEqual(other,[]);
});

test("written utility evidence supports only a covered load and opening within its recorded scope", () => {
  const letter: OperatingFinding = {...review, criterion: "power", status: "supported", scope: {kind: "layout", id: "rear"},
    capacityKw: 1000, availableOn: "2028-01-01", source: "Illustrative will-serve letter"};
  assert.deepEqual(readOperatingNote(operatingNoteBody(letter)), letter);
  assert.equal(scopeApplies(letter.scope, footprints[0]), false);
  assert.equal(powerCommitmentCovers(letter, 1000, "2028-01-01"), true);
  assert.equal(powerCommitmentCovers(letter, 1001, "2028-01-01"), false);
  assert.equal(powerCommitmentCovers(letter, 1000, "2027-12-31"), false);
  assert.equal(powerCommitmentCovers(letter, Number.NaN, "2028-01-01"), null);
  assert.equal(powerCommitmentCovers({...letter, status: "conditional"}, 500, "2028-01-01"), null);
  assert.throws(() => operatingNoteBody({...letter, availableOn: undefined}));
  assert.throws(() => operatingNoteBody({...letter, capacityKw: undefined}));
});

test("missing, older, zero and mutually distinct source facts preserve the existing decision and counts", () => {
  const deal = {deal_id: dealId, kind: "pipeline", stage: "Screening", service_area_class: "outside",
    cap_a_substation_mi: 0, cap_a_source: "Illustrative map", cap_a_as_of: "2024-01-05",
    cap_b_frontage: 0, cap_b_as_of: "2025-01-05", service_area_polygon: "Filed service area",
    chargingSpace: {value: "4–12 stalls", count: 4, basis: "Measured and conditional layouts", layouts: footprints},
    opportunityReview: {primary: {disposition: "Shortlist"}}, charging: {result: {siteCost: null}},
  } as unknown as DealProps;
  const site = {flood_zone: "X", zoning: "Commercial", land_control: "Leasehold", fields: {
    flood_zone: {source: "Historical parcel map", date: "2021-01-01"}, zoning: {source: "Planning map", date: "2022-01-01"},
  }} as unknown as SiteProps;
  const before = structuredClone(deal);
  const facts = operatingFacts(deal, site);
  assert.deepEqual(facts.flood, [{value: "X", source: "Historical parcel map", date: "2021-01-01"}]);
  assert.deepEqual(facts.market, [{value: "Outside", source: "Filed service area"}]);
  assert.deepEqual(facts.power.map(p => p.value), ["0 mi to mapped substation", "0 MW forecast at street"]);
  assert.deepEqual(facts.power.map(p => p.date), ["2024-01-05", "2025-01-05"]);
  assert.deepEqual(facts.route, []);
  assert.equal(facts.permission.length, 2);
  assert.deepEqual(deal, before);
  assert.deepEqual(operatingFacts({} as DealProps), Object.fromEntries(Object.keys(operatingCriteria).map(c => [c, []])));
});

test("a source, date and valid scope are required; generic notes, corrupt findings and unrelated records stay outside the review", () => {
  const b = operatingNoteBody(review);
  assert.deepEqual(readOperatingNote(b), review);
  const exception = {...review, localRule: {appliesTo: "Illustrative wash · alternate gate", authority: "Recorded operator decision", expiresOn: "2027-06-01"}};
  assert.deepEqual(readOperatingNote(operatingNoteBody(exception)), exception);
  assert.throws(() => operatingNoteBody({...exception, localRule: {...exception.localRule, authority: " "}}));
  assert.throws(() => operatingNoteBody({...review, capacityKw: 100}));
  assert.match(JSON.stringify(formatNoteBlocks(b)), /Road approach/);
  assert.throws(() => operatingNoteBody({...review, source: ""}));
  assert.throws(() => operatingNoteBody({...review, asOf: "2026-02-30"}));
  assert.throws(() => operatingNoteBody({...review, scope: {kind: "approach", id: " "}}));
  assert.equal(readOperatingNote(operatingNotePrefix + "{}"), null);
  assert.equal(readOperatingNote("Ordinary source note"), null);
  const deal = {kind: "pipeline", deal_id: dealId};
  assert.equal(canAssessDistributedDeal(deal), true);
  for (const change of [{deal_id: EXCLUDED_SITE_ID}, {kind: "land"}, {operatingReviewPaused: true}, {deal_id: "LAND-LAS-9000"}, {pipelineTrack: "service"},
    {opportunityReview: {primary: {disposition: "Service diligence"}}}]) {
    assert.equal(canAssessDistributedDeal({...deal, ...change}), false);
  }
});
