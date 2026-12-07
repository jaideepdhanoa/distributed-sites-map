import assert from "node:assert/strict";
import {readFileSync,readdirSync} from "node:fs";
import test from "node:test";
import {memorySql} from "../helpers/sql";
import {importAcquisitionRecords} from "../../lib/acquisition/serverStore";
import {depotJobCommand} from "../../lib/acquisition/depotDocumentInput";
import {runDepotDocumentCommand} from "../../lib/acquisition/depotDocumentJobs";
import {enrollmentStatus, runEnrollment} from "../../lib/acquisition/depotEnrollment";
import {enrollmentPlan, operatorDigest, semanticDigest, type EnrollmentCommand} from "../../lib/acquisition/depotEnrollmentManifest";

const release = "a".repeat(40);
const cell = (id: number, row: number, column = "F", book = "SyntheticBook") =>
  `https://docs.google.com/spreadsheets/d/${book}/edit#gid=${id}&range=${column}${row}`;
function fixture() {
  const worksheets = Array.from({length:17}, (_, i) => ({
    worksheet:`SyntheticBook:${i}`, sourceKey:`SyntheticBook:${i}:id:0`, sourceCell:cell(i, 2), revision:"one",
  }));
  const references = Array.from({length:146}, (_, i) => {
    const n = i % 17;
    return {sourceKey:`SyntheticBook:${n}:id:${i}`, sourceCell:cell(n,i+2), revision:"one",
      origin:i<48 ? "source" as const : "archive" as const, scope:i<58 ? "ordinary" as const : "native" as const,
      locator:i<58 ? `https://example.org/${i}.pdf` : `https://drive.google.com/open?id=syntheticDoc${i}`,
      archiveEvidenceId:"sample"+i, archiveCell:cell(9,i+10,"H","ExampleArchive")};
  });
  return {version:2, action:"preview", release, worksheets, references};
}

test("pins canonical semantic membership; external metadata never grants additional rights", () => {
  assert.equal(operatorDigest([{z:"DEL\u007f, 🚗 and café",a:"\n"},{n:false,r:null}]),
    "caaf7cafd25d3150536818cb117c0acc3b227641c40643b1ac07c0d8a841bdce");
  const body = fixture();
  const pin = semanticDigest(body);
  const parse = (value: unknown) => enrollmentPlan(value,pin);
  assert.throws(() => enrollmentPlan(body));
  const plan = parse(body);
  assert.equal(plan.digest,pin);
  assert.equal(parse({...body,worksheets:[...body.worksheets].reverse(),references:[...body.references].reverse()}).digest,pin);
  const change = (patch: object) => ({...body,references:[{...body.references[0],...patch},...body.references.slice(1)]});
  for (const patch of [{origin:"archive"},{scope:"native"},{sourceCell:cell(1,90)},{archiveCell:cell(2,60)},
    {locator:"https://example.org/changed.pdf"},{allowPageImages:true},{allowProject:false},{rightsBasis:"Other"}])
    assert.throws(() => parse(change(patch)));
  assert.throws(() => parse({...body,worksheets:body.worksheets.slice(1)}));
  assert.equal(parse(change({revision:"new"})).digest,pin); // Live source validation is independent of the semantic pin.

  assert.throws(() => parse({...body,version:1}));
});

