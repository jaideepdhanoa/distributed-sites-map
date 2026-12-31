import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { memorySql } from "../helpers/sql";
import { locationInputs, streetQuery, type LocationObservation } from "../../lib/acquisition/location";
import { censusAddressPoint } from "../../lib/acquisition/locationGeocoder";
import { applyDossierLink, applyLinkedPins, portfolioLocations } from "../../lib/acquisition/locationPortfolio";
import { queueLocation, readLocation, runLocationJobs } from "../../lib/acquisition/locationStore";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";

const address = "120 Example Street, Phoenix, AZ 85001";
const where = {latitude:33.4,longitude:-112.1};
const source:LocationObservation = {address,market:"PHX",facts:{},observedAt:"2026-01-01T00:00:00Z",sourceUpdatedAt:null,
  sourceSystem:"asana",sourceUrl:"https://app.asana.com/1/1/project/2/task/33",recordKind:"lead"};
test("a fleet polygon needs one supported market in the visible referral sources",()=>{
  const market=(...rows:LocationObservation[])=>locationInputs(rows).dossier.operatingMarket;
  assert.equal(market(source,{...source,market:"Phoenix"}),"PHX");
  assert.equal(market(source,{...source,market:"Osaka",recordKind:"example"}),"PHX");
  assert.equal(market(source,{...source,market:"Osaka"}),undefined);
  assert.equal(market({...source,market:"Las Vegas"}),"LAS");
  assert.equal(market({...source,market:""}),undefined);
});

const migration=(name:string)=>readFileSync("db/migrations/"+name,"utf8");

test("only an unambiguous civic address goes to the appropriate geocoder",()=>{
  assert.deepEqual(streetQuery(address,"PHX",{}),{street:"120 Example Street",city:"Phoenix",state:"AZ",zip:"85001"});
  for (const value of [address+"; call the broker","Listing.example","Contact 120 Example Street, Phoenix, AZ"]) {
    assert.equal(streetQuery(value,"PHX",{}),null);
  }
  assert.equal(streetQuery("120 Example Street","PHX",{})?.municipalityFromMarket,true);
  assert.equal(streetQuery("120 Example Street","Pinal",{}),null);
  assert.equal(streetQuery("120 Example Street","PHX",{Municipality:"Tempe"})?.municipalityFromMarket,undefined);
  assert.equal(streetQuery("120 Example Street, Tempe","PHX",{})?.city,"Tempe");
  assert.equal(streetQuery("120 Example Street, Tempe AZ","PHX",{})?.city,"Tempe");
  assert.equal(streetQuery("120-124 Example Street","Phoenix",{}),null);
  assert.equal(streetQuery(address,"PHX",{Country:"Canada"}),null);
  assert.equal(streetQuery(address,"Las Vegas",{}),null);
  assert.equal(streetQuery(address,"Unassigned",{})?.state,"AZ");
  assert.equal(streetQuery("120 W Example Ave, Las Vegas, NV 89118","Las Vegas",{})?.street,"120 W Example Ave");
  assert.equal(streetQuery("120 Example Street, Boston, MA 02108","Boston",{})?.state,"MA");
  assert.equal(streetQuery("120 Example Street, Philadelphia, PA 19106","Philadelphia",{})?.state,"PA");
  assert.equal(streetQuery("120 Example Street, Minneapolis, MN 55401","Minneapolis",{})?.state,"MN");
  assert.equal(streetQuery("120 Example Street, Los Angeles, CA 90001","Unassigned",{})?.state,"CA");
  assert.equal(streetQuery(address,"London",{}),null);
  assert.equal(locationInputs([{...source,recordKind:"example"}]).query,null);
  assert.equal(locationInputs([{...source,recordKind:"unresolved"}]).query,null);
  assert.equal(locationInputs([{...source,address:null,recordKind:"unresolved",sourceText:"Site address: "+address}]).query?.zip,"85001");
  assert.equal(locationInputs([{...source,address:"Sample industrial yard",sourceText:"Site address: "+address}]).query?.zip,"85001");
  assert.equal(locationInputs([{...source,address:"501 Example Street",sourceText:"Site address: "+address}]).dossier.status,"needs-review");
  assert.equal(locationInputs([{...source,address:null,recordKind:"unresolved",sourceUrl:"https://www.loopnet.com/Listing/120-Example-St-Phoenix-AZ/1234/"}]).query?.street,"120 Example St");
  assert.equal(locationInputs([source,{...source,address:"555 Example Street, Phoenix, AZ"}]).dossier.status,"needs-review");
});

