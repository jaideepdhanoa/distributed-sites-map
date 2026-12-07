import assert from "node:assert/strict";
import test from "node:test";
import { existingReferralMatches, manualReferral } from "../../lib/acquisition/manualReferral";
import { manualBody } from "../../lib/acquisition/serverInput";
import type { AcquisitionSite, AcquisitionSource } from "../../lib/acquisition/serverTypes";

const blank = { name:"", address:"", market:"", sourceUrl:"", notes:"", fact:"", reading:"", uses:"" };
const link = "https://example.org/listings/123";
function property(extra: Partial<AcquisitionSite> = {}): AcquisitionSite {
  return {
    id:"synthetic", name:"Listing from example.org", recordKind:"unresolved", address:null, market:"Unassigned",
    uses:[], sources:[], history:[], version:1, decision:null, nextStep:null, dueDate:null, owner:null, reason:null,
    sourceStatus:null, sourceLifecycle:"unknown", createdAt:"2030-01-01",updatedAt:"2030-01-01",...extra
  };
}
function receipt(record: ReturnType<typeof manualReferral>) {
  return {record:{...record,sourceKey:"unit",revision:"unit",observedAt:"2030-01-01T00:00:00Z"}};
}

test("an HTTPS listing alone is saved as an unidentified private source with no invented address",()=>{
  const original=manualReferral({...blank,name:link});
  assert.equal(original.recordKind,"unresolved");
  assert.equal(original.siteName,"Listing from example.org");
  assert.equal(original.sourceUrl,link);
  assert.equal(original.address,undefined);
  assert.equal(original.market,"Unassigned");
  assert.equal(original.sourceText,"");
  const body=manualBody.parse(receipt(original));
  assert.equal(body.record.visibility,"restricted");
  assert.deepEqual(manualReferral({...blank,sourceUrl:link}),original);
  for(const bad of ["http://example.org","javascript:alert(1)","https://username@example.org","https:example.org","//example.org","https://example.org/a b"]) {
    assert.throws(()=>manualReferral({...blank,name:bad}),/complete HTTPS/);
  }
  assert.throws(()=>manualReferral({...blank,name:link,sourceUrl:link+"#other"}),/one listing/);
  assert.throws(()=>manualReferral({...blank,address:link}),/street address/);
  assert.throws(()=>manualReferral(blank),/Enter a street/);
});

test("a submitted street address can start research; unverified names and general notes cannot",()=>{
  const address="104 Example Avenue";
  assert.equal(manualReferral({...blank,name:address}).address,address);
  assert.equal(manualReferral({...blank,address:"日本橋テスト通り1-2-3"}).address,"日本橋テスト通り1-2-3");
  assert.equal(manualReferral({...blank,name:"Example Wash"}).address,undefined);
  const known=manualReferral({...blank,address,sourceUrl:link,uses:"Employee parking, Service center"});
  assert.equal(known.recordKind,"lead");
  assert.deepEqual(known.uses,["Employee parking","Service center"]);
  assert.equal(manualBody.safeParse(receipt(known)).success,true);
  const pending=property();
  assert.equal(manualReferral({...blank,notes:"Owner supplied no street address"},pending).recordKind,"unresolved");
  assert.equal(manualReferral({...blank,address,market:"Example Market"},pending).siteName,address);
  assert.equal(manualReferral({...blank,address,market:"Example Market"},pending).recordKind,"lead");
  assert.equal(manualReferral({...blank,notes:"Dated photo"},property({recordKind:"lead",name:"Known site",address})).siteName,"Known site");
  assert.throws(()=>manualReferral(blank,pending),/Add an evidence/);
});

test("current source URLs and known addresses offer possible existing records without joining them",()=>{
  const original = manualBody.parse(receipt(manualReferral({...blank,name:link}))).record;
  const source:AcquisitionSource = {...original,sourceUrl:link,address:null,actor:"reviewer",siteVersion:1,sourceUpdatedAt:null,isCurrent:true};
  const actual=property({id:"first",sources:[source]});
  const old=property({id:"older",sources:[{...source,isCurrent:false}]});
  const example=property({id:"example",recordKind:"example",sources:[source]});
  const other=property({id:"other",name:"Example Depot",market:"Example Market",address:"1 Example Road"});
  const all=[actual,old,example,other];
  assert.deepEqual(existingReferralMatches(all,link,"","","").map(r=>r.site.id),["first"]);
  assert.deepEqual(existingReferralMatches(all,"","1 Example Road","Different market",""),[]);
  assert.deepEqual(existingReferralMatches(all,"","1 example ROAD","Example Market","").map(r=>r.site.id),["other"]);
  assert.deepEqual(existingReferralMatches(all,"Example Depot","","",""),[]);
});

test("explicit map pins are identified locations while short links and map-camera URLs await review",()=>{
  const explicit=manualReferral({...blank,name:"https://www.google.com/maps/search/?api=1&query=36.1,-115.1"});
  assert.equal(explicit.recordKind,"lead");
  assert.equal(explicit.siteName,"Map pin · 36.1, -115.1");
  assert.equal(explicit.address,undefined);
  assert.equal(manualReferral({...blank,name:"https://www.google.com/maps/@36.1,-115.1,18z"}).recordKind,"unresolved");
  assert.equal(manualReferral({...blank,name:"https://maps.app.goo.gl/example"}).recordKind,"unresolved");
});

test("a flyer can start a private referral or accompany the distinct listing and its observed facts",()=>{
  const flyer="https://example.org/original.pdf";
  const sourced=manualReferral({...blank,sourceUrl:link,documentUrl:flyer,fact:"Unit",reading:"A"});
  assert.equal(sourced.sourceUrl,link);
  assert.deepEqual(sourced.facts,{"Flyer / Links":flyer,Unit:"A"});
  const only=manualBody.parse(receipt(manualReferral({...blank,documentUrl:flyer}))).record;
  assert.equal(only.recordKind,"unresolved");
  assert.equal(only.visibility,"restricted");
  assert.equal(only.sourceUrl,flyer);
  assert.deepEqual(only.facts,{"Flyer / Links":flyer});
  assert.throws(()=>manualReferral({...blank,documentUrl:"https://user:password@example.org/a.pdf"}),/complete HTTPS/);
  assert.throws(()=>manualReferral({...blank,documentUrl:flyer,fact:"Flyer / Links",reading:link}),/different fact name/);
});
