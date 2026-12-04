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
  t.mock.method(process,"cwd",process.cwd);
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