test("reported pins and parcels retain their own source, including international referrals",()=>{
  const located=locationInputs([{...source,market:"London",facts:{Coordinates:"51.4, -0.2","Parcel ID":"A-123"}}]);
  assert.equal(located.dossier.status,"source-pin");
  assert.deepEqual(located.dossier.point,{latitude:51.4,longitude:-0.2});
  assert.equal(located.dossier.source?.url,source.sourceUrl);
  assert.equal(located.dossier.parcels[0].value,"A-123");
  assert.equal(located.query,null);
  const link = {...source,facts:{"Map link":"https://www.google.com/maps/@33,-111,18z"}};
  assert.equal(locationInputs([link]).dossier.point,null);
  link.facts["Map link"]="https://www.google.com/maps/search/?api=1&query=33.4,-112.1";
  assert.deepEqual(locationInputs([{...source,facts:{"Google Map Link":link.facts["Map link"]}}]).dossier.point,where);
  assert.deepEqual(locationInputs([link]).dossier.point,where);
  const marker="https://www.google.com/maps/place/Sample/@33,-111,12z/data=!4m5!3d33.4!4d-112.1";
  assert.deepEqual(locationInputs([{...source,address:null,recordKind:"unresolved",sourceUrl:marker}]).dossier.point,where);
  assert.equal(locationInputs([{...source,address:null,recordKind:"example",sourceUrl:marker}]).dossier.point,null);
  assert.equal(locationInputs([link,{...source,facts:{Latitude:"33",Longitude:"-111"}}]).dossier.status,"needs-review");
});

