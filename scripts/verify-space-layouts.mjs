import { readFile, writeFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { signedInReleaseReader } from "./signed-in-release-reader.mjs";
export { signedInReleaseReader };

// Only these fixed labels may leave the private verification step.
const failureCodes = new Map([
  ["authentication", 30], ["assessment source", 31], ["filed assessment", 32],
  ["filed aerial", 33], ["multiple filed checks", 34], ["portfolio coverage", 35],
  ["layout catalog", 36], ["recommendation count", 37], ["supported count", 38],
  ["component total", 39], ["filed case fit", 40], ["pricing and geometry", 41],
  ["utilization", 42],
]);

class LayoutReadbackError extends Error {
  constructor(category, message) {
    super(message);
    this.exitCode = failureCodes.get(category) ?? 1;
  }
}

function responseCategory(response, fallback) {
  return response.status === 401 || response.status === 403 ? "authentication" : fallback;
}

function publicFailureLabel(code) {
  for (const [label, value] of failureCodes) if (String(value) === code) return label;
  return "unclassified failure";
}

/** A planning offer prices each eligible layout once at its own acquisition terms. */
export async function pricingMatchesGeometry(record) {
  const physical = record.chargingSpace.layouts;
  const priced = record.charging.preliminary.layouts;
  const geometry = layout => [layout.mixId, layout.stalls, layout.condition];
  const { require: loadTypeScript } = await import("tsx/cjs/api");
  const { illustrativeConversion, siteWorkAssumption } = loadTypeScript("../lib/charging/screenLedger.ts", import.meta.url);
  // An estimated construction cost alone does not make the offer a planning purchase.
  // Verify both the allowance and its label before comparing the original price terms.
  const terms = ledger => ledger?.termsValidation === undefined ? ledger?.validation : ledger.termsValidation;
  for (const {ledger} of priced) {
    if (ledger?.termsValidation === undefined) continue;
    if (ledger.conversionRecorded !== false || ledger.inputs?.conversion !== illustrativeConversion ||
        ledger.validation !== [terms(ledger), siteWorkAssumption].filter(Boolean).join(" · ")) return false;
  }
  if (!priced.some(layout => terms(layout.ledger))) {
    return isDeepStrictEqual(priced.map(geometry).sort(), physical.filter(layout=>!layout.accessConflict).map(geometry).sort());
  }

  // Use the source offer and fit rules independently of the returned pricing rows.
  const { planningPriceCases } = loadTypeScript("../lib/charging/planningInputs.ts", import.meta.url);
  const { layoutGroundBasis } = loadTypeScript("../lib/spaces/groundFitDisplay.ts", import.meta.url);
  const offers = planningPriceCases(record, record.charging.screenTenure);
  const expected = offers.flatMap(offer => offer.layouts
    .filter(layout => layoutGroundBasis(layout) !== "hold")
    .map(layout => ["purchase", offer.value, offer.label, offer.validation, ...geometry(layout)]));
  const actual = priced.map(layout => [
    layout.ledger?.terms, layout.ledger?.inputs?.price, layout.ledger?.priceBasis,
    terms(layout.ledger), ...geometry(layout),
  ]);
  return expected.length > 0 && isDeepStrictEqual(actual.sort(), expected.sort());
}

/** Historical cases remain filed after a footprint or its aisle is placed on hold. */
export async function filedCasesMatch(row, layouts) {
  const held = new Set(row.zones.filter(zone => zone.fitHold).map(zone => zone.label));
  if (layouts.some(layout => layout.parts?.some(part => held.has(part.area)))) return false;

  const { require: loadTypeScript } = await import("tsx/cjs/api");
  const { areaCounts } = loadTypeScript("../lib/spaces/assessedMix.ts", import.meta.url);
  const expected = row.parcelCases
    .filter(proposal => !proposal.rows.some(part => held.has(part.area)))
    .map(proposal => ({
      condition: proposal.name + ". " + proposal.condition,
      stalls: proposal.rows.reduce((total, part) => total + part.count, 0),
      parts: areaCounts(proposal.rows),
    }));
  const actual = layouts.filter(layout => layout.parcel && !layout.system)
    .map(({ condition, stalls, parts }) => ({ condition, stalls, parts }));
  return isDeepStrictEqual(actual, expected);
}

/** A bound observation may lower the current recommendation while preserving independent drawings. */
export async function recommendationMatches(read, site, fit, system) {
  const { assessed } = site;
  if (assessed.maximum !== Math.max(...system.map(layout => layout.stalls))) return false;
  if (!fit.photoRecommendationLimited)
    return assessed.stalls === system[0]?.stalls && fit.count === system[0]?.stalls;

  const reply = await read("/api/data/space-options?" + new URLSearchParams({ site: site.id }));
  if (!reply.ok) throw new LayoutReadbackError(responseCategory(reply, "recommendation count"), "The current site assessment could not be read.");
  const detail = await reply.json();
  const row = detail.assessment?.row;
  if (!detail.observationsAvailable || !row || row.revision !== site.revision || !row.photoChecks?.length) return false;
  const { require: loadTypeScript } = await import("tsx/cjs/api");
  const { pipelineFit } = loadTypeScript("../lib/spaces/pipelineFit.ts", import.meta.url);
  const expected = pipelineFit(site, row, true, row.recorded);
  const cases = layouts => (layouts ?? []).map(l => [l.mixId, l.stalls, l.condition, l.system, l.groundFit?.status]);
  return expected.photoRecommendationLimited === true && !expected.groundFit &&
    expected.count === fit.count && assessed.stalls === (expected.count ?? 0) &&
    isDeepStrictEqual(cases(expected.layouts), cases(fit.layouts));
}

/** Check the site detail that drives the review. Summaries must never contain
 * site identifiers, observations, commercial terms or price values. */
export function reviewMatches(study, analysis) {
  if (!analysis || !Array.isArray(analysis.cases) || analysis.studyImage?.id!==study.image.id) return false;
  const keys=new Set(analysis.views.map(v=>v.key));
  return study.alternatives.every(item=>{
    const c=analysis.cases.find(candidate=>candidate.id==="study:"+item.id);
    const rows=item.assessment.parcelCases[0].rows;
    if (!c || c.supported!=null || !isDeepStrictEqual(c.drawing.rows,rows) ||
      !isDeepStrictEqual(c.drawing.approach,item.assessment.parcelCases[0].approach)) return false;
    const missing=Object.values(item.links).flat().some(k=>!keys.has(k));
    if (c.route?.status==="conflict" && (c.ledger || !c.reason)) return false;
    if (missing) return !c.ledger && Boolean(c.reason);
    if (!isDeepStrictEqual(c.links,item.links)) return false;
    if (!study.pricing || !analysis.canPrice) return !c.ledger;
    // A withdrawn offer or changed rights can legitimately put a price on hold.
    if (!c.ledger) return Boolean(c.reason);
    const p=study.pricing, v=c.ledger.inputs;
    return c.ledger.terms==="purchase" && v.stalls===rows.reduce((n,r)=>n+r.count,0)
      && v.price===p.purchaseUSD && v.cash===p.annualCashUSD && v.conversion===p.conversionUSD
      && v.upgrade===p.lowUtilityUSD && c.high===p.highUtilityUSD;
  });
}

export async function verifySpaceLayouts(origin, file, credentials, selectionInputs = {}) {
  const read = await signedInReleaseReader(origin, credentials, 25000, 90000).catch(() => {
    throw new LayoutReadbackError("authentication", "The release check could not establish a session.");
  });
  const sites = Object.entries(file.sites);
  if (!sites.length || file.version !== 1) throw new LayoutReadbackError("assessment source", "The assessment source is empty or unsupported.");
  const studies=new Map();
  const check = async ([site, row]) => {
    const reply = await read("/api/data/space-options?" + new URLSearchParams({ site, view:"filed" }));
    if (!reply.ok) return responseCategory(reply, "filed assessment");
    const { assessment,routeTrials } = await reply.json();
    const expectedRoutes=file.routeTrials?.[site];
    if (expectedRoutes && !isDeepStrictEqual(routeTrials,expectedRoutes)) return "pricing and geometry";
    if (assessment?.reviewedOn !== (row.reviewedOn ?? file.reviewedOn) || !isDeepStrictEqual(assessment.row, row)) return "filed assessment";
    if (row.visitStudy) {
      const detail=await read("/api/data/space-options?"+new URLSearchParams({site}));
      if (!detail.ok) return responseCategory(detail,"filed assessment");
      const {visitAnalysis}=await detail.json();
      if (!reviewMatches(row.visitStudy,visitAnalysis)) return "pricing and geometry";
      const trials=visitAnalysis.cases.filter(c=>c.id.startsWith("study:"));
      studies.set(site,{count:trials.length,priced:trials.filter(c=>c.ledger).length});
    }
    const src = row.image?.src;
    if (!src || src.startsWith("data:image/webp;base64,")) return null;
    if (!/^\/api\/data\/photos\/[a-f0-9]{20}\.(jpeg|jpg|png|webp)$/.test(src)) return "filed aerial";
    const image = await read(src);
    const valid = image.ok && (image.headers.get("content-type") || "").startsWith("image/") && (await image.arrayBuffer()).byteLength > 0;
    return valid ? null : responseCategory(image, "filed aerial");
  };
  // A cache refresh may briefly serve the previous snapshot. Retry only unresolved records.
  let remaining = sites;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await pause(15000 * attempt);
    const unresolved = [];
    const failures = new Set();
    for (let i = 0; i < remaining.length; i += 4) {
      const group = remaining.slice(i, i + 4);
      const results = await Promise.all(group.map(entry => check(entry).catch(() => "unclassified failure")));
      results.forEach((category, index) => {
        if (category === null) return;
        unresolved.push(group[index]);
        failures.add(category);
      });
    }
    if (!unresolved.length) {
      const portfolioResponse = await read("/api/data/space-options?view=portfolio");
      if (!portfolioResponse.ok) throw new LayoutReadbackError(responseCategory(portfolioResponse, "portfolio coverage"), "Production portfolio readback failed.");
      const portfolio = await portfolioResponse.json();
      const visible = new Set((portfolio.rows || []).map(row => row.id));
      // Filed rows retain their history. The operating portfolio excludes positively classified land.
      const membershipMatches = sites.every(([site]) =>
        selectionInputs[site]?.land === true ? !visible.has(site) : visible.has(site));
      if (!membershipMatches) throw new LayoutReadbackError("portfolio coverage", "Filed assessments do not match the operating portfolio's land policy.");
      const [dealsReply,mapReply] = await Promise.all([read("/api/data/deals"),read("/api/data/space-options?view=map")]);
      if (!dealsReply.ok || !mapReply.ok) throw new LayoutReadbackError(responseCategory(!dealsReply.ok ? dealsReply : mapReply, "layout catalog"), "Could not read the published layout and cost screens.");
      const [deals,catalog]=await Promise.all([dealsReply.json(),mapReply.json()]);
      if (!catalog.reviewsAvailable) throw new LayoutReadbackError("layout catalog", "The current map outlines are unavailable.");
      const records=new Map(deals.features.map(f=>[f.properties.deal_id,f.properties]));
      let recommendations=0, assessedSites=0, activeSites=0, activeAssessed=0;
      for (const site of catalog.sites) {
        if (site.assessed) { assessedSites++; recommendations+=site.assessed.combinations; }
        const record=records.get(site.id);
        if (!record || record.kind!=="pipeline") continue;
        if (site.cohort==="active") { activeSites++; if (site.assessed) activeAssessed++; }
        const layouts=record.chargingSpace?.layouts || [];
        const system=layouts.filter(l=>l.system);
        if (system.length!==(site.assessed?.combinations??0)) throw new LayoutReadbackError("recommendation count", "The map and pipeline disagree on the number of recommendations.");
        const assessed = site.assessed;
        const ground = record.chargingSpace?.groundFit;
        if (assessed && !ground && !await recommendationMatches(read,site,record.chargingSpace,system))
          throw new LayoutReadbackError("recommendation count", "The pipeline and map disagree on the recommended count.");
        if (ground && (ground.low > ground.high || record.chargingSpace.count !== (ground.low || null) ||
            (assessed && (assessed.stalls !== ground.low || assessed.maximum !== ground.high))))
          throw new LayoutReadbackError("supported count", "The supported pipeline count disagrees with the evidence.");
        if (system.some(l => l.stalls !== l.parts.reduce((n,p) => n+p.stalls,0)))
          throw new LayoutReadbackError("component total", "The component areas and total disagree.");
        const filed = file.sites[site.id];
        if (!ground && filed?.parcelCases?.length && !site.zones.some(z => z.edited || z.useRight?.status === "unavailable") &&
            !await filedCasesMatch(filed, layouts))
          throw new LayoutReadbackError("filed case fit", "The pipeline does not match its filed parcel layouts.");
        const blocked=layout=>file.routeTrials?.[site.id]?.some(r=>
          r.mixId===layout.mixId && r.status==="conflict" && r.frameId===filed?.image?.id && r.revision===filed?.revision);
        const working=record.charging?.workingLayout;
        if (working && blocked(working) && (working.status==="priced" || working.baseCost!=null || working.higherCost!=null))
          throw new LayoutReadbackError("pricing and geometry","A blocked approach still carries a working price.");
        const priced=record.charging?.preliminary;
        if (priced?.layouts?.some(blocked))
          throw new LayoutReadbackError("pricing and geometry","A blocked approach still carries a preliminary price.");
        if (system.length && priced && "layouts" in priced) {
          if (!await pricingMatchesGeometry(record))
            throw new LayoutReadbackError("pricing and geometry", "The charging explanation and parcel geometries disagree.");
          const rate=priced.layouts[0].base.sessions/priced.layouts[0].stalls;
          if (priced.layouts.some(l=>Math.abs(l.base.sessions/l.stalls-rate)>1e-6))
            throw new LayoutReadbackError("utilization", "Utilization differs between the assessed combinations.");
        }
      }
      console.log("Published layout readback:",recommendations,"system combinations across",assessedSites,"mapped assessments;",activeAssessed,"of",activeSites,"mapped active records with source outlines.");
      if (studies.size) {
        const rows=[...studies.values()];
        console.log("Published area alternatives:",rows.reduce((n,r)=>n+r.count,0),"checked,",rows.reduce((n,r)=>n+r.priced,0),"priced.");
      }
      return sites.length;
    }
    if (attempt === 3) {
      const category = failures.size === 1 ? [...failures][0] : "multiple filed checks";
      throw new LayoutReadbackError(category, "Production assessment or aerial readback unresolved for " + unresolved.length + " of " + sites.length + " records.");
    }
    remaining = unresolved;
  }
}

async function verifyPublishedLayouts() {
  const file = JSON.parse(await readFile("data/generated/space-layouts.json", "utf8"));
  const selection = JSON.parse(await readFile("data/generated/selection-inputs.json", "utf8"));
  const count = await verifySpaceLayouts(process.env.E2E_BASE_URL || "https://distributedsites.com", file, { username: process.env.E2E_USERNAME, password: process.env.E2E_PASSWORD }, selection);
  const message = "Verified " + count + " signed-in site assessments and their filed aerial images.";
  console.log(message);
  await writeFile(".space-layouts-readback", message + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === "--failure-summary") {
    console.log("Layout readback failed (" + publicFailureLabel(process.argv[3]) + ").");
  } else {
    try {
      await verifyPublishedLayouts();
    } catch (error) {
      process.exitCode = error instanceof LayoutReadbackError ? error.exitCode : 1;
      console.error("Layout readback failed (" + publicFailureLabel(String(process.exitCode)) + ").");
    }
  }
}
