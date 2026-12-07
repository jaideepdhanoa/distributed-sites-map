import assert from "node:assert/strict";
import test from "node:test";
import { depotEvidenceChecks } from "../../lib/acquisition/depotEvidenceChecks";
import type { DepotDocumentPage, DepotDocumentView, DepotRegion } from "../../lib/acquisition/depotDocuments";

const fixture:DepotDocumentView={id:"example-flyer",siteId:"example-offer",resultId:"example-result",title:"Fictional depot particulars",
  origin:"source",matchBasis:"Example premises match",status:"extracted",reason:null,sourceDate:null,sourceHref:null,documentHref:null,
  premises:"Example unit",sourceLabel:"Fictional source",revision:"example-revision",rightsBasis:"Synthetic test",pages:[]};
function page(number:number, ...texts:string[]):DepotDocumentPage {
  return {page:number,width:100,height:100,source:"text",match:"matched",imageHref:null,
    regions:texts.map((text):DepotRegion=>({text,kind:"plan",box:[0,0,0.5,0.5]}))};
}

test("separates advertised, marked parking and loading on the same offer and links the actual passages",()=>{
  const doc={...fixture,pages:[page(1,"Parking for 24 vehicles inside and outside."),page(3,"Parking schedule",
    "REGULAR PARKING: 18","Accessible spaces: 2","3 loading spaces","3 loading spaces","5 loading dock doors")]};
  const checks=depotEvidenceChecks(doc);
  assert.equal(checks[0].title,"Reported parking");
  const layout=checks[1];
  assert.match(layout.detail,/18 regular \+ 2 accessible = 20 labeled parking spaces/);
  assert.match(layout.detail,/separately lists 3 loading positions/);
  assert.match(layout.detail,/sum to 23 positions/);
  assert.match(layout.detail,/parking count of 24/);
  for(const ref of layout.passages) {
    assert.equal(ref.label,doc.pages.find(p=>p.page===ref.page)!.regions[ref.region].text);
  }
  assert.ok(layout.passages.some(p=>p.page===1 && p.region===0));
  assert.ok(!layout.passages.some(p=>p.page===3 && p.region===5));
});

test("withholds totals for conflicting, overlapping, restricted or alternative schedule scopes",()=>{
  for(const extra of ["Standard spaces: 13","Accessible spaces: 2 including regular spaces","Lot 2 separately leased",
    "Proposed layout","Parking by suite","Lot 1 and Lot 2"]) {
    const result=depotEvidenceChecks({...fixture,pages:[page(2,"Parking schedule","12 regular spaces","2 accessible spaces","1 loading space",extra)]});
    const layout=result.find(c=>c.title.includes("classifications"))!;
    assert.ok(layout);
    assert.doesNotMatch(layout.detail,/labeled parking spaces|sum to/);
  }
  const separate=depotEvidenceChecks({...fixture,pages:[page(2,"12 regular spaces"),page(3,"2 accessible spaces")]});
  assert.equal(separate.length,2);
  assert.ok(separate.every(c=>!c.detail.includes("labeled parking spaces")));
});

test("preserves conflicting source claims and does not turn a rate or a dock count into parking",()=>{
  const doc={...fixture,pages:[page(1,"Up to 29 parking spaces across both yards","Parking for 21 vehicles",
    "Parking: 4 per 1,000 square feet", "Parking schedule","5 loading dock doors","1 regular space","2 accessible spaces")]};
  const [claim,layout]=depotEvidenceChecks(doc);
  assert.equal(claim.passages.length,2);
  assert.match(claim.passages[0].label,/Up to/);
  assert.doesNotMatch(layout.detail,/parking count of|loading positions/);
  const loading=depotEvidenceChecks({...fixture,pages:[page(1,"Parking schedule","5 loading dock doors")]});
  assert.deepEqual(loading,[]);
});

test("separates equipment ratings and stated spare capacity without certifying a charging allowance",()=>{
  const a=depotEvidenceChecks({...fixture,pages:[page(1,"Main breaker rated 240 A. Spare capacity TBD.")]});
  assert.match(a[0].detail,/dated load measurement/);
  const b=depotEvidenceChecks({...fixture,pages:[page(1,"Main breaker rated 240 A.","Available capacity: 12 kW.")]});
  assert.match(b[0].detail,/source-reported/);
  assert.deepEqual(b[0].passages.map(r=>r.region),[0,1]);
  const exclusions=depotEvidenceChecks({...fixture,pages:[page(2,"Suite C is excluded from this offer.","Parking reserved for tenant deliveries.")]});
  assert.equal(exclusions.length,1);
  assert.equal(exclusions[0].title,"Limits on the offered area");
  assert.equal(exclusions[0].passages.length,2);
});

test("ignores unresolved, withdrawn, expired and inaccessible evidence",()=>{
  const matched=page(1,"Parking for 12 cars"), unmatched={...page(8,"Parking for 22 cars"),match:"unresolved" as const};
  const doc={...fixture,pages:[matched,unmatched]};
  assert.equal(depotEvidenceChecks(doc)[0].passages.length,1);
  for(const status of ["queued","revoked","unavailable"] as const) assert.deepEqual(depotEvidenceChecks({...doc,status}),[]);
  assert.deepEqual(depotEvidenceChecks({...doc,resultId:null}),[]);
  assert.deepEqual(depotEvidenceChecks({...doc,rightsBasis:null}),[]);
  assert.deepEqual(depotEvidenceChecks({...doc,pages:[unmatched]}),[]);
});

test("ties physical access and service checks to the applicable passages without inferring bay or stall capacity",()=>{
  const doc={...fixture,pages:[page(3,"The plan labels a reciprocal access easement.",
    "Two grade doors and one grade-level roll-up door are shown.","Office entry door."),
    {...page(4,"A vehicular easement and a drive-in door."),match:"unresolved" as const}]};
  const checks=depotEvidenceChecks(doc);
  assert.deepEqual(checks.map(c=>c.title),["Access easement and circulation","Service doors and bay fit"]);
  assert.deepEqual(checks.map(c=>c.passages.map(p=>[p.page,p.region])),[[[3,0]],[[3,1]]]);
  assert.deepEqual(depotEvidenceChecks({...doc,rightsBasis:null}),[]);
});

test("flags documented disagreement about a lot offer with page-specific citations",()=>{
  const doc={...fixture,pages:[page(2,"The plan marks a single lot available and the remainder leased.",
    "The schedule conflicts with the depicted lot boundary.") ]};
  const checks=depotEvidenceChecks(doc);
  assert.equal(checks.length,1);
  assert.equal(checks[0].title,"Offered premises on page 2");
  assert.deepEqual(checks[0].passages.map(p=>p.region),[0,1]);
  assert.deepEqual(depotEvidenceChecks({...fixture,pages:[page(1,"Suite 3 available."),
    page(2,"Reports disagree about the service rating.")]}),[]);
});