test("Census address lookup sends only the normalized civic address without an account and rejects ambiguous or mismatched ranges",async()=>{
  const query=streetQuery(address,"PHX",{})!;
  const candidate={matchedAddress:"120 EXAMPLE ST, PHOENIX, AZ, 85001",coordinates:{x:where.longitude,y:where.latitude},
    addressComponents:{city:"PHOENIX",state:"AZ",zip:"85001"}};
  const send=(matches:unknown[]):typeof fetch=>async(input,options)=>{
    const url=new URL(String(input));
    assert.equal(url.origin+url.pathname,"https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
    assert.deepEqual([...url.searchParams.keys()].sort(),["address","benchmark","format"]);
    assert.equal(url.searchParams.get("address"),address);
    assert.equal(url.searchParams.get("benchmark"),"Public_AR_Current");
    assert.equal(options?.redirect,"error");
    assert.equal(options?.body,undefined);
    return Response.json({result:{addressMatches:matches}});
  };
  assert.deepEqual(await censusAddressPoint(query,send([candidate])),where);
  assert.equal(await censusAddressPoint(query,send([{...candidate,matchedAddress:"999 EXAMPLE ST, PHOENIX, AZ, 85001"}])),null);
  assert.equal(await censusAddressPoint(query,send([{...candidate,addressComponents:{city:"Mesa",state:"AZ",zip:"85001"}}])),null);
  assert.equal(await censusAddressPoint(query,send([{...candidate,addressComponents:{city:"Phoenix",state:"AZ",zip:"85002"}}])),null);
  assert.equal(await censusAddressPoint(query,send([])),null);
  assert.equal(await censusAddressPoint(query,send([candidate,{...candidate,coordinates:{x:-111,y:34}}])),null);
});

test("intake enrolls existing and future current sources atomically, rejects stale results and revokes project access", async t=>{
  const sql = await memorySql(t);
  await sql.exec(migration("040_acquisition_workspace.sql"));
  await sql.exec(migration("044_acquisition_project_review.sql"));
  let sequence = 0;
  async function ingest(key:string, revision:string, address:string, changes:Record<string,unknown>={}) {
    sequence++;
    const row={...source,sourceUpdatedAt:"2026-01-"+String(sequence).padStart(2,"0")+"T00:00:00Z",sourceKey:key,revision,
      siteName:"Sample site",visibility:"workspace",address,...changes};
    const result = await importAcquisitionRecords(sql,"test","batch"+sequence,{records:[row]});
    return result.sites[0];
  }
  const prior=await ingest("10","initial","270 Example Street, Phoenix, AZ");
  const priorTwo=await ingest("15","initial","275 Example Street, Phoenix, AZ");
  const existingPin=await ingest("12","initial",address,{facts:{Coordinates:"33.4, -112.1"}});
  const example=await ingest("13","initial",address,{recordKind:"example"});
  const foreign=await ingest("14","initial","240 Example Street",{market:"London"});
  const old = await ingest("11","initial",address);
  await sql.exec(migration("048_acquisition_location.sql"));
  assert.equal((await readLocation(sql,old,null,true)).status,"available");
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM acq_location_jobs")).rows[0].n,6);
  assert.equal((await runLocationJobs(sql,false,async()=>{throw Error("no manual authorization");})).inspected,0);
  const approved=(await readLocation(sql,old,null,true)).addressHash!;
  assert.equal(approved.length,64);
  await assert.rejects(queueLocation(sql,old,null,"a".repeat(64)),/address changed/);
  const first=await queueLocation(sql,old,null,approved);
  assert.equal(first.queued,true);
  await queueLocation(sql,old,null,approved);
  assert.equal((await runLocationJobs(sql,false,async()=>where)).matched,1);
  const lookedUp:string[]=[];
  const seeded=await runLocationJobs(sql,true,async q=>{lookedUp.push(q.street);return where;},1);
  assert.equal(seeded.skipped,3);
  assert.equal(seeded.matched,1);
  assert.equal(seeded.deferred,1);
  assert.equal(lookedUp.length,1);
  assert.equal((await runLocationJobs(sql,true,async q=>{lookedUp.push(q.street);return where;},1)).matched,1);
  assert.deepEqual(lookedUp.sort(),["270 Example Street","275 Example Street"]);
  assert.ok((await readLocation(sql,priorTwo,null,false)).point);
  assert.ok((await readLocation(sql,prior,null,false)).point);
  assert.equal((await readLocation(sql,existingPin,null,false)).status,"source-pin");
  assert.equal((await readLocation(sql,example,null,false)).point,null);
  assert.equal((await readLocation(sql,foreign,null,false)).point,null);
  const id = await ingest("33","first",address,{identityKey:"location-case"});
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM acq_location_jobs WHERE site_id=$1",[id])).rows[0].n,1);
  assert.equal((await readLocation(sql,id,{workspaceId:"1",projectId:"2"},false)).status,"available");
  assert.equal((await runLocationJobs(sql,false,async()=>{throw Error("not authorized");})).inspected,0);
  await queueLocation(sql,id,null,(await readLocation(sql,id,null,true)).addressHash!);
  assert.equal((await runLocationJobs(sql,true,async()=>{
    await ingest("33","corrected","260 Example Street, Phoenix, AZ",{identityKey:"location-case"});
    return where;
  },1)).superseded,1);
  assert.equal((await runLocationJobs(sql,false,async()=>where)).inspected,0);
  assert.equal((await readLocation(sql,id,null,true)).point,null);
  assert.equal((await runLocationJobs(sql,true,async()=>{throw Error("temporary");})).retry,1);
  assert.equal((await runLocationJobs(sql,true,async()=>where)).inspected,0);
  await sql.query("UPDATE acq_location_jobs SET due_at=now()");
  assert.equal((await runLocationJobs(sql,true,async()=>where)).matched,1);
  assert.deepEqual((await readLocation(sql,id,null,true)).point,where);
  await ingest("other","ref","260 Example Street, Phoenix, AZ",{sourceSystem:"sheets",sourceUrl:"https://example.test/source",identityKey:"location-case"});
  assert.equal((await runLocationJobs(sql,true,async()=>{throw Error("cache must be reused");})).skipped,1);
  await assert.rejects(readLocation(sql,id,{workspaceId:"1",projectId:"2"},false),/not found/);
  await assert.rejects(queueLocation(sql,id,{workspaceId:"1",projectId:"2"},approved),/not found/);
  const hintId=await ingest("99","hint","600 Example Street",{siteName:"Sample site"});
  const suggested=await readLocation(sql,hintId,null,true);
  assert.equal(suggested.confirmMunicipality,"Phoenix");
  assert.ok(suggested.addressHash);
  // Without a reviewer, only the automatic worker looks up a market-hinted street, and the pin says the city was assumed.
  assert.equal((await runLocationJobs(sql,false,async()=>{throw Error("no manual authorization");})).inspected,0);
  const asked:string[]=[];
  assert.equal((await runLocationJobs(sql,true,async q=>{asked.push(q.city+", "+q.state);return where;})).matched,1);
  assert.deepEqual(asked,["Phoenix, AZ"]);
  const assumed=await readLocation(sql,hintId,null,true);
  assert.equal(assumed.status,"market-city");assert.deepEqual(assumed.point,where);
  assert.match(assumed.message,/city was assumed to be Phoenix from the market/);
  assert.ok(assumed.addressHash);
  assert.equal((await portfolioLocations(sql,[hintId],true,null))[0].basis,"City assumed from market");
  assert.equal((await runLocationJobs(sql,true,async()=>{throw Error("already looked up");})).inspected,0);
  // A reviewer's confirmation is stored separately and replaces the assumed label.
  const there={latitude:33.5,longitude:-112.2};
  assert.equal((await queueLocation(sql,hintId,null,suggested.addressHash!)).queued,true);
  assert.equal((await runLocationJobs(sql,false,async()=>there)).matched,1);
  const confirmed=await readLocation(sql,hintId,null,true);
  assert.equal(confirmed.status,"geocoded");assert.deepEqual(confirmed.point,there);
  assert.match(confirmed.message,/reviewer confirmed/);
  assert.equal((await portfolioLocations(sql,[hintId],true,null))[0].basis,"Address match");
  assert.equal((await queueLocation(sql,hintId,null,suggested.addressHash!)).queued,false);
  // A market city that the Census does not match gives no pin and no repeat lookups.
  const wrongCity=await ingest("98","hint2","700 Example Street");
  assert.equal((await runLocationJobs(sql,true,async()=>null)).needsReview,1);
  const unmatched=await readLocation(sql,wrongCity,null,true);
  assert.equal(unmatched.point,null);assert.equal(unmatched.status,"available");assert.equal(unmatched.confirmMunicipality,"Phoenix");
  assert.equal((await runLocationJobs(sql,true,async()=>{throw Error("not again");})).inspected,0);
  const hidden="8d7e6d2a-84ef-47ce-8603-2f09c6ac15db";
  const summary=await portfolioLocations(sql,[old,id,hidden],false,null);
  assert.equal(summary.length,2);assert.ok(summary.every(site=>!site.point && site.basis==="Summary only"));
  const project=await portfolioLocations(sql,[id],false,{workspaceId:"1",projectId:"2"});
  assert.equal(project[0].basis,"Summary only");assert.equal(project[0].point,null);
  const full=await portfolioLocations(sql,[old,id,hidden],true,null);
  assert.equal(full.length,2);assert.ok(full.every(row=>row.basis==="Address match" && row.point?.latitude===where.latitude));
  const unlocated=locationInputs([]).dossier;
  assert.equal(applyDossierLink(unlocated,where).status,"linked-pin");
  assert.equal(applyDossierLink({...unlocated,point:{latitude:0,longitude:0}},where).status,"needs-review");
  assert.deepEqual(applyLinkedPins([{id,point:null,basis:"Unlocated"}],new Map([[id,where]])),[{id,point:where,basis:"Reviewed property link"}]);
  assert.equal(applyLinkedPins(full,new Map([[id,{latitude:0,longitude:-111}]] )).find(row=>row.id===id)?.basis,"Location disputed");
});

test("unlinked grid screening measures only mapped public geometry, with sparse coverage and no cross-deal labels",async()=>{
  const {nearbyGrid}=await import("../../lib/acquisition/locationGrid");
  const shape=(kind:string,type:string,points:unknown,other={})=>({type:"Feature",geometry:{type,coordinates:points},
    properties:{kind,deal_id:"example",label:"fixture restricted label",...other}});
  const layer={features:[
    shape("substation","Point",[where.longitude,where.latitude],{label_only:true}),
    shape("substation","Point",[where.longitude,where.latitude],{quarantine:true}),
    shape("substation","Point",[-112,34]),shape("line","LineString",[[-112.4,33.401],[-111.9,33.401]]),
  ]};
  const result=nearbyGrid(where,layer,"2026-01-01T00:00:00Z");
  assert.equal(result.status,"mapped");assert.equal(result.features.length,1);
  assert.equal(result.features[0].kind,"line");assert.ok(Math.abs(result.features[0].metres-111)<=2);
  assert.ok(!JSON.stringify(result).includes("fixture restricted"));
  const polygon=[[[0,0],[5,0],[5,5],[0,5],[0,0]],[[1,1],[2,1],[2,2],[1,2],[1,1]]];
  assert.equal(nearbyGrid({latitude:3,longitude:3},{features:[shape("substation","Polygon",polygon)]},null).features[0].metres,0);
  assert.equal(nearbyGrid({latitude:1.5,longitude:1.5},{features:[shape("substation","Polygon",polygon)]},null).status,"no-local-features");
  assert.equal(nearbyGrid(where,null,null).status,"unavailable");
});

test("official parcel location corrects only a market hint and follows the live review and source revisions",async t=>{
  const {verificationCommand}=await import("../../lib/acquisition/verification");
  const {saveVerification}=await import("../../lib/acquisition/verificationStore");
  const {applyOfficialParcelLocations}=await import("../../lib/acquisition/location");
  const sql=await memorySql(t);
  for (const file of ["040_acquisition_workspace.sql","044_acquisition_project_review.sql","048_acquisition_location.sql","050_acquisition_verification.sql"]) await sql.exec(migration(file));
  const row={...source,address:"100 Example Street",siteName:"Example parcel",sourceKey:"33",sourceUpdatedAt:"2026-01-01T10:00:00Z",revision:"v1",visibility:"workspace"};
  const {sites:[id]}=await importAcquisitionRecords(sql,"test","parcel-referral",{records:[row]});
  const finding={state:"verified",method:"official-record",asOf:"2026-01-06",note:"GIS parcel record",source:"County assessor",sourceUrl:"https://county.gov/parcels/22",nextSource:null,
    officialLocation:{address:"100 Example Street, Scottsdale, AZ 85260",parcel:"215-99-999",...where}};
  const cmd=verificationCommand.parse({siteId:id,siteVersion:1,use:"charging",criterion:"location",expectedRevision:0,finding});
  assert(!verificationCommand.safeParse({...cmd,criterion:"power"}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...finding,state:"reported",method:null}}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...finding,sourceUrl:"https://county.gov.example.net/parcels/22"}}).success);
  assert(!verificationCommand.safeParse({...cmd,finding:{...finding,officialLocation:{...finding.officialLocation,address:"100 Example Street"}}}).success);
  const apply=(address:string)=>applyOfficialParcelLocations(locationInputs([{...source,address}]),[cmd.finding]);
  assert.equal(apply("100 Example Street, Phoenix, AZ").dossier.conflictingSources,true);
  assert.equal(apply("102 Example Street").dossier.conflictingSources,true);
  assert.equal(apply("100 Example Street, Scottsdale, AZ").dossier.status,"official-pin");
  assert.equal(applyOfficialParcelLocations(locationInputs([{...source,address:row.address}]),[cmd.finding,{...cmd.finding,officialLocation:{...cmd.finding.officialLocation!,parcel:"111-111"}}]).dossier.conflictingSources,true);
  assert.equal((await readLocation(sql,id,null,true)).confirmMunicipality,"Phoenix");
  await saveVerification(sql,"reviewer","parcel-v1",cmd,null);
  const accepted=await readLocation(sql,id,null,true);
  assert.equal(accepted.status,"official-pin");assert.equal(accepted.address,finding.officialLocation.address);assert.equal(accepted.confirmMunicipality,undefined);
  assert.deepEqual(accepted.point,where);assert.equal(accepted.parcels[0].value,finding.officialLocation.parcel);
  assert.deepEqual((await readLocation(sql,id,{workspaceId:"1",projectId:"2"},false)).point,null);
  const {officialLocation:removed,...rest}=cmd.finding;
  await saveVerification(sql,"reviewer","parcel-withdraw",{...cmd,expectedRevision:1,finding:{...rest,state:"open",method:null,nextSource:"New survey"}},null);
  assert.equal((await readLocation(sql,id,null,true)).confirmMunicipality,"Phoenix");
  await saveVerification(sql,"reviewer","parcel-v3",{...cmd,expectedRevision:2},null);
  await importAcquisitionRecords(sql,"test","changed-referral",{records:[{...row,revision:"v2",address:"102 Example Street",sourceUpdatedAt:"2026-02-02T12:00:00Z"}]});
  assert.equal((await readLocation(sql,id,null,true)).point,null);
});

