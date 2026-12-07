import test from "node:test";
import assert from "node:assert/strict";
import { compareAttention, matchingOption, reviewAtStage, parseOpportunities, type Opportunity } from "../../lib/selection/opportunity";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";

const offer: Opportunity = {route:"Operating acquisition", disposition:"Shortlist", rank:2, rationale:"A release is possible.",
  next:"Measure the turning aisle.", reviewedOn:"2026-01-01", owner:null, revisitOn:null,
  evidence:"https://example.org/record", offering:null};
const entry = {name:"Example premises", primary:offer, alternatives:[]};
const file = {version:1, register:null, sites:{"PIPE-LAS-9001":entry}};
test("shared drawing assumptions have their own order and can retain an unknown upper utility budget", () => {
  const workingLayout = {mixId:"filed-abc-def", stalls:4, price:500, baseUtility:20, higherUtility:null,
    retainedCash:-10, conversionCost:0, annualDisplaced:5, condition:"Subject to access",
    source:"https://example.org/drawing", asOf:"2026-01-15", order:1};
  const site = {...entry, workingLayout};
  const parse = (sites:unknown) => parseOpportunities({...file, sites});
  assert.deepEqual(parse({"PIPE-LAS-9001":site}).sites["PIPE-LAS-9001"].workingLayout, workingLayout);
  const other = {...site, primary:{...offer,rank:null}};
  assert.throws(() => parse({"PIPE-LAS-9001":site,"PIPE-PHX-9002":other}), /unique review order/);
  for (const invalid of [{mixId:"4 stalls"}, {price:0}, {conversionCost:-2}, {higherUtility:5},
    {stalls:3.2}, {asOf:"01/15/26"}, {order:0}, {source:"javascript:void(0)"}]) {
    assert.throws(() => parse({"PIPE-LAS-9001":{...site,workingLayout:{...workingLayout,...invalid}}}));
  }
});
test("each reviewed site has a primary opportunity and independently evaluated routes", () => {
  const host = {...offer, route:"Host agreement", disposition:"Conditional", rank:null};
  const primary = {...offer,disposition:"Close offering", rank:null};
  const value = parseOpportunities({...file,sites:{"PIPE-LAS-9001":{...entry,primary,alternatives:[host]}}});
  assert.equal(value.sites["PIPE-LAS-9001"].primary.disposition,"Dropped");
  assert.equal(matchingOption(value.sites["PIPE-LAS-9001"],"",""),undefined);
  assert.equal(value.sites["PIPE-LAS-9001"].alternatives[0].disposition,"Conditional");
  assert.throws(()=>parseOpportunities({...file,sites:{"PIPE-LAS-9001":{...entry,alternatives:[offer]}}}));
  assert.throws(()=>parseOpportunities({...file,sites:{[EXCLUDED_SITE_ID]:entry}}));
  assert.throws(()=>parseOpportunities({...file,sites:{...file.sites,"PIPE-MIA-9002":entry}}));
  assert.throws(()=>parseOpportunities({...file,sites:{"PIPE-LAS-9001":{...entry,primary:{...offer,evidence:"javascript:alert(1)"}}}}));
});
test("previous snapshots with retired visit exports load only the commercial register", () => {
  const published = {
    ...file, fieldVisitSource: {revision:"retired"}, unmatchedFieldVisits: {"PIPE-LAS-9002": {stalls:7}},
    sites: {"PIPE-LAS-9001": {...entry, fieldVisit: {decision:"Visit", cases:[{stalls:7}]}}},
  };
  assert.deepEqual(parseOpportunities(published), parseOpportunities(file));
});
test("prioritize separately ranked acquisition and service options and keep unreviewed leads visible", () => {
  const one={...offer,rank:1}, service:Opportunity={...one,disposition:"Service diligence",route:"Operating lease"};
  const hold:Opportunity={...offer,rank:null,disposition:"Hold"};
  assert.ok(compareAttention(one,offer)<0 && compareAttention(offer,service)<0);
  assert.ok(compareAttention(service,undefined)<0 && compareAttention(undefined,hold)<0);
});