test("current source, archive provenance, prior preview and active grants are rechecked atomically; a receipt never regrants", async t => {
  const sql = await memorySql(t);
  for (const f of readdirSync("db/migrations").filter(f => /^0(?:4\d|5[0-5])_/.test(f)).sort())
    await sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  const file = fixture();
  const plan = enrollmentPlan(file,semanticDigest(file));
  const refs = [file.references[0],file.references[68]]; // Same approved worksheet, a source and an archive original.
  const policy = plan.commands[0];
  const commands = [policy,...refs.map(ref => {
    const c = plan.commands.find(c => c.action === "observeLinks" && c.nativePolicy === (ref.scope === "native"))!;
    if (c.action !== "observeLinks") throw new Error();
    return {...c,records:c.records.filter(r => r.sourceKey === ref.sourceKey)};
  })];
  const request = (action:"apply"|"preview", actor = "custodian", options: Partial<typeof plan> = {}) =>
    runEnrollment(sql, actor, {...plan, action, commands, ...options});
  const count = async (name:"acq_depot_documents"|"acq_depot_worksheet_policies") =>
    (await sql.query<{n:number}>(`SELECT count(*)::int AS n FROM ${name}`)).rows[0].n;
  const rows = refs.map((r,i) => ({
    sourceKey:r.sourceKey,sourceSystem:"sheets",sourceUrl:r.sourceCell.replace("range=F","range=A"),
    siteName:"Synthetic depot "+i, address:"Sample road "+i, market:"Example",revision:"one",
    observedAt:"2030-01-01T00:00:00Z",recordKind:"lead",facts:{},
  }));
  await importAcquisitionRecords(sql,"source","eligible",{records:rows});
  for (const [index,r] of refs.entries()) {
    await sql.query(`INSERT INTO acq_sheet_history(evidence_id,source_key,revision,kind,source_url,observed_at,fields)
      VALUES($1,$2,'archive-one','archive',$3,now(),'{}')`,[r.archiveEvidenceId,"archive:"+index,r.archiveCell.replace("range=H","range=B")]);
    await sql.query("INSERT INTO acq_sheet_history_links(evidence_id,source_key,match) VALUES($1,$2,'unique-address-match')",
      [r.archiveEvidenceId,r.sourceKey]);
  }
  assert.equal((await enrollmentStatus(sql,"custodian",release)).status,"ready");
  await assert.rejects(request("apply"),/Preview/);
  const preview = await request("preview");
  assert.deepEqual(preview.counts,{worksheets:1,nativeLinks:1,ordinaryLinks:1});
  assert.equal(await count("acq_depot_documents"),0);
  assert.equal(await count("acq_depot_worksheet_policies"),0);
  await assert.rejects(request("apply","other"),/Preview/);
  await assert.rejects(request("apply","custodian",{release:"c".repeat(40)}),/Preview/);
  await assert.rejects(request("apply","custodian",{digest:"b".repeat(64)}),/Preview/);
  const altered = (patch:object): EnrollmentCommand[] => commands.map((c,i) =>
    c.action === "observeLinks" && i===1 ? {...c,records:c.records.map(r => ({...r,...patch}))} : c);
  await assert.rejects(request("apply","custodian",{commands:altered({revision:"two"})}),/Preview/);
  for (const field of [{archiveCell:cell(9,999,"B","ExampleArchive")},{revision:"two"},
    {sourceCell:cell(0,99)},{archiveEvidenceId:refs[1].archiveEvidenceId}])
    await assert.rejects(request("preview","custodian",{commands:altered(field)}),/source revision or archive cell/);
  // A committed archive reassignment between preview and apply invalidates the entire batch.
  await sql.query("UPDATE acq_sheet_history_links SET match='multiple-address-matches' WHERE evidence_id=$1",[refs[1].archiveEvidenceId]);
  await assert.rejects(request("apply"),/source revision or archive cell/);
  assert.equal(await count("acq_depot_worksheet_policies"),0);
  assert.equal(await count("acq_depot_documents"),0);
  await sql.query("UPDATE acq_sheet_history_links SET match='unique-address-match' WHERE evidence_id=$1",[refs[1].archiveEvidenceId]);
  const run = (c:unknown) => runDepotDocumentCommand(sql,depotJobCommand.parse(c));
  await run({...policy,rightsBasis:"Recorded internal-only basis."});
  const done = await request("apply");
  assert.equal(done.status,"completed");
  assert.deepEqual(done.counts,preview.counts);
  assert.equal(done.receipt?.appliedRelease,release);
  assert.deepEqual(done.batch,{current:2,held:0,superseded:0,statuses:{queued:2},reasons:[{status:"queued",reason:null,count:2}]});
  assert.equal(done.workspace.counts.eligibleReferrals,2);
  assert.equal((await sql.query("SELECT rights_basis FROM acq_depot_documents WHERE native_policy")).rows[0].rights_basis,"Recorded internal-only basis.");
  assert.equal(JSON.stringify(done).includes(refs[1].locator),false);
  await run({action:"withdrawWorksheetPolicy",nativeWorksheet:file.worksheets[0].worksheet});
  const replay = await request("apply","other",{release:"d".repeat(40)});
  assert.equal(replay.replayed,true);
  assert.equal(replay.receipt?.appliedRelease,release);
  assert.deepEqual(replay.batch,{current:2,held:1,superseded:0,statuses:{queued:1,needs_review:1},reasons:[{status:"needs_review",reason:"Worksheet permission was withdrawn.",count:1},{status:"queued",reason:null,count:1}]});
  assert.deepEqual((await sql.query("SELECT active FROM acq_depot_worksheet_policies")).rows,[{active:false}]);
});