test("UK postcodes and listing notes give an approximate location without rewriting the civic address",async()=>{
  const {ukPostcode}=await import("../../lib/acquisition/location");
  const {postcodeCentroids}=await import("../../lib/acquisition/locationGeocoder");
  assert.equal(ukPostcode("39 Humber Rd, London NW2 6EN, United Kingdom"),"NW2 6EN");
  assert.equal(ukPostcode("Indurent Park Longbridge - B45 9AZ"),"B45 9AZ");
  assert.equal(ukPostcode("Hollymoor- B31 5HE, Hollymoor Way, Northfield"),"B31 5HE");
  assert.equal(ukPostcode("Unit 9, SW151RN"),"SW15 1RN");
  assert.equal(ukPostcode("Purland Road, London"),null);
  assert.equal(ukPostcode("GLA Excel Center, G354 6Q2"),null);
  assert.equal(ukPostcode("Sites at E3 3TA and SE1 8TE"),null);
  assert.equal(ukPostcode("3-chome-8-14 Shimaya, Osaka, 554-0024, Japan"),null);
  const uk=locationInputs([{...source,market:"London",address:"25 Example Close, London E3 3TA (yard)"}]);
  assert.equal(uk.dossier.status,"outside-coverage");assert.equal(uk.postcode,"E3 3TA");assert.equal(uk.query,null);
  assert.equal(locationInputs([{...source,market:"London",address:"Example Road, Battersea"}]).postcode,undefined);
  assert.equal(locationInputs([{...source,market:"London",address:"Example Road, E3 3TA",facts:{Coordinates:"51.4, -0.2"}}]).dossier.status,"source-pin");
  assert.equal(locationInputs([source]).postcode,undefined);
  // A trailing note, map label or unit after the state no longer hides a complete civic address.
  assert.equal(streetQuery("6025 Example St, Las Vegas, NV, Unit 100 (sublease)","Las Vegas",{})?.street,"6025 Example St");
  assert.equal(streetQuery("950 S Example Dr - Google Maps","PHX",{})?.municipalityFromMarket,true);
  assert.equal(streetQuery(address+" (rear yard)","PHX",{})?.zip,"85001");
  assert.equal(streetQuery("120-124 Example Street (yard)","Phoenix",{}),null);
  const send=(result:unknown,status=200):typeof fetch=>async(input,options)=>{
    if (String(input)==="https://api.postcodes.io/terminated_postcodes/ZZ99ZZ") return Response.json({status:404,error:"Terminated postcode not found"},{status:404});
    assert.equal(String(input),"https://api.postcodes.io/postcodes");
    assert.equal(options?.method,"POST");assert.equal(options?.redirect,"error");
    assert.deepEqual(JSON.parse(String(options?.body)),{postcodes:["E3 3TA","ZZ9 9ZZ"]});
    return Response.json({status,result},{status});
  };
  const found=await postcodeCentroids(["E3 3TA","ZZ9 9ZZ","E3 3TA"],send([
    {query:"E3 3TA",result:{postcode:"E3 3TA",latitude:51.53,longitude:-0.02}},{query:"ZZ9 9ZZ",result:null}]));
  assert.deepEqual(found.get("E3 3TA"),{latitude:51.53,longitude:-0.02});
  assert.equal(found.get("ZZ9 9ZZ"),null);
  assert.equal((await postcodeCentroids(["E3 3TA","ZZ9 9ZZ"],send([]))).size,0);
  const retired:typeof fetch=async(input,options)=>String(input).includes("terminated_postcodes/IG110SW")
    ? Response.json({status:200,result:{postcode:"IG11 0SW",latitude:51.52,longitude:0.1}})
    : Response.json({status:200,result:[{query:"IG11 0SW",result:null}]},{status:options?.method==="POST" ? 200 : 500});
  assert.deepEqual((await postcodeCentroids(["IG11 0SW"],retired)).get("IG11 0SW"),{latitude:51.52,longitude:0.1});
  await assert.rejects(postcodeCentroids(["E3 3TA","ZZ9 9ZZ"],send(null,500)),/unavailable/);
});

