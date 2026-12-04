import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords, decideAcquisition, listAcquisitionSites, withAcquisitionReceipt } from "../../lib/acquisition/serverStore";
import { identityCommand, identityHistory, reviewIdentity } from "../../lib/acquisition/identityReview";
import { matchHint, propertyCandidates } from "../../lib/acquisition/identityCandidates";

test("identity review is symmetric, reversible and retains separate property decisions", async t => {
  const sql = await memorySql(t);
  for (const migration of ["040_acquisition_workspace", "042_acquisition_identity_reviews"]) {
    await sql.exec(await readFile("db/migrations/" + migration + ".sql", "utf8"));
  }
  const common = {sourceUrl:"https://example.test/evidence", revision:"r1", observedAt:"2026-01-02T00:00:00Z",
    market:"Sample", siteName:"Depot", address:"42 Fictional Street"};
  const {sites:[a,b]} = await importAcquisitionRecords(sql,"importer","import",{records:[
    {...common,sourceSystem:"asana",sourceKey:"sample-one"}, {...common,sourceSystem:"gmail",sourceKey:"sample-two"},
  ]});
  const [first,other] = await Promise.all([identityHistory(sql,a), identityHistory(sql,b)]);
  assert.deepEqual(first, []); assert.deepEqual(other, []);
  await decideAcquisition(sql,"reviewer","decision",{siteId:a, expectedVersion:1, decision:"hold",reason:"Private example"});
  const run = (key:string, command:unknown) => {
    const cmd = identityCommand.parse(command);
    return withAcquisitionReceipt(sql,"reviewer","identity-review",key,cmd,tx=>reviewIdentity(tx,"reviewer",cmd));
  };
  const original = {siteId:a,otherId:b,siteVersion:2,otherVersion:1,expectedRevision:0,
    action:"set",relation:"possible",reason:"Street references agree."};
  assert.equal(identityCommand.safeParse({...original,otherId:a}).success, false);
  await assert.rejects(run("stale-evidence",{...original,siteVersion:1}),/evidence changed/);
  assert.equal((await run("review", original)).revision, 1);
  assert.equal((await run("review", original)).replayed, true);
  const otherDirection = {siteId:b,otherId:a,siteVersion:1,otherVersion:2};
  await assert.rejects(run("race",{...original,...otherDirection}), /Another reviewer changed/);
  await run("second",{...original,...otherDirection,expectedRevision:1,relation:"same_place",reason:"Parcel confirmed."});
  let rows = await identityHistory(sql,a);
  assert.equal(rows.length,2);
  assert.equal(rows[0].relation, "same_place");
  assert.equal(rows[0].otherId, b);
  const reverse = { ...otherDirection, expectedRevision:2, action:"reverse", reason:"A plan revision needs review." };
  assert.equal((await run("undo",reverse)).relation, "possible");
  await run("third",{...original,expectedRevision:3,relation:"distinct",reason:"Distinct legal lots confirmed."});
  rows = await identityHistory(sql,b);
  assert.deepEqual(rows.map(e=>e.relation), ["distinct","possible","same_place","possible"]);
  assert.ok(rows.every(e=>e.otherId===a && e.actor==="reviewer"));
  const sites = await listAcquisitionSites(sql);
  assert.equal(sites.length,2);
  assert.ok(sites.every(s=>s.sources.length===1));
  assert.equal(sites.find(s=>s.id===a)?.decision,"hold");
  assert.equal(sites.find(s=>s.id===b)?.decision,null);
});

test("suggestions require corroborating text and allow searching other leads without auto-linking", () => {
  const a = {id:"a", name:"Test primary", address:"24 Fictional Road",market:"Sample",recordKind:"lead" as const};
  const b = {...a,id:"b",name:"Alternate name",address:"24 Fictional Rd."};
  const c = {...a,id:"c",name:"Another place",address:"Unknown"};
  const sample = {...a,id:"s",recordKind:"example" as const};
  const japan = {...a,id:"t",market:"東京都", name:"施設", address:"東京都港区六本木一丁目"};
  assert.equal(matchHint(a,b),"Matching address");
  assert.equal(matchHint(a,{...b,market:"Other"}),null);
  assert.equal(matchHint({...a,market:"PHX",address:"24 Fictional Rd Suite 1"},{...b,market:"Phoenix",address:"24 Fictional Road Suite 2"}), "Matching street; check unit or parcel");
  assert.equal(matchHint(a,sample),null);
  assert.equal(matchHint(japan,{...japan,id:"t2"}),"Matching address");
  assert.deepEqual(propertyCandidates(a,[a,b,c,sample],"",new Set()).map(r=>r.site.id),["b"]);
  assert.deepEqual(propertyCandidates(a,[a,b,c,sample],"",new Set(["c"])).map(r=>r.site.id),["c","b"]);
  assert.deepEqual(propertyCandidates(a,[a,b,c,sample],"Another",new Set()).map(r=>r.site.id),["c"]);
});
