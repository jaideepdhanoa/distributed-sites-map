import assert from "node:assert/strict";
import test from "node:test";
import { existingReferralMatches, manualReferral } from "../../lib/acquisition/manualReferral";
import { locationInputs, type LocationObservation } from "../../lib/acquisition/location";
import { listingStreetAddress, sourceStreetAddresses } from "../../lib/acquisition/sourceStreetAddresses";
import type { AcquisitionSite } from "../../lib/acquisition/serverTypes";

const street = "100 Example Ave";
const address = street+", Test City, NV 89000";
const second = "200 Test Rd, Sample Town, AZ";
const slug = "100-Example-Ave-Test-City-NV-89000";
const portal = "https://www.loopnet.com/Listing/"+slug+"/1/";
const blank = { name:"", address:"", market:"", uses:"", sourceUrl:"", notes:"", fact:"", reading:"" };

test("eligible portal paths supply the street, municipality, state and any postal code actually present",()=>{
  for (const value of [
    portal+"?utm_source=sample",
    "https://www.zillow.com/homedetails/"+slug+"/1_zpid/",
    "https://www.crexi.com/properties/1/nevada-"+slug,
    "https://www.redfin.com/NV/Test-City/100-Example-Ave-89000/home/1",
    "https://www.realtor.com/realestateandhomes-detail/100-Example-Ave_Test-City_NV_89000_M1-1",
    "https://www.google.com/maps/place/100+Example+Ave,+Test+City,+NV+89000,+USA/@36,-115,14z",
    "https://maps.google.com/?q="+encodeURIComponent(address),
    "https://www.google.com/maps/search/?api=1&query="+encodeURIComponent(address),
  ]) assert.equal(listingStreetAddress(value),address,value);
  assert.equal(listingStreetAddress("https://www.loopnet.com/Listing/100-Example-Ave-Test-City-NV/1/"),street+", Test City, NV");
});

test("opaque, credentialled, tracking redirect, camera, incomplete and ambiguous URLs remain unresolved",()=>{
  const rejected = [
    "https://maps.app.goo.gl/example", "https://maps.google.com/?q=36,-115",
    "https://www.google.com/maps/place/Example+Warehouse/@36,-115,14z",
    "https://www.google.com/maps/@36,-115,14z",
    "https://listing.example/Listing/"+slug+"/1/",
    "https://www.loopnet.com.example/Listing/"+slug+"/1/",
    "https://viewer@www.loopnet.com/Listing/"+slug+"/1/", portal+"?token=private",
    "https://www.loopnet.com:3000/Listing/"+slug+"/1/", portal+"#private",
    "https://www.loopnet.com/Listing/100-Example-Ave-NV/1/",
    "https://www.loopnet.com/Listing/100-Example-Ave-Test-City-XX/1/",
    "https://www.loopnet.com/Listing/100-Example-Ave-First-St-Test-City-NV/1/",
    "https://www.crexi.com/properties/1/nevada-100-example-ave",
    "https://www.crexi.com/properties/1/california-"+slug,
    "https://www.crexi.com/properties/1/warehouse-for-sale-"+slug,
    "https://www.loopnet.com/Listing/100-%FF-Ave-Test-City-NV/1/",
    "https://www.google.com/maps/search/?query="+encodeURIComponent(address)+"&query="+encodeURIComponent(second),
  ];
  for (const value of rejected) assert.equal(listingStreetAddress(value),null,value);
});

test("reviewed records expose candidates from property-labelled data, without scanning correspondence for street addresses",()=>{
  assert.deepEqual(sourceStreetAddresses({facts:{"Street address":street,"City":"Test City","State":"NV","Postal code":"89000"}}),[address]);
  assert.deepEqual(sourceStreetAddresses({sourceUrl:"https://app.asana.com/0/example",sourceText:"Property address:\n"+address+"\nOwner mailing address: "+second,facts:{}}),[address]);
  assert.deepEqual(sourceStreetAddresses({sourceUrl:"https://docs.google.com/spreadsheets/d/example",facts:{"Address / Site Name":"Example warehouse","Listing URL":portal,"Broker address":second}}),[address]);
  assert.deepEqual(sourceStreetAddresses({sourceUrl:"https://mail.google.com/mail/u/0/#all/example",sourceText:"Offered address: "+address,facts:{"Property reference":"example reference"}}),[address]);
  assert.deepEqual(sourceStreetAddresses({siteName:address,sourceText:"Property listing: "+portal,facts:{}}),[address]);
  assert.deepEqual(sourceStreetAddresses({sourceText:"My mailing address is "+address+"\nCall me at the office\n"+second,facts:{"Contact address":address}}),[]);
  assert.deepEqual(sourceStreetAddresses({sourceText:"Property address: "+second,facts:{"Listing link":portal}}).sort(),[address,second]);
});

test("manual intake keeps the URL, labels its address, respects a supplied correction and suggests a known address",()=>{
  const record = manualReferral({...blank,name:portal});
  assert.equal(record.address,address);
  assert.equal(record.recordKind,"lead");
  assert.equal(record.siteName,address);
  assert.equal(record.sourceUrl,portal);
  assert.match(record.facts["Address evidence"],/written in the submitted/);
  const explicit = manualReferral({...blank,address:second,sourceUrl:portal});
  assert.equal(explicit.address,second);
  assert.equal(explicit.facts["Address evidence"],undefined);
  const known = {id:"example",name:"Example site",recordKind:"lead",address,market:"Unassigned",sources:[]} as AcquisitionSite;
  assert.deepEqual(existingReferralMatches([known],portal,"","","").map(row=>row.reason),["Same address"]);
  const opaque = manualReferral({...blank,name:"https://www.crexi.com/properties/1/site-opportunity"});
  assert.equal(opaque.recordKind,"unresolved");
  assert.equal(opaque.address,undefined);
});

test("the research dossier recovers accepted private source addresses on read and preserves dated originals",()=>{
  const row:LocationObservation = {sourceSystem:"asana",recordKind:"unresolved",market:"Unassigned",sourceUrl:"https://app.asana.com/0/example",
    sourceText:"Property listing: "+portal,address:null,facts:{},observedAt:"2030-01-02",sourceUpdatedAt:"2030-01-01"};
  const raw = JSON.stringify(row);
  const located = locationInputs([row]);
  assert.equal(located.dossier.status,"available");
  assert.equal(located.dossier.address,address);
  assert.deepEqual(located.dossier.source,{label:"Asana referral",url:row.sourceUrl,observedAt:row.sourceUpdatedAt});
  assert.equal(located.query?.street,street);
  assert.equal(JSON.stringify(row),raw);
  const conflict = locationInputs([row,{...row,sourceSystem:"gmail",sourceText:"Offered address: "+second}]);
  assert.equal(conflict.dossier.conflictingSources,true);
  assert.equal(conflict.query,null);
  for (const candidate of [{...row,recordKind:"example" as const},{...row,sourceText:"Property listing: https://maps.app.goo.gl/example"}]) {
    const result=locationInputs([candidate]);
    assert.equal(result.query,null);
    assert.equal(result.dossier.status,"no-address");
  }
});