test("the location worker enrols UK postcodes, looks them up in one batch and labels the pin as approximate",async t=>{
  const {enrollLocationLookups}=await import("../../lib/acquisition/locationStore");
  const sql=await memorySql(t);
  const automatic=process.env.ACQUISITION_CENSUS_AUTOMATIC;
  process.env.ACQUISITION_CENSUS_AUTOMATIC="1";
  t.after(()=>{ if (automatic===undefined) delete process.env.ACQUISITION_CENSUS_AUTOMATIC; else process.env.ACQUISITION_CENSUS_AUTOMATIC=automatic; });
  for (const file of ["040_acquisition_workspace.sql","044_acquisition_project_review.sql","048_acquisition_location.sql"]) await sql.exec(migration(file));
  let n=0;
  const ingest=async(address:string,market="London")=>(await importAcquisitionRecords(sql,"test","uk"+(++n),{records:[{...source,market,address,
    sourceKey:"uk"+n,revision:"r1",siteName:"Sample depot "+n,visibility:"workspace",sourceUpdatedAt:"2026-01-0"+n+"T00:00:00Z"}]})).sites[0];
  const known=await ingest("25 Example Close, London E3 3TA");
  const unknown=await ingest("Example Road, London ZZ9 9ZZ");
  const plain=await ingest("Example Road, Battersea");
  // The worker has already screened and released every site.
  await sql.query("DELETE FROM acq_location_jobs");
  assert.equal((await readLocation(sql,known,null,true)).status,"outside-coverage");
  assert.equal(await enrollLocationLookups(sql,false),0);
  assert.equal(await enrollLocationLookups(sql,true),2);
  assert.equal(await enrollLocationLookups(sql,true),0);
  assert.equal((await readLocation(sql,known,null,true)).status,"pending");
  const batches:string[][]=[];
  const lookup=async(codes:string[])=>{batches.push(codes);return new Map([["E3 3TA",{latitude:51.53,longitude:-0.02}],["ZZ9 9ZZ",null]]);};
  assert.equal((await runLocationJobs(sql,false,async()=>{throw Error("no census");},4,lookup)).inspected,0);
  const ran=await runLocationJobs(sql,true,async()=>{throw Error("no census for UK");},4,lookup);
  assert.deepEqual([ran.matched,ran.needsReview,batches.length],[1,1,1]);
  assert.deepEqual(batches[0].sort(),["E3 3TA","ZZ9 9ZZ"]);
  const pinned=await readLocation(sql,known,null,true);
  assert.equal(pinned.status,"postcode-area");assert.deepEqual(pinned.point,{latitude:51.53,longitude:-0.02});
  assert.match(pinned.message,/Approximate pin at the centre of postcode E3 3TA/);
  assert.equal((await readLocation(sql,unknown,null,true)).status,"needs-review");
  assert.equal((await readLocation(sql,plain,null,true)).point,null);
  assert.equal(await enrollLocationLookups(sql,true),0);
  const map=await portfolioLocations(sql,[known,unknown,plain],true,null);
  assert.equal(map.find(row=>row.id===known)?.basis,"Postcode area");
  assert.deepEqual(applyLinkedPins(map.filter(row=>row.id===known),new Map([[known,where]]))[0].basis,"Reviewed property link");
  assert.equal(applyDossierLink(pinned,where).status,"linked-pin");
  const failed=await ingest("1 Example Lane, London SE1 8TE");
  await sql.query("DELETE FROM acq_location_jobs");
  assert.equal(await enrollLocationLookups(sql,true),1);
  assert.equal((await runLocationJobs(sql,true,async()=>where,4,async()=>{throw Error("postcodes.io down");})).retry,1);
  assert.equal((await readLocation(sql,failed,null,true)).point,null);
});
