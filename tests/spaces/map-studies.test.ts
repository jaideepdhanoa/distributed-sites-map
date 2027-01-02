import { test } from "node:test";
import assert from "node:assert/strict";
import type { Assessment, Point } from "../../lib/spaces/options";
import type { RouteTrial, VisitStudy } from "../../lib/spaces/assessmentLoad";
import { mapDetail, type SpaceCatalog } from "../../lib/spaces/mapCatalog";
import { withMapStudies } from "../../lib/spaces/mapStudies";
import { visitAnalysis } from "../../lib/spaces/visitAnalysis";

const row: Assessment = {
  status: "hold", summary: "Review", segment: "", cohort: "active", revision: "aaaaaaaaaaaa",
  baseline: "unconfirmed", recorded: null, zones: [],
};
const outline: Point[] = [[0, 0], [100, 0], [100, 100], [0, 100]];
const study: VisitStudy = {
  version: 1, asOf: "2026-01-01", baseRevision: row.revision, baseImageId: null, outline,
  image: { width: 100, height: 100, metersPerPixel: .3048, id: "bbbbbbbbbbbbbbbb", src: "/example", source: "Fixture", date: "" },
  alternatives: [{
    id: "west", title: "West", test: "Check curb", links: {},
    assessment: {
      ...row, status: "reviewed",
      zones: [{ id: "paving", label: "Paving", kind: "parking", points: [[5, 5], [95, 5], [95, 95], [5, 95]] }],
      parcelCases: [{ name: "Across", condition: "Check the queue", rows: [{ area: "Paving", edge: 0, angle: 90, count: 2 }] }],
    },
  }],
  pricing: { purchaseUSD: 100, annualCashUSD: 20, conversionUSD: 5, lowUtilityUSD: 50, highUtilityUSD: 75,
    sourceUrl: "https://example.org/private", notes: "Private assumptions" },
};
const id = "PIPE-PHX-9998";
const entry = {
  id, name: "Example", kind: "pipeline" as const, cohort: row.cohort, geometry: { coordinates: [-112, 33] },
  assessment: { row, reviewedOn: "2026-01-01" },
};
const catalog: SpaceCatalog = { sites: [], reviewsAvailable: true };
const sources = { current: true, studyFor: () => study, routesFor: () => undefined };
const query = { current: true, row, study, browser: null, checks: [] };

test("a separate current study opens read-only without promoting its capacity, prices or source", () => {
  const result = withMapStudies(catalog, [entry], sources);
  assert.equal(catalog.sites.length, 0);
  const [site] = result.sites;
  assert.equal(site.name, entry.name);
  assert.equal(site.studyOnly, true);
  assert.equal(site.assessed, undefined);
  assert.deepEqual(site.center, [-112, 33]);
  assert.deepEqual(site.zones, []);
  assert.deepEqual(site.fieldStudy, { layouts: 1, maximum: 2 });
  assert.doesNotMatch(JSON.stringify(result), /purchaseUSD|private|\/example|parcelCases|ledger/i);
  const analysis = visitAnalysis(query);
  const detail = mapDetail(site, row, analysis);
  assert.equal(detail?.row.image?.id, study.image.id);
  assert.deepEqual(detail?.row.zones, []);
  assert.equal(detail?.analysis?.initial, "study:west");
  assert.equal(detail?.analysis?.frameId, study.image.id);
  assert.equal(row.image, undefined);
  assert.equal(analysis.frameId, undefined);
  assert.equal(mapDetail(site, row, { ...analysis, cases: [] }), undefined);
  assert.equal(mapDetail(site, { ...row, revision: "changed" }, analysis), undefined);
  assert.equal(mapDetail(site, { ...row, image: study.image }, analysis), undefined);
  assert.equal(mapDetail(site, row, { ...analysis, studyImage: { ...study.image, id: "changed" } }), undefined);
});

test("an invalid, stale or empty study never substitutes a layout or fabricates a site", () => {
  for (const invalid of [null, { ...study, baseRevision: "old" }, { ...study, baseImageId: "changed" },
    { ...study, outline: [[0, 0], [2, 0], [2, 2], [0, 2]] as Point[] }]) {
    const result = withMapStudies(catalog, [entry], { ...sources, studyFor: () => invalid });
    assert.deepEqual(result.sites, []);
    assert.equal(result.gaps?.[id].name, entry.name);
    assert.match(result.gaps![id].reason, /study/);
  }
  const absent = withMapStudies(catalog, [{ ...entry, assessment: null }, { ...entry, id: "unknown" }], sources);
  assert.deepEqual(Object.keys(absent.gaps!), [id]);
  assert.match(absent.gaps![id].reason, /assessment/);
  const offline = withMapStudies({ ...catalog, reviewsAvailable: false }, [entry], sources);
  assert.deepEqual(offline.sites, []);
  assert.match(offline.gaps![id].reason, /Try again/);
});

