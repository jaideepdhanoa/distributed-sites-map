import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { searchPublishedProperties } from "../../lib/acquisition/propertySearch";
import { storeApprovedSummary } from "../../lib/acquisition/serverSummary";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { memorySql } from "../helpers/sql";

test("global property lookup only searches the live approved projection and reflects withdrawal",async t=>{
  const db=await memorySql(t);
  await db.exec(readFileSync("db/migrations/040_acquisition_workspace.sql","utf8"));
  const row=(key:string)=>({sourceSystem:"asana",sourceKey:key,revision:"one",siteName:"Private source title",
    sourceText:"Hidden personal contact",market:"Example",sourceUrl:"https://example.invalid/task/"+key,
    observedAt:"2026-01-01T00:00:00Z"});
  const {sites:[a,b,c]}=await importAcquisitionRecords(db,"fixture-import","seed",{records:[row("100"),row("200"),row("300")]});
  const published={name:"North depot",address:"1550 Example Avenue",market:"Synthetic Valley",recordKind:"lead" as const,sourceStatus:null,uses:[]};
  await storeApprovedSummary(db,a,"asana","100",published);
  await storeApprovedSummary(db,c,"asana","300",{...published,recordKind:"example"});
  const expected=[{id:a,name:published.name,address:published.address,market:published.market,closed:false}];
  assert.deepEqual(await searchPublishedProperties(db,"1550 Valley"),expected);
  assert.deepEqual(await searchPublishedProperties(db,"North depot"),expected);
  for(const q of ["Hidden personal","Private source","example.invalid","%%","x","x".repeat(161)]) {
    assert.deepEqual(await searchPublishedProperties(db,q),[]);
  }
  assert.ok(b);
  await storeApprovedSummary(db,a,"asana","100",null);
  assert.deepEqual(await searchPublishedProperties(db,"North depot"),[]);
});

test("global property lookup labels closed source statuses and lists them after open records",async t=>{
  const db=await memorySql(t);
  await db.exec(readFileSync("db/migrations/040_acquisition_workspace.sql","utf8"));
  const row=(key:string)=>({sourceSystem:"asana",sourceKey:key,revision:"one",siteName:"Twin "+key,
    sourceText:"",market:"Example",sourceUrl:"https://example.invalid/task/"+key,observedAt:"2026-01-01T00:00:00Z"});
  const {sites:[dropped,sourced]}=await importAcquisitionRecords(db,"fixture-import","seed",{records:[row("400"),row("500")]});
  const published={name:"Twin depot",address:"9 Twin Road",market:"Synthetic Valley",recordKind:"lead" as const,uses:[]};
  await storeApprovedSummary(db,dropped,"asana","400",{...published,sourceStatus:"Dropped"});
  await storeApprovedSummary(db,sourced,"asana","500",{...published,sourceStatus:"Sourced"});
  assert.deepEqual((await searchPublishedProperties(db,"Twin depot")).map(hit=>[hit.id,hit.closed]),[[sourced,false],[dropped,true]]);
});
