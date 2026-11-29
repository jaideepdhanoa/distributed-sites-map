import assert from "node:assert/strict";
import test from "node:test";
import { acquisitionOffer, purchaseTermsAtUtility, workbookOfferRows, offerPointAtUtility, utilityBudgetAtPrice } from "../../lib/charging/acquisitionOffer";
import { screenLedger, higherUpgradeCase, type LedgerBasis } from "../../lib/charging/screenLedger";
import { compareUtility, defaultUtilityTrial, legacyUtilityRates, priceLayout, utilityLayouts, utilityEvidence } from "../../lib/charging/utility";
import type { PreliminaryCost } from "../../lib/charging/preliminary";
import type { DealProps } from "../../lib/types";

const grid = utilityEvidence({} as DealProps);
const ask = 2_000_000;
const ledger: LedgerBasis = {
  terms:"purchase", condition:"Four marked spaces", space:"Parking", priceBasis:"Property asking price", cashBasis:"None",
  inputs:{price:ask, years:10, rate:0, closing:10, tax:2, upgrade:1_000_000, benchmark:40_000, referenceYears:10,
    referenceStalls:4, volume:100, stalls:4, perPost:8, ports:2, unitBuild:0, conversion:0, displaced:0,
    postCost:0, fixed:0, insurance:0, perCharger:0, cash:0}
};

function estimate(requiredPrice: number) {
  // Set the target to exactly what the full ledger reports for this offer and this layout.
  const basis = {...ledger,proxy:screenLedger(ledger,{price:requiredPrice}).perCharge!};
  const layout = {stalls:4, condition:basis.condition, mixId:"parking", ledger:basis,
    base:screenLedger(basis), downside:higherUpgradeCase(basis)};
  return {layouts:[layout]} as unknown as PreliminaryCost;
}

function priced(requiredPrice: number) {
  return compareUtility(utilityLayouts(estimate(requiredPrice)), grid).rows[0];
}

test("purchase and utility trade at their own carrying costs on the same layout", () => {
  const row = priced(ask * 0.7);
  const point = offerPointAtUtility(row, row.central)!;
  assert.ok(Math.abs(point.ceiling - 1_400_000) < 1e-7);
  const offer = acquisitionOffer([row],ask)!;
  assert.equal(offer.tier,"negotiated");
  assert.ok(Math.abs(offer.discount! - 0.30) < 1e-12);
  const atLowerUtility = offerPointAtUtility(row,row.low)!;
  assert.ok(Math.abs(atLowerUtility.ceiling - (point.ceiling + (row.central-row.low)*0.12/0.11)) < 1e-7);
  assert.ok(Math.abs(utilityBudgetAtPrice(row,atLowerUtility.ceiling)! - row.low) < 1e-7);
  assert.equal(offerPointAtUtility(row, -1),null);
  assert.equal(offerPointAtUtility({...row,layout:{...row.layout,purchaseFactor:undefined}},row.central),null);
});

test("35% qualifies inclusively, and a further reduction needs the layout's own lower utility estimate", () => {
  assert.equal(acquisitionOffer([priced(1_300_000)],ask)?.tier,"negotiated");
  const combined = acquisitionOffer([priced(1_299_999.99)],ask)!;
  assert.equal(combined.tier,"lower-utility");
  assert.ok(combined.offer! > combined.central.ceiling && combined.offer! === combined.low!.ceiling);
  assert.equal(acquisitionOffer(workbookOfferRows(estimate(1_300_000)),ask)?.tier,"negotiated");
  assert.equal(acquisitionOffer(workbookOfferRows(estimate(1_299_999.99)),ask),undefined);
  assert.equal(acquisitionOffer([priced(0)],ask),undefined);
});

test("drawn purchase layouts keep at-ask priority; modeled terms alone never create a negotiated entry", () => {
  const good = priced(2_500_000);
  const bigger = priced(1_700_000);
  const winner = acquisitionOffer([{...bigger, layout:{...bigger.layout,stalls:8}},good],ask)!;
  assert.equal(winner.tier,"at-ask");
  assert.equal(winner.stalls,4);
  assert.equal(winner.offer,ask);
  assert.equal(acquisitionOffer([good],null)?.offer,null);
  assert.equal(acquisitionOffer([bigger],null),undefined);
  assert.equal(acquisitionOffer([good],ask * 1.5),undefined);
  for (const patch of [{stalls:3},{terms:"lease" as const},{drawn:false},{assumed:true}]) {
    assert.equal(acquisitionOffer([{...good, layout:{...good.layout,...patch}}],ask),undefined);
  }
});

test("offer explanation uses one layout and utility budget at both purchase prices", () => {
  const row = priced(1_299_999.99);
  const offer = acquisitionOffer([row],ask)!;
  const terms = purchaseTermsAtUtility(row,offer.low!.upgrade,ask)!;
  assert.equal(terms.atAsk.atAsk,offer.low!.atAsk);
  assert.equal(terms.offerPrice,Math.floor(offer.offer!));
  assert.ok(terms.atOffer!.atAsk<=row.layout.target!);
  assert.equal(terms.atOffer!.upgrade,terms.atAsk.upgrade);
});


test("whole-dollar ceilings preserve exact parity and round a genuinely fractional offer down", () => {
  const base = priced(ask);
  const row = {...base, annualBeforeUtility:490_000,
    layout:{...base.layout, price:2_000_000, sessions:25_000, target:20, purchaseFactor:0.1, annualFactor:0.1}};
  const utility = 500_000;
  const exact = purchaseTermsAtUtility(row, utility, 2_000_000)!;
  assert.equal(exact.offerPrice, 1_600_000);
  assert.equal(exact.atOffer?.atAsk, 20);
  assert.equal(utilityBudgetAtPrice(row, 1_600_000), 500_000);
  const fractional = {...row, annualBeforeUtility:490_000.025};
  assert.equal(purchaseTermsAtUtility(fractional, utility, 2_000_000)?.offerPrice, 1_599_999);
  assert.ok(offerPointAtUtility(fractional,utility,1_600_000)!.atAsk > 20);
  assert.equal(Math.floor(utilityBudgetAtPrice(fractional,1_600_000)!), 499_999);
});

test("a saved utility layout before purchase factors retains the current layout's cost at unchanged terms", () => {
  const [current] = utilityLayouts(estimate(ask));
  const {purchaseFactor, ...savedLayout} = current;
  assert.ok(purchaseFactor > 0);
  const saved = priceLayout(savedLayout, grid, defaultUtilityTrial, legacyUtilityRates);
  const row = priceLayout(current, grid, defaultUtilityTrial);
  // The synthetic screen carries the purchase at 11% and the upgrade at 12%.
  // (2_000_000 * 0.11 + 1_000_000 * 0.12) / 4_000 completed charges = 85.
  assert.equal(saved.priceCentral, 85);
  assert.equal(row.priceCentral, 85);
  assert.equal(offerPointAtUtility(row, row.central, ask)?.atAsk, 85);
  assert.equal(offerPointAtUtility(saved, saved.central, ask), null);
});
