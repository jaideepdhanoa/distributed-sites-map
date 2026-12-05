import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords, decideAcquisition } from "../../lib/acquisition/serverStore";
import { marketPackQuery, readMarketPack } from "../../lib/acquisition/marketPackStore";
import { marketPackCsv, reconcilePlanningReference } from "../../lib/acquisition/marketPack";

test("published arithmetic preserves unknowns, zero supply and differences",()=>{
  const check=(d:number|null,s:number|null,g:number|null)=>reconcilePlanningReference({reportedGrossDemand:d,reportedSupply:s,reportedGapSupplyMinusDemand:g});
  assert.deepEqual(check(8,0,-8),{difference:-8,change:0,result:"Matches printed gap"});
  assert.deepEqual(check(8,4,2),{difference:-4,change:-6,result:"Differs from printed gap"});
  assert.deepEqual(check(8,null,-8),{difference:null,change:null,result:"Insufficient source figures"});
  assert.deepEqual(check(8,4,null),{difference:-4,change:null,result:"Insufficient source figures"});
  assert.equal(marketPackQuery.safeParse({market:"TBD",start:"2023-01-01",end:"2023-01-05"}).success,false);
});

test("the pack follows historical source pointers, human timestamps and source-market scope across corrections",async t=>{
  const sql=await memorySql(t);
  for(const migration of ["040_acquisition_workspace","041_acquisition_cases","042_acquisition_identity_reviews","045_acquisition_market_capacity"])
    await sql.exec(await readFile("db/migrations/"+migration+".sql","utf8"));
  const row={sourceSystem:"sheets",sourceKey:"alpha",sourceUrl:"https://example.org/original",revision:"A",market:"North District",siteName:"=Placeholder",
    recordKind:"lead",facts:{Status:"Sourced"},observedAt:"2023-01-01T01:00:00Z",sourceUpdatedAt:"2023-01-01T01:00:00Z"};
  const initial=await importAcquisitionRecords(sql,"fixture","seed",{records:[row,{...row,sourceKey:"example",recordKind:"example"},
    {...row,sourceKey:"unresolved",recordKind:"unresolved"},{...row,sourceKey:"other",market:"Elsewhere"}]});
  await importAcquisitionRecords(sql,"fixture","move",{records:[{...row,market:"East District",revision:"B",facts:{Status:"Held"},observedAt:"2023-01-04T02:00:00Z",sourceUpdatedAt:"2023-01-04T02:00:00Z"}]});
  await decideAcquisition(sql,"reviewer","record",{siteId:initial.sites[0],expectedVersion:2,decision:"pursue",reason:"Review the synthetic case."});
  // An initial unidentified referral and the identified lead can share one site.
  // Its source-row exception remains visible while the supported human decision counts once.
  await sql.query("UPDATE acq_sources SET site_id=$1 WHERE source_key='unresolved'",[initial.sites[0]]);
  await sql.query("UPDATE acq_decisions SET decided_at='2023-01-03T23:00:00Z'");
  await sql.query("UPDATE acq_observations SET received_at=CASE WHEN revision='A' THEN '2023-01-02T03:00:00Z'::timestamptz ELSE '2023-01-04T02:00:00Z'::timestamptz END");
  await sql.query("UPDATE acq_capacity_source_bindings SET recorded_at=CASE WHEN revision='A' THEN '2023-01-02T04:00:00Z'::timestamptz ELSE '2023-01-04T02:00:00Z'::timestamptz END");
  const pack=await readMarketPack(sql,{market:"North District",start:"2023-01-02",end:"2023-01-03"});
  assert.equal(pack.provisional,false);
  assert.deepEqual(pack.statuses,[{system:"sheets",status:"Sourced",count:1}]);
  assert.deepEqual(pack.flows,[{system:"sheets",firstBindings:1,revisions:0}]);
  assert.equal(pack.unresolved,1);assert.equal(pack.withoutPursuit,1);assert.equal(pack.decisions.length,1);
  const before=await readMarketPack(sql,{market:"North District",start:"2023-01-01",end:"2023-01-01"});
  assert.equal(before.statuses.length+before.decisions.length,0);
  const changed=await readMarketPack(sql,{market:"East District",start:"2023-01-04",end:"2023-01-04"});
  assert.equal(changed.flows[0].revisions,1);assert.equal(changed.flows[0].firstBindings,0);
  assert.deepEqual(changed.statuses,[{system:"sheets",status:"Held",count:1}]);
  assert.equal(changed.decisions.length,0);
  assert.ok(marketPackCsv(pack).includes("'=Placeholder"));
  const again=await readMarketPack(sql,{market:"North District",start:"2023-01-02",end:"2023-01-03"});
  assert.equal(marketPackCsv(again),marketPackCsv(pack));
});
