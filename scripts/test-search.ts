import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inStage } from "../lib/filter.ts";
import { collectSearchHits, foldSearch, matchesQuery, partyMatch, siteSearchParts } from "../lib/search.ts";
import type { DealProps, SiteProps } from "../lib/types.ts";

assert.equal(foldSearch("Example Soap & Wheels"), "example soap and wheels");
assert.equal(matchesQuery("example soap and wheels", ["Example Soap & Wheels"]), true);
assert.equal(matchesQuery("9780", ["9780 Demonstration Way"]), true);
assert.equal(matchesQuery("Demonstration Way", ["9780 Demonstration Way"]), true);
assert.equal(partyMatch("Example Agency", "Example Agent", "Example Agency"), true);
assert.equal(partyMatch("Example Agency", "Sample Reviewer", "Example Agency"), true);
assert.equal(partyMatch("Example Agency", "", "Different Agency"), false);
assert.equal(partyMatch("Example Agent", "Example Agent", "Example Agency"), true);

const deals = (JSON.parse(readFileSync("data/generated/deals.geojson", "utf8")) as { features: { properties: DealProps }[] }).features.map((feature) => feature.properties);
const sites = (JSON.parse(readFileSync("data/generated/sites.geojson", "utf8")) as { features: { properties: SiteProps }[] }).features.map((feature) => feature.properties);

function hits(query: string) {
  return collectSearchHits(query, deals, sites, (site) => {
    const full = sites.find((item) => item.site_id === site.site_id);
    if (!full) return "universe";
    for (const step of ["cleared", "county", "land", "in_area", "universe"] as const) {
      if (inStage(full, step)) return step;
    }
    return "universe";
  });
}

for (const query of ["example soap and wheels", "9780", "Demonstration Way", "PIPE-MIA-0080", "MIA-U747"]) {
  const found = hits(query);
  assert.ok(found.some((hit) => hit.id === "PIPE-MIA-0080"), `${query} should list PIPE-MIA-0080`);
  assert.equal(found.filter((hit) => hit.id === "PIPE-MIA-0080" || hit.id === "MIA-U747").length, 1, `${query} should return one working result`);
}
assert.equal(hits("example soap and wheels")[0]?.id, "PIPE-MIA-0080");
assert.equal(hits("example soap").filter((hit) => /example soap/i.test(hit.title)).length, 1);
const matthews = deals.filter((deal) => partyMatch("Example Agency", deal.broker, deal.firm)).map((deal) => deal.deal_id);
for (const id of ["PIPE-MIA-0080", "PIPE-PHX-0007"]) {
  const deal = deals.find((item) => item.deal_id === id);
  assert.ok(deal, id);
  assert.equal(partyMatch("Example Agency", deal.broker, deal.firm), true, id);
  assert.equal(matthews.includes(id), true, id);
}
for (const deal of deals) {
  assert.equal(matthews.includes(deal.deal_id), partyMatch("Example Agency", deal.broker, deal.firm), deal.deal_id);
}

const queries = ["car wash", "LLC", "wash", "PHX-U1", "LAS-U1", "MIA-U1"];
for (const site of sites) {
  const raw = `${site.site_id} ${site.name || ""} ${site.also_known_as || ""} ${site.address || ""} ${site.apn || ""} ${site.owner || ""}`.toLowerCase();
  for (const query of queries) {
    assert.equal(matchesQuery(query, siteSearchParts(site)), raw.includes(query.toLowerCase()), `${site.site_id} ${query}`);
  }
}

console.log("search ok");