test("an access conflict is visible but supplies no candidate maximum", () => {
  const route: RouteTrial = {
    revision: row.revision, frameId: study.image.id, mixId: "study:west", status: "conflict",
    note: "Blocked", source: "Fixture", approach: outline, checks: [{ p: outline[0], title: "Entry", text: "Gate" }],
  };
  for (const routes of [[route], [{ ...route, revision: "stale" }], null]) {
    const [site] = withMapStudies(catalog, [entry], { ...sources, routesFor: () => routes }).sites;
    assert.deepEqual(site.fieldStudy, { layouts: 1, maximum: null });
    assert.equal(mapDetail(site, row, visitAnalysis({ ...query, routes }))?.analysis?.cases.length, 1);
  }
});

test("a native catalog keeps its own frame, fit and edited footprints", () => {
  const image = { ...study.image, id: "cccccccccccccccc" };
  let nativeReads = 0;
  const original = {
    ...row, image, status: "reviewed" as const, zones: study.alternatives[0].assessment.zones,
    get parcelCases() { nativeReads++; return []; },
  };
  const current = { ...entry, assessment: { ...entry.assessment, row: original } };
  const site = {
    id, market: "PHX", name: entry.name, cohort: entry.cohort, revision: row.revision, frame: image,
    center: null, assessed: { stalls: 1, maximum: 1, combinations: 1 },
    zones: original.zones.map(zone => ({ ...zone, edited: false })),
  };
  const source = { ...sources, studyFor: () => ({ ...study, baseImageId: image.id }) };
  const [result] = withMapStudies({ ...catalog, sites: [site] }, [current], source).sites;
  assert.deepEqual(result, { ...site, fieldStudy: { layouts: 1, maximum: 2 } });
  assert.equal(nativeReads, 0, "map discovery must not recompute the native solver");
  assert.equal(mapDetail(result, original)?.row, original);
  const modified = { ...site, zones: site.zones.map(zone => ({ ...zone, points: outline, edited: true })) };
  assert.deepEqual(withMapStudies({ ...catalog, sites: [modified] }, [current], source).sites, [modified]);
});

test("a blocked alternative cannot mask a different drawing with the same stall count", () => {
  const west = study.alternatives[0];
  const two = { ...study, alternatives: [west, { ...west, id: "east", title: "East" }] };
  const routes: RouteTrial[] = [{
    revision: row.revision, frameId: study.image.id, mixId: "study:west", status: "conflict",
    note: "Blocked", source: "Fixture", approach: outline, checks: [{ p: outline[0], title: "Entry", text: "Gate" }],
  }];
  const [site] = withMapStudies(catalog, [entry], { ...sources, studyFor: () => two, routesFor: () => routes }).sites;
  assert.deepEqual(site.fieldStudy, { layouts: 2, maximum: 2 });
  const detail = mapDetail(site, row, visitAnalysis({ ...query, study: two, routes }));
  assert.equal(detail?.analysis?.initial, "study:east");
  assert.equal(detail?.analysis?.cases[0].route?.status, "conflict");
});

test("all blocked studies stay inspectable without creating a recommendation or a price", () => {
  const alternatives=Array.from("ABCDEFGH",id=>({...study.alternatives[0],id,title:"Option "+id}));
  const filed={...study,alternatives};
  const routes:RouteTrial[]=alternatives.map(item=>({
    revision:row.revision,frameId:study.image.id,mixId:"study:"+item.id,status:"conflict",
    note:"Blocked",source:"Fixture",approach:outline,checks:[{p:outline[0],title:"Turn",text:"Verify clearance"}],
  }));
  const [site]=withMapStudies(catalog,[entry],{...sources,studyFor:()=>filed,routesFor:()=>routes}).sites;
  assert.deepEqual(site.fieldStudy,{layouts:8,maximum:null});
  const detail=mapDetail(site,row,visitAnalysis({...query,study:filed,routes}));
  assert.equal(detail?.analysis?.fieldTest,undefined);
  assert.equal(detail?.analysis?.cases.length,8);
  assert.equal(detail?.analysis?.initial,"study:A");
  for (const item of detail!.analysis!.cases) {
    assert.equal(item.route?.status,"conflict");
    assert.equal(item.ledger,undefined);
    assert.equal(item.high,undefined);
    assert.match(item.reason!,/Access conflict/);
  }
});
