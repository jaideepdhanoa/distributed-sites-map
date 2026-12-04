import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { memorySql } from "../helpers/sql";
import { acquisitionImportAuthorized } from "../../lib/acquisition/serverAccess";
import { importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { listAcquisitionSummaries } from "../../lib/acquisition/serverSummary";
import { grantSummaries, importSheetHistory, ingestCounts, verifyIngest } from "../../lib/acquisition/serverIngest";
const sha=(s:string)=>createHash("sha256").update(s).digest("hex");
test("import supports enrolled digest and fails closed on malformed digest",t=>{
  const token="synthetic-runner-credential";
  const req=new Request("https://example.org",{headers:{Authorization:"Bearer "+token}});
  const previous=[process.env.ACQUISITION_IMPORT_TOKEN,process.env.ACQUISITION_IMPORT_TOKEN_SHA256];
  t.after(()=>{["ACQUISITION_IMPORT_TOKEN","ACQUISITION_IMPORT_TOKEN_SHA256"].forEach((key,i)=>{
    if(previous[i]===undefined)delete process.env[key];else process.env[key]=previous[i];
  });});
  process.env.ACQUISITION_IMPORT_TOKEN=token;delete process.env.ACQUISITION_IMPORT_TOKEN_SHA256;
  assert.ok(acquisitionImportAuthorized(req));
  process.env.ACQUISITION_IMPORT_TOKEN_SHA256="malformed";
  assert.equal(acquisitionImportAuthorized(req),false);
  process.env.ACQUISITION_IMPORT_TOKEN_SHA256=sha(token);delete process.env.ACQUISITION_IMPORT_TOKEN;
  assert.ok(acquisitionImportAuthorized(req));
  assert.equal(acquisitionImportAuthorized(new Request("https://example.org")),false);
});
test("archive, sanitized grants and bounded verification retain source chronology and reject conflicts",async t=>{
  const db=await memorySql(t);
  for(const f of ["040_acquisition_workspace","043_acquisition_source_history"])await db.exec(await readFile("db/migrations/"+f+".sql","utf8"));
  const src={sourceSystem:"sheets",sourceKey:"mock:1:id:001",recordKind:"lead",revision:"one",sourceUrl:"https://example.org/grid",
    observedAt:"2026-01-01T12:00:00Z",market:"Example",siteName:"1 Example Road",facts:{Status:"Dropped"},uses:["Parking"]};
  const archiveKey="mock:2:id:001", rev=sha("archive"), link="https://docs.google.com/spreadsheets/d/mock/edit#gid=2&range=B2";
  const row={evidenceId:sha(JSON.stringify([archiveKey,rev,link])),sourceKey:archiveKey,revision:rev,sourceUrl:link,observedAt:src.observedAt,
    fields:{Address:"1 Example Road",Note:"Private historical note"},state:"unique-address-match",kind:"regional-archive",addressMatches:[src.sourceKey]};
  await importAcquisitionRecords(db,"test","initial",{records:[src]});
  const historic={action:"archive",records:[row]};
  assert.equal((await importSheetHistory(db,"archive.1",historic)).inserted,1);
  assert.ok((await importSheetHistory(db,"archive.1",historic)).replayed);
  await assert.rejects(importSheetHistory(db,"archive.2",{...historic,records:[{...row,fields:{Address:"Altered"}}]}));
  const summary={name:"1 Example Road",address:"1 Example Road",uses:["Off-hail parking"],market:"Example",sourceStatus:"dropped"};
  const grant={sourceSystem:src.sourceSystem,sourceKey:src.sourceKey,revision:src.revision,summary};
  await grantSummaries(db,"grant",{action:"summaries",records:[grant]});
  const shown=await listAcquisitionSummaries(db);
  assert.deepEqual(shown[0].sources,[]); assert.equal(shown[0].sourceStatus,"dropped");
  for(const [kind,records] of [["summaries",[grant]],["archive",[row]],["sources",[{sourceSystem:"sheets",sourceKey:src.sourceKey,revision:"one",current:true}]]])
    assert.equal((await verifyIngest(db,{action:"verify",kind,records})).verified,1);
  await assert.rejects(grantSummaries(db,"bad",{action:"summaries",records:[{...grant,summary:{...summary,sourceStatus:"sourced"}}]}));
  assert.throws(()=>grantSummaries(db,"unsafe",{action:"summaries",records:[{...grant,summary:{...summary,address:"a@b.example"}}]}));
  await importAcquisitionRecords(db,"test","update",{records:[{...src,revision:"two",observedAt:"2026-01-02T12:00:00Z",facts:{Status:"Contracted"}}]});
  await assert.rejects(grantSummaries(db,"stale",{action:"summaries",records:[grant]}));
  const counted=await ingestCounts(db);
  assert.equal(counted.observations,2);assert.equal(counted.archive,1);assert.equal(counted.summaries,0);assert.equal(counted.decisions,0);
});

test("scoped intake preserves audited grants and withdrawals, and announces new project leads without source values",async t=>{
  const db=await memorySql(t);
  await db.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  const original={sourceSystem:"sheets",sourceKey:"existing-sheet",revision:"first",observedAt:"2026-01-01T12:00:00Z",
    sourceUrl:"https://example.org/source",market:"Test City",siteName:"Private original",address:"Private address",
    uses:["Private use"],sourceText:"Private terms and contact details",facts:{Status:"Dropped"},recordKind:"lead"};
  const asana={...original,sourceSystem:"asana",sourceKey:"101",sourceUrl:"https://app.asana.com/1/1/project/2/task/101"};
  const future={revision:"second",observedAt:"2026-01-02T12:00:00Z",siteName:"Confidential revision",market:"Other city"};
  await importAcquisitionRecords(db,"baseline","seed",{records:[original,{...asana,sourceKey:"old-private"}]});
  await grantSummaries(db,"approved",{action:"summaries",records:[{sourceSystem:"sheets",sourceKey:original.sourceKey,revision:"first",
    summary:{name:"Approved property",address:null,market:"Test City",sourceStatus:null,uses:[]}}]});
  const before=(await listAcquisitionSummaries(db))[0];
  const batch={records:[{...original,...future},{...asana,sourceKey:"old-private",...future},asana,
    {...asana,sourceKey:"102",recordKind:"example"},{...original,sourceKey:"new-sheet"}]};
  await importAcquisitionRecords(db,"intake-queue","refresh",batch,"queue");
  await importAcquisitionRecords(db,"intake-gmail","mail",{records:[{...original,sourceSystem:"gmail",sourceKey:"new-email"}]},"gmail");
  const published=await listAcquisitionSummaries(db);
  assert.equal(published.length,2);
  assert.deepEqual(published.find(s=>s.id===before.id),before);
  const stub=published.find(s=>s.id!==before.id)!;
  assert.match(stub.name,/^Referral [0-9A-F]{8}$/);
  assert.equal(stub.market,"Pending review");
  assert.equal(stub.address,null);
  assert.equal(stub.sourceStatus,null);
  assert.deepEqual(stub.uses,[]);
  assert.deepEqual(stub.sources,[]);
  assert.equal(JSON.stringify(stub).includes("Private"),false);
  await grantSummaries(db,"withdraw",{action:"summaries",records:[
    {sourceSystem:"asana",sourceKey:"101",revision:"first",summary:null},
    {sourceSystem:"sheets",sourceKey:original.sourceKey,revision:"second",summary:null},
  ]});
  assert.deepEqual(await listAcquisitionSummaries(db),[]);
  await importAcquisitionRecords(db,"intake-queue","refresh",batch,"queue");
  await importAcquisitionRecords(db,"intake-queue","later",{records:[
    {...asana,...future},{...original,revision:"third",observedAt:"2026-01-03T12:00:00Z"}]},"queue");
  assert.deepEqual(await listAcquisitionSummaries(db),[]);
  await grantSummaries(db,"approved-again",{action:"summaries",records:[{sourceSystem:"asana",sourceKey:"101",revision:"second",
    summary:{name:"Approved again",address:null,market:"Other city",sourceStatus:null,uses:[]}}]});
  assert.deepEqual((await listAcquisitionSummaries(db)).map(s=>s.name),["Approved again"]);
});

test("continuous Sheets restores prior content on a newer source edit and ignores stale replays", async t => {
  const db = await memorySql(t);
  await db.exec(await readFile("db/migrations/040_acquisition_workspace.sql", "utf8"));
  const source = {sourceSystem:"sheets", sourceKey:"fixture:0:id:5", sourceUrl:"https://example.org/sheet",
    market:"Fixture", siteName:"1 Fixture Road"};
  const timestamp = (day:number) => new Date(Date.UTC(2026,0,day)).toISOString();
  const record = (revision:string, day:number) => ({...source, revision, facts:{Status:revision},
    sourceUpdatedAt:timestamp(day), observedAt:timestamp(day)});
  const send = (key:string, revision:string, day:number) =>
    importAcquisitionRecords(db,"intake-queue",key,{records:[record(revision,day)]},"queue");
  const state = async () => {
    const {rows:[row]} = await db.query<{current_revision:string;current_source_at:Date;version:number}>(
      "SELECT current_revision,current_source_at,version FROM acq_sources s JOIN acq_sites p ON p.id=s.site_id");
    return {revision:row.current_revision, sourceAt:row.current_source_at.toISOString(), version:row.version};
  };

  await importAcquisitionRecords(db,"baseline","original",{records:[record("A",1)]});
  await send("edit","B",2);
  const initialVersion = (await state()).version;
  assert.equal((await send("restore","A",3)).imported,1);
  assert.deepEqual(await state(), {revision:"A",sourceAt:timestamp(3),version:initialVersion+1});
  assert.equal((await send("restore","A",3)).replayed,true);
  assert.equal((await send("same-event","A",3)).unchanged,1);
  assert.equal((await send("older-edit","B",2)).unchanged,1);
  assert.equal((await send("equal-time","B",3)).unchanged,1);
  assert.deepEqual(await state(), {revision:"A",sourceAt:timestamp(3),version:initialVersion+1});

  // A later confirmation of unchanged content prevents a delayed, older event from winning.
  assert.equal((await send("confirmed","A",5)).unchanged,1);
  assert.equal((await send("late","B",4)).unchanged,1);
  await importAcquisitionRecords(db,"baseline","baseline-recapture",{records:[record("B",6)]});
  assert.deepEqual(await state(), {revision:"A",sourceAt:timestamp(5),version:initialVersion+1});
  const {rows} = await db.query<{revision:string;first_date:string}>(
    "SELECT revision,payload->>'sourceUpdatedAt' AS first_date FROM acq_observations ORDER BY revision");
  assert.deepEqual(rows,[{revision:"A",first_date:timestamp(1)},{revision:"B",first_date:timestamp(2)}]);
});