test("an accepted drop updates a pending review without changing the source or alternative", () => {
  const pending = {...entry, primary:{...offer, disposition:"Suggest drop" as const, rank:null}};
  const resolved = reviewAtStage(pending, "Dropped", "No longer for sale");
  assert.equal(resolved?.primary.disposition, "Dropped");
  assert.equal(resolved?.primary.dropReason, "No longer for sale");
  assert.equal(reviewAtStage(pending, "Desk screen"), pending);
  assert.equal(pending.primary.disposition, "Suggest drop");
  const ranked = reviewAtStage(entry, "Dropped", "No longer for sale");
  assert.equal(ranked?.primary.rank, null);
  assert.equal(matchingOption(ranked,"Dropped","","No longer for sale")?.route, offer.route);
  assert.equal(matchingOption(ranked,"Dropped","","Tenant lease"),undefined);
});

test("acquisition shortlist follows available purchase layouts at base depot parity", async () => {
  const {acquisitionReview} = await import("../../lib/selection/acquisitionShortlist");
  type Summary = import("../../lib/charging/summary").ChargingSummary;
  const layout = {stalls:30,mixId:"drawn-yard",base:{perCharge:15},downside:{perCharge:22},
    ledger:{terms:"purchase",proxy:15,validation:"Confirm yard rights"}};
  function site(overrides = {}) {
    return {charging:{preliminary:{layouts:[{...layout,...overrides}]}} as unknown as Summary};
  }
  const pending = {...entry,primary:{...offer,disposition:"Investigate" as const,rank:null}};
  const qualify = acquisitionReview(pending,site());
  assert.equal(qualify?.primary.disposition,"Shortlist");
  assert.equal(qualify?.primary.rank,null);
  assert.equal(qualify?.primary.next,pending.primary.next);
  for (const input of [site({base:{perCharge:15.01}}),site({stalls:3}),site({mixId:undefined}),
    site({ledger:{...layout.ledger,hypothetical:true}}),site({ledger:{...layout.ledger,terms:"lease"}}),
    {...site(),listing_removed:true,pendingDrop:true},{...site(),chargingHold:"Verify current seller availability"},
    {...site(),stage:"Off-market"},{}]) {
    assert.equal(acquisitionReview(qualify,input)?.primary.disposition,"Investigate");
  }
  const flagged = {...site(),pendingDrop:true,pendingDropReason:"Confirm the driveway width."};
  assert.equal(acquisitionReview(pending,flagged)?.primary.disposition,"Shortlist");
  assert.equal(acquisitionReview(pending,flagged)?.shortlistConcern,flagged.pendingDropReason);
  assert.equal(acquisitionReview(pending,site())?.shortlistConcern,undefined);
  const proposed = {...pending,primary:{...pending.primary,disposition:"Suggest drop" as const,dropReason:"Lot too small"}};
  assert.equal(acquisitionReview(proposed,site())?.shortlistConcern,"Lot too small");
  assert.equal(acquisitionReview(proposed,site())?.primary.disposition,"Shortlist");
  assert.equal(acquisitionReview(proposed,site({stalls:2})),proposed);
  assert.equal(acquisitionReview(pending,{...site(),suggested_drop:"Check yard access"})?.shortlistConcern,"Check yard access");
  assert.equal(acquisitionReview(reviewAtStage(pending,"Dropped","Lot too small"),flagged)?.primary.disposition,"Dropped");
  for (const disposition of ["Service diligence","Watch availability","Dropped"] as const) {
    const blocked = {...entry,primary:{...offer,disposition,rank:null}};
    assert.equal(acquisitionReview(blocked,site()),blocked);
  }
  assert.equal(acquisitionReview(pending,site({mixId:undefined,parcel:true,stalls:4}))?.primary.disposition,"Shortlist");
  assert.equal(matchingOption({...pending,alternatives:[offer]},"Shortlist",""),undefined);
});
