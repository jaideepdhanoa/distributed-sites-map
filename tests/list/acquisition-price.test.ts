import assert from "node:assert/strict";
import test from "node:test";
import { distributedOffer } from "../../lib/acquisition/propertyOffers";
import { acquisitionPrice, askingView } from "../../lib/selection/acquisitionPrice";
import { preliminaryCost } from "../../lib/charging/preliminary";
import { initialCase } from "../../lib/charging/model";
import { sourceRevision } from "../../lib/charging/source";
import { sampleTerms } from "../fixtures/sample-terms.mjs";
import { inRange, summaryOf } from "../../lib/keyNumbers";
import type { DealProps } from "../../lib/types";
import type { PurchaseAssumptions } from "../../lib/purchaseReview";

const url = "https://example.org/offer";
const assumptions = {horizon:10,demand:10,capital:0.1,closing:0.02,
  charging:{charges:100000,perPost:2,ports:2,unitBuild:10000,upgrade:50000,attendant:10000,
    fixed:1000,insurance:1000,perCharger:100,tax:0.01}} as PurchaseAssumptions;
const input = (label:string,value:number) => ({kind:"Price",label,value,validation:"Verify the offered parcel.",source:url});
const site = (planningInputs:ReturnType<typeof input>[] = []) => ({
  kind:"pipeline",stage:"Desk screen",asking_price:null,
  opportunityReview:{primary:{route:"Site lead",disposition:"Investigate"},planningInputs},
  chargingSpace:{count:4,layouts:[{stalls:4,condition:"Parking",mixId:"parking"}]},
}) as unknown as DealProps;

test("dated terms control draft inputs and invalidate a saved purchase when rights change at the same amount", () => {
  const quote = { ...site(), asking_price: sampleTerms(true).asking_price!, asking_price_as_of: "2026-03-03",
    asking_price_scope: "property" as const, asking_price_source: "Reviewed offer",
    selectionResearch: { quote: null, scope: "Unknown", reviewedOn: "2026-02-01" } as DealProps["selectionResearch"] };
  assert.equal(askingView(quote).comparable, quote.asking_price);
  assert.equal(initialCase(quote).values.ask, quote.asking_price);
  assert.ok("layouts" in preliminaryCost(quote, assumptions));
  assert.notEqual(sourceRevision(quote), sourceRevision({ ...quote, asking_price_as_of: "2026-03-04" }));
  for (const asking_price_scope of ["leasehold", "business_only", "restricted", "package"] as const) {
    const limited = { ...quote, asking_price_scope };
    assert.equal(askingView(limited).comparable, null);
    assert.equal(initialCase(limited).values.ask, null);
    assert.ok("reason" in preliminaryCost(limited, assumptions));
    assert.notEqual(sourceRevision(quote), sourceRevision(limited));
  }
  assert.equal(askingView({ ...quote, listing_removed: true }).comparable, null);
});

test("a broker quote supplies the list, comparable ask, model, and editable ledger", () => {
  const d = site([input("Broker flyer for example shop",400000)]);
  const view = askingView(d);
  assert.equal(view.comparable,400000);
  assert.equal(view.url,url);
  assert.match(view.text,/400,000.*Broker flyer/);
  assert.equal(summaryOf([d]).medianAsking,400000);
  const estimate = preliminaryCost(d,assumptions);
  assert.ok("layouts" in estimate);
  const draft = initialCase(d,estimate.layouts[0]);
  assert.equal(draft.values.ask,view.comparable);
  assert.equal(draft.evidence.ask?.url,url);
  assert.equal(draft.evidence.ask?.source,estimate.priceBasis);
});

test("historical sales, removed offers and allocations do not enter asking-price comparisons", () => {
  const past = site([input("Recorded sale proxy",300000)]);
  const watch = {...site(), asking_price:420000,listing_removed:true};
  const allocation = site([input("Illustrative allocation",100000),input("Full package price",200000)]);
  for (const d of [past,watch,allocation]) {
    assert.equal(initialCase(d).values.ask,null);
    assert.equal(acquisitionPrice(d).comparable,null);
    assert.equal(inRange(d,{askMin:1,askMax:null,acMin:null,acMax:null,paMin:null,paMax:null,olMin:null,olMax:null}),false);
  }
  assert.equal(summaryOf([past,watch,allocation]).withAsking,0);
  assert.match(askingView(past).text,/Current ask unknown.*Last sale.*300,000/);
  assert.match(askingView(watch).text,/Last advertised/);
  const target={siteId:"sample-distributed",name:"Sample map listing",market:"Example",address:"Example Yard",
    version:1,universeId:null,latitude:null,longitude:null};
  const listing={...watch,deal_id:target.siteId};
  const offer=distributedOffer(target,listing,null);
  assert.match(offer.terms[0].source,/Last advertised/);
  assert.deepEqual(distributedOffer({...target,siteId:"independent-parcel"},listing,null).terms,[]);
  assert.equal(offer.charging,undefined);
  const mirrored = {...allocation, asking_price:100000, selectionResearch:{
    quote:100000,basis:"Workbook asking price",scope:"Workbook reports real estate included",source:url,
  } as DealProps["selectionResearch"]};
  assert.equal(acquisitionPrice(mirrored).conflict,false);
  assert.equal(acquisitionPrice(mirrored).primary?.value,200000);
  assert.equal(acquisitionPrice(mirrored).comparable,null);
  const preliminary = preliminaryCost(allocation,assumptions);
  assert.ok("layouts" in preliminary);
  assert.equal(preliminary.price,100000);
  const view=askingView({...allocation,charging:{preliminary} as DealProps["charging"]});
  assert.match(view.text,/200,000.*Package price.*Model uses \$100,000/);
  const fullPackage = preliminary.layouts.findIndex(layout => layout.ledger.inputs.price === 200000);
  assert.ok(fullPackage > 0);
  const chosen = {...allocation,charging:{preliminary,utility:{key:String(fullPackage)}} as DealProps["charging"]};
  assert.doesNotMatch(askingView(chosen).text,/Model uses \$100,000/);
  assert.equal(initialCase(chosen).values.ask,200000);
  assert.match(askingView({...allocation, listing_removed:true}).text,/Last advertised/);
});

test("disputed positive asking prices remain visible with both amounts and no single current ask", () => {
  const d = {...site(),asking_price:400000,selectionResearch:{scope:"Property",basis:"Public whole-property ask",
    quote:450000,source:url,reviewedOn:"2026-01-01"} as DealProps["selectionResearch"]};
  assert.match(askingView(d).text,/450,000.*400,000.*Conflicting/);
  assert.equal(askingView(d).comparable,null);
  assert.equal(askingView({...d,asking_price:450000}).comparable,450000);
});


test("a business-only figure cannot undercut the reviewed acquisition terms", () => {
  const d = {...site([input("Indicated land and business package",400000)]), asking_price:200000,
    selectionResearch:{scope:"Workbook offering; verify conveyed rights",basis:"Workbook asking price",quote:200000} as DealProps["selectionResearch"]};
  assert.equal(acquisitionPrice(d).conflict,true);
  const preliminary=preliminaryCost(d,assumptions);
  assert.ok("layouts" in preliminary);
  assert.ok(preliminary.layouts.every(l => l.ledger.inputs.price === 400000));
  assert.match(preliminary.layouts[0].ledger.validation!,/Only the reviewed purchase terms/);
  const priced={...d,charging:{preliminary} as DealProps["charging"]};
  assert.equal(initialCase(priced).values.ask,400000);
  assert.match(askingView(priced).text,/400,000.*200,000.*Model uses \$400,000/);
});
