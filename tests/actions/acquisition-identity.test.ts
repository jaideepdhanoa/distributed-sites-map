import test from "node:test";
import assert from "node:assert/strict";
import { readFile,readdir } from "node:fs/promises";
import { researchReferralIdentities } from "../../lib/acquisition/propertyLink";
import { resolveResearchProperty } from "../../lib/acquisition/researchIdentity";
import { buildPropertyLinkCatalog } from "../../lib/acquisition/propertyLinkCatalog";
import { memorySql } from "../helpers/sql";
import { importAcquisitionRecords, decideAcquisition, listAcquisitionSites, withAcquisitionReceipt } from "../../lib/acquisition/serverStore";
import { identityCommand, identityHistory, reviewIdentity } from "../../lib/acquisition/identityReview";
import { matchHint, propertyCandidates } from "../../lib/acquisition/identityCandidates";

async function applyResearchSchema(sql:Awaited<ReturnType<typeof memorySql>>) {
  const migrations=(await readdir("db/migrations")).filter(file=>/^(04\d|05[0-4])_/.test(file)).sort();
  for (const file of migrations) await sql.exec(await readFile("db/migrations/"+file,"utf8"));
}

test("identity review is symmetric, reversible and retains separate property decisions", async t => {
  const sql = await memorySql(t);
  await applyResearchSchema(sql);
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

test("a corrected premises invalidates both sides, and undo never renews an obsolete approval",async t=>{
  const sql=await memorySql(t);
  await applyResearchSchema(sql);
  const catalog=buildPropertyLinkCatalog([],[]);
  const source={sourceSystem:"asana",sourceKey:"fixture-a",revision:"v1",observedAt:"2030-01-01T00:00:00Z",
    sourceUrl:"https://example.test/plans",siteName:"Example yard",market:"Phoenix",address:"41 Example Road",facts:{Suite:"North"}};
  const [a,b,c]=(await importAcquisitionRecords(sql,"importer","start",{records:[source,{...source,sourceKey:"fixture-b"},{...source,sourceKey:"fixture-c"}]})).sites;
  const ids=async (id:string)=>(await resolveResearchProperty(sql,id,catalog)).memberIds.sort();
  const pair=[a,b].sort();
  await sql.query(`INSERT INTO acq_identity_reviews(left_site,right_site,revision,action,relation,reason,actor)
    VALUES($1,$2,1,'set','same_place','Legacy review','reviewer')`,pair);
  assert.deepEqual(await ids(a),[a]);
  assert.equal((await identityHistory(sql,a))[0].needsReconfirmation,true);
  const set=(left:string,right:string,revision:number,relation:"same_place"|"distinct",siteVersion=1,otherVersion=1)=>
    reviewIdentity(sql,"reviewer",identityCommand.parse({action:"set",siteId:left,otherId:right,expectedRevision:revision,
      relation,siteVersion,otherVersion,reason:"Compared the offered premises in both references."}));
  await set(b,a,1,"same_place");
  assert.deepEqual(await ids(a),pair);
  assert.deepEqual(await ids(b),pair);
  assert.deepEqual(await ids(c),[c]);
  await set(b,c,0,"same_place");
  assert.deepEqual(await ids(a),[a,b,c].sort());
  await set(a,c,0,"distinct");
  assert.deepEqual(await ids(b),[b]);
  assert.equal((await resolveResearchProperty(sql,a,catalog)).needsReview,true);
  const reverse=(left:string,right:string,revision:number,siteVersion=1,otherVersion=1)=>
    reviewIdentity(sql,"reviewer",identityCommand.parse({action:"reverse",siteId:left,otherId:right,expectedRevision:revision,
      siteVersion,otherVersion,reason:"Return to the previous assessment."}));
  await reverse(a,c,1);
  assert.deepEqual(await ids(c),[a,b,c].sort());
  // A nonidentity observation keeps the reviewed association; a corrected suite reopens it.
  await importAcquisitionRecords(sql,"importer","v2",{records:[{...source,revision:"v2",observedAt:"2030-01-02T00:00:00Z",facts:{...source.facts,"Power supply":"400 A reported"}}]});
  assert.deepEqual(await ids(a),[a,b,c].sort());
  await importAcquisitionRecords(sql,"importer","v3",{records:[{...source,revision:"v3",observedAt:"2030-01-03T00:00:00Z",facts:{Suite:"South"}}]});
  assert.deepEqual(await ids(a),[a]);
  assert.deepEqual(await ids(c),[b,c].sort());
  assert.equal((await identityHistory(sql,b)).find(row=>row.otherId===a)?.needsReconfirmation,true);
  await set(a,b,2,"same_place",3,1);
  assert.deepEqual(await ids(a),[a,b,c].sort());
  await reverse(a,b,3,3,1);
  assert.deepEqual(await ids(a),[a]);
});

test("reviews keep operating before the fingerprint migration and explicitly bind current evidence afterwards",async t=>{
  const sql=await memorySql(t);
  for (const file of (await readdir("db/migrations")).filter(f=>/^(04\d|05[0-3])_/.test(f)).sort())
    await sql.exec(await readFile("db/migrations/"+file,"utf8"));
  const src={sourceSystem:"asana",revision:"r1",sourceUrl:"https://example.test/listing",address:"41 Example Road",
    siteName:"Example yard",market:"Phoenix",observedAt:"2026-01-01T00:00:00Z"};
  const [a,b]=(await importAcquisitionRecords(sql,"fixture","seed",{records:[{...src,sourceKey:"a"},{...src,sourceKey:"b"}]})).sites;
  const cmd=identityCommand.parse({action:"set",relation:"same_place",siteId:a,otherId:b,siteVersion:1,otherVersion:1,
    expectedRevision:0,reason:"Compared the premises."});
  await reviewIdentity(sql,"reviewer",cmd);
  assert.equal((await identityHistory(sql,a))[0].needsReconfirmation,false);
  await sql.exec(await readFile("db/migrations/054_acquisition_property_research.sql","utf8"));
  assert.equal((await identityHistory(sql,a))[0].needsReconfirmation,true);
  const current=new Map((await researchReferralIdentities(sql,[a,b])).map(r=>[r.id,r.digest]));
  await assert.rejects(reviewIdentity(sql,"reviewer",{...cmd,expectedRevision:1,
    fingerprints:{site:"0".repeat(64),other:current.get(b)!}}),/premises changed/);
  await reviewIdentity(sql,"reviewer",{...cmd,expectedRevision:1,fingerprints:{site:current.get(a)!,other:current.get(b)!}});
  assert.equal((await identityHistory(sql,a))[0].needsReconfirmation,false);
});

test("physical fingerprints include inline premises and parcel references while ignoring offer edits",async t=>{
  const sql=await memorySql(t);
  await applyResearchSchema(sql);
  const src={sourceSystem:"gmail",sourceKey:"offer",sourceUrl:"https://example.test/listing",address:"41 Example Road",
    siteName:"Example yard",market:"Phoenix"};
  async function read(day:number, sourceText:string, reference:string) {
    const {sites:[id]}=await importAcquisitionRecords(sql,"fixture","r"+day,{records:[{...src,revision:"r"+day,
      observedAt:new Date(Date.UTC(2026,0,day)).toISOString(),sourceText,facts:{"Property reference":reference}}]});
    return (await researchReferralIdentities(sql,[id]))[0].digest;
  }
  const text="The offered unit B-14 has a grade-level entrance.";
  const original=await read(1,text,"AZ-343");
  assert.equal(await read(2,text+" The quoted monthly rent changed.","AZ-343"),original);
  const suite=await read(3,text.replace("B-14","B-15"),"AZ-343");
  assert.notEqual(suite,original);
  const parcel=await read(4,text.replace("B-14","B-15"),"AZ-344");
  assert.notEqual(parcel,suite);
  const written=await read(5,"The offered property is at 45 Example Road, Phoenix, AZ 85001.","AZ-344");
  assert.notEqual(written,await read(6,"The offered property is at 49 Example Road, Phoenix, AZ 85001.","AZ-344"));
});
