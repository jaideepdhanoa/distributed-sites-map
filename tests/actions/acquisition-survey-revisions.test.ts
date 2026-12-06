import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import test, { type TestContext } from "node:test";
import type { Sql } from "../../lib/actions/db";
import { readVerifications,saveVerification } from "../../lib/acquisition/verificationStore";
import { compareResearchReferrals, researchReferralIdentities } from "../../lib/acquisition/propertyLink";
import { scopedObservations } from "../../lib/acquisition/continuousIntake";
import { queueLocation, readLocation, runLocationJobs } from "../../lib/acquisition/locationStore";
import { addAcquisitionEvidence, decideAcquisition, importAcquisitionRecords, listAcquisitionSites, withAcquisitionReceipt } from "../../lib/acquisition/serverStore";
import { previewPageRow, surveyReadPage } from "../../lib/acquisition/surveyReadPage";
import { previewSurveyOptions, reviewSurveyBatch, reviewSurveyOption, surveyOptionHistory, surveySchemaReady, withdrawSurveyReview } from "../../lib/acquisition/surveyRevisions";
import { memorySql } from "../helpers/sql";

const hash = (value:string) => createHash("sha256").update(value).digest("hex");
const actionable = {after:null, limit:100, actionable:true};

async function database(t:TestContext) {
  const sql = await memorySql(t);
  const migrations = (await readdir("db/migrations")).filter(file=>/^(04\d|05[0-3])_/.test(file)).sort();
  assert.ok(migrations.includes("053_acquisition_survey_revisions.sql"));
  for (const migration of migrations) {
    await sql.exec(await readFile("db/migrations/" + migration, "utf8"));
  }
  return sql;
}

function option(day:number, row:number, {rent = "18", suite = "1"} = {}) {
  const address = `${100 + row} Example Road Suite ${suite}`;
  const date = new Date(Date.UTC(2026, 0, day)).toISOString();
  return {
    sourceSystem:"gmail", recordKind:"lead", visibility:"restricted",
    sourceKey:hash("fixture-message-" + day) + "/option/" + hash("row-" + row).slice(0,24),
    revision:hash([day,row,suite,rent].join("|")), observedAt:date, sourceUpdatedAt:date,
    sourceUrl:"https://mail.google.com/mail/u/fixture%40example.test/#all/thread" + day,
    market:"Example City", siteName:address, address, uses:[],
    sourceText:address + "\nRent: $" + rent + " / sq ft / year",
    facts:{"Submission date":date, "Intake channel":"Forwarded acquisition submission"},
  };
}
type Bound = {id:string; row:ReturnType<typeof option>};

async function seed(sql:Sql, key:string, rows:Bound["row"][]):Promise<Bound[]> {
  const scope = JSON.stringify({asanaWorkspace:"1",asanaProject:"2",sheets:[],mailbox:"fixture@example.test"});
  const input = scopedObservations("gmail",{records:rows},scope);
  const result = await importAcquisitionRecords(sql,"fixture-intake",key,input,"gmail");
  assert.equal(result.imported,rows.length);
  assert.equal(result.sites.length,rows.length);
  return rows.map((row,i)=>({id:result.sites[i],row}));
}

async function command(sql:Sql, primary:Bound, incoming:Bound, predecessor = primary) {
  const {rows} = await sql.query<{id:string; version:number}>("SELECT id,version FROM acq_sites WHERE id=ANY($1::uuid[])", [
    [primary.id,incoming.id,predecessor.id],
  ]);
  const version = (id:string) => rows.find(row=>row.id===id)!.version;
  return {
    primaryId:primary.id, primaryVersion:version(primary.id), primaryKey:primary.row.sourceKey, primaryRevision:primary.row.revision,
    incomingId:incoming.id, incomingVersion:version(incoming.id), incomingKey:incoming.row.sourceKey, incomingRevision:incoming.row.revision,
    predecessorId:predecessor.id, predecessorVersion:version(predecessor.id),
    predecessorKey:predecessor.row.sourceKey, predecessorRevision:predecessor.row.revision,
    sameOffer:true as const, sameSuite:true as const, reason:"Reviewed the same offered suite in both source packets.",
  };
}

function review(sql:Sql, key:string, cmd:Awaited<ReturnType<typeof command>>) {
  return withAcquisitionReceipt(sql,"fixture-reviewer","survey-option",key,cmd,tx=>reviewSurveyOption(tx,"fixture-reviewer",cmd));
}

async function addCase(sql:Sql, siteId:string) {
  await sql.query(`INSERT INTO acq_cases(id,site_id,name,proposed_use,transaction_route,created_by)
    VALUES(gen_random_uuid(),$1,'Reviewed offer','Vehicle parking','Lease','fixture-reviewer')`,[siteId]);
}

test("a revised twelve-option survey retains twenty-four original sources and twelve actionable offers", async t=>{
  const sql = await database(t);
  const originalRows = Array.from({length:12},(_,i)=>option(1,i));
  const nextRows = originalRows.map((_,i)=>option(2,i,{rent:i===11 ? "19" : "18"}));
  const first = await seed(sql,"first-packet",originalRows);
  for (const primary of first) await addCase(sql,primary.id);
  const next = await seed(sql,"second-packet",nextRows);
  assert.equal((await listAcquisitionSites(sql,actionable)).length,24);

  const preview = await previewSurveyOptions(sql,first[0].id,next[0].id);
  assert.equal(preview.options.length,12);
  assert.ok(preview.options.every(row=>!row.issue && row.candidates.length===1));
  const commands:Awaited<ReturnType<typeof command>>[] = [];
  for (const [i,incoming] of next.entries()) commands.push(await command(sql,first[i],incoming));
  const batch = (key:string, options:typeof commands) => withAcquisitionReceipt(sql,"fixture-reviewer","survey-batch",key,{options},
    tx=>reviewSurveyBatch(tx,"fixture-reviewer",options));
  const staleLast = [...commands.slice(0,-1),{...commands[11],incomingRevision:hash("outdated")}];
  await assert.rejects(batch("stale-batch",staleLast),/changed/i);
  assert.equal((await sql.query<{count:number}>("SELECT count(*)::int AS count FROM acq_survey_reviews")).rows[0].count,0);
  const accepted = await batch("confirmed",commands);
  assert.equal((await batch("confirmed",commands)).replayed,true);
  assert.equal(accepted.results.length,12);
  const counts = {repeat:0,correction:0};
  for (const [i,incoming] of next.entries()) {
    const kind = i===11 ? "correction" : "repeat";
    assert.equal(accepted.results[i].kind,kind);
    counts[kind]++;
    const history = await surveyOptionHistory(sql,first[i].id);
    assert.equal(history.primaryId,first[i].id);
    assert.deepEqual(new Set(history.entries.map(e=>[e.siteId,e.key,e.revision,e.kind].join("|"))),new Set([
      [first[i].id,first[i].row.sourceKey,first[i].row.revision,"original"].join("|"),
      [incoming.id,incoming.row.sourceKey,incoming.row.revision,kind].join("|"),
    ]));
    const changes = history.entries.find(entry=>entry.siteId===incoming.id)!.changes;
    assert.deepEqual(changes,i===11 ? [
      {field:"Property excerpt",before:first[i].row.sourceText,after:incoming.row.sourceText},
      {field:"Quoted rent",before:"$18 / sq ft / year",after:"$19 / sq ft / year"},
    ] : []);
    assert.equal((await surveyOptionHistory(sql,incoming.id)).primaryId,first[i].id);
  }
  assert.deepEqual(counts,{repeat:11,correction:1});
  const visible = await listAcquisitionSites(sql,actionable);
  assert.deepEqual(new Set(visible.map(site=>site.id)),new Set(first.map(site=>site.id)));
  const updatedOffer = visible.find(site=>site.id===first[11].id)!;
  const nowCurrent = updatedOffer.sources.filter(source=>source.isCurrent);
  assert.equal(nowCurrent.length,1);
  assert.equal(nowCurrent[0].sourceKey,next[11].row.sourceKey);
  assert.equal(nowCurrent[0].sourceText,next[11].row.sourceText);
  assert.equal(nowCurrent[0].surveySourceSiteId,next[11].id);
  assert.equal(updatedOffer.surveyPrimary?.latestSiteId,next[11].id);
  assert.equal(updatedOffer.surveyPrimary?.reviewedSources,2);
  assert.equal(updatedOffer.surveyPrimary?.originalSourceKey,first[11].row.sourceKey);
  assert.equal(updatedOffer.version,commands[11].primaryVersion + 1);
  assert.equal(visible.find(site=>site.id===first[0].id)!.version,commands[0].primaryVersion);
  const direct = await listAcquisitionSites(sql,{...actionable,siteId:next[11].id});
  assert.deepEqual(direct.map(site=>site.id),[next[11].id]);
  const pagedIds:string[] = [];
  let after:string|null = null;
  for (let i=0;i<=visible.length;i++) {
    const page = await listAcquisitionSites(sql,{...actionable,after,limit:1});
    if (!page.length) break;
    assert.equal(page.length,1);
    after = page[0].id;
    pagedIds.push(after);
  }
  assert.deepEqual(pagedIds,visible.map(site=>site.id));
  const archive = await listAcquisitionSites(sql);
  assert.equal(archive.length,24);
  const storedSources = archive.flatMap(site=>site.sources);
  assert.deepEqual(new Set(storedSources.map(source=>source.sourceKey)),new Set([...originalRows,...nextRows].map(row=>row.sourceKey)));
  assert.equal(archive.some(site=>site.history.length),false);
  assert.deepEqual(new Set((await sql.query<{site_id:string}>("SELECT site_id FROM acq_cases")).rows.map(row=>row.site_id)),
    new Set(first.map(site=>site.id)));
  const replay = await importAcquisitionRecords(sql,"fixture-intake","relay-replay",{records:nextRows},"gmail");
  assert.equal(replay.imported,0);
  assert.equal(replay.unchanged,12);
  assert.equal((await listAcquisitionSites(sql,actionable)).length,12);
});

test("a second reviewer must refresh after a correction and cannot chain to a different suite or reverse the pair", async t=>{
  const sql = await database(t);
  const [first] = await seed(sql,"first",[option(1,0)]);
  const [second] = await seed(sql,"second",[option(2,0,{rent:"20"})]);
  const [third,otherSuite] = await seed(sql,"third",[option(3,0,{rent:"21"}),option(3,1,{suite:"2"})]);
  const stale = await command(sql,first,third);
  const firstReview = await command(sql,first,second);
  await assert.rejects(review(sql,"wrong-source",{...firstReview,incomingKey:first.row.sourceKey}));
  await assert.rejects(review(sql,"wrong-revision",{...firstReview,incomingRevision:hash("unknown-revision")}));
  assert.equal((await review(sql,"correct",firstReview)).kind,"correction");
  await assert.rejects(review(sql,"stale",stale));
  await assert.rejects(review(sql,"wrong-predecessor",await command(sql,first,third)));
  await assert.rejects(review(sql,"cycle",await command(sql,second,first)));
  await assert.rejects(review(sql,"rehome-reviewed",await command(sql,otherSuite,second)));
  assert.equal((await review(sql,"next",await command(sql,first,third,second))).kind,"correction");
  assert.equal((await surveyOptionHistory(sql,first.id)).entries.length,3);
  assert.deepEqual(new Set((await listAcquisitionSites(sql,actionable)).map(site=>site.id)),new Set([first.id,otherSuite.id]));
});

test("two suites at the same street remain actionable even if a reviewer asserts the same offer", async t=>{
  const sql = await database(t);
  const [first] = await seed(sql,"suite-one",[option(1,0,{suite:"1"})]);
  const [second] = await seed(sql,"suite-two",[option(2,0,{suite:"2"})]);
  await assert.rejects(review(sql,"distinct-suites",await command(sql,first,second)));
  assert.equal((await listAcquisitionSites(sql,actionable)).length,2);
});

test("compact suite identifiers found only in the offered excerpt still distinguish different spaces", async t=>{
  const sql = await database(t);
  const row = (day:number,index:number,space:string) => {
    const original = option(day,index);
    const address = (100 + index) + " Example Road";
    return {...original,address,siteName:address,sourceText:address + "\nOffered premises: " + space};
  };
  const first = await seed(sql,"earlier",[row(1,0,"Suite #101"),row(1,1,"Unit#A")]);
  const next = await seed(sql,"later",[row(2,0,"Suite #102"),row(2,1,"Unit#B")]);
  for (const [i,incoming] of next.entries()) {
    await assert.rejects(review(sql,"different-space-" + i,await command(sql,first[i],incoming)),/suite match/i);
  }
  assert.equal((await listAcquisitionSites(sql,actionable)).length,4);
});

test("an independent case, decision, release, photo, site link, identity review, verification or additional source keeps its own queue row", async t=>{
  const sql = await database(t);
  const guards = [
    async (row:Bound) => addCase(sql,row.id),
    async (row:Bound) => decideAcquisition(sql,"fixture-reviewer","decision",{siteId:row.id,expectedVersion:1,decision:"hold",reason:"Independent review."}),
    async (row:Bound) => sql.query(`INSERT INTO acq_source_summaries(source_system,source_key,site_id,public_id,payload,summary_version)
      VALUES('gmail',$1,$2,gen_random_uuid(),'{}',1)`,[row.row.sourceKey,row.id]),
    async (row:Bound) => sql.query(`INSERT INTO acq_property_photos(id,site_id,site_version,source_system,source_key,source_revision,
      category,caption,attribution,recorded_by,width,height,image_bytes)
      VALUES(gen_random_uuid(),$1,1,'gmail',$2,$3,'Other','Fixture','Test','fixture-reviewer',1,1,decode('ff','hex'))`,[row.id,row.row.sourceKey,row.row.revision]),
    async (row:Bound) => sql.query(`INSERT INTO acq_property_links(acquisition_site_id,revision,action,place_id,distributed_site_id,
      distributed_version,identity_digest,referral_digest,acquisition_version,actor,reason)
      VALUES($1,1,'link',$1,'fixture-distributed',1,'fixture-identity','fixture-referral',1,'fixture-reviewer','Evidence reviewed')`,[row.id]),
    async (row:Bound, primary:Bound) => sql.query(`INSERT INTO acq_identity_reviews(left_site,right_site,revision,action,relation,reason,actor)
      VALUES(LEAST($1::uuid,$2::uuid),GREATEST($1::uuid,$2::uuid),1,'set','same_place','Location verified','fixture-reviewer')`,[row.id,primary.id]),
    async (row:Bound) => sql.query(`INSERT INTO acq_property_verifications(site_id,audience,site_version,intended_use,criterion,revision,payload,recorded_by)
      VALUES($1,'reviewers',1,'Vehicle parking','Access',1,'{}','fixture-reviewer')`,[row.id]),
    async (row:Bound) => addAcquisitionEvidence(sql,"fixture-reviewer","manual",{siteId:row.id,expectedVersion:1,
      record:{sourceSystem:"manual",sourceKey:"independent-visit",revision:"1",observedAt:row.row.observedAt,
        market:"Example City",siteName:"Independent visit"}}),
  ];
  const first = await seed(sql,"originals",guards.map((_,i)=>option(1,i)));
  const next = await seed(sql,"revisions",guards.map((_,i)=>option(2,i)));
  for (const [i,guard] of guards.entries()) {
    await guard(next[i],first[i]);
    await assert.rejects(review(sql,"guard-" + i,await command(sql,first[i],next[i])));
  }
  assert.equal((await listAcquisitionSites(sql,actionable)).length,guards.length * 2);
});

test("later independent work resurfaces a reviewed incoming row without deleting original evidence", async t=>{
  const sql = await database(t);
  const [original] = await seed(sql,"first",[option(1,0)]);
  const [later] = await seed(sql,"second",[option(2,0)]);
  await review(sql,"reviewed",await command(sql,original,later));
  assert.equal((await listAcquisitionSites(sql,actionable)).length,1);
  await addCase(sql,later.id);
  const visible = await listAcquisitionSites(sql,actionable);
  assert.deepEqual(new Set(visible.map(site=>site.id)),new Set([original.id,later.id]));
  assert.equal((await surveyOptionHistory(sql,original.id)).entries.length,2);
});

test("an unreviewed newer native revision resurfaces the member and preserves the earlier review", async t=>{
  const sql = await database(t);
  const [original] = await seed(sql,"original",[option(1,0)]);
  const [member] = await seed(sql,"member",[option(2,0,{rent:"21"})]);
  await review(sql,"review",await command(sql,original,member));
  const [accepted]=await listAcquisitionSites(sql,actionable);
  assert.equal(accepted.sources[0].sourceText,member.row.sourceText);
  const updated = {...option(3,0,{rent:"24"}),sourceKey:member.row.sourceKey,sourceUrl:member.row.sourceUrl};
  const delivered = await importAcquisitionRecords(sql,"fixture-intake","new-source-version",{records:[updated]},"gmail");
  assert.deepEqual(delivered.sites,[member.id]);
  const reopened=await listAcquisitionSites(sql,actionable);
  assert.equal(reopened.length,2);
  const pinned=reopened.find(site=>site.id===original.id)!;
  assert.equal(pinned.surveyPrimary?.needsReview,true);
  assert.equal(pinned.version,accepted.version);
  assert.equal(pinned.sources[0].isCurrent,true);
  assert.equal(pinned.sources[0].revision,member.row.revision);
  assert.equal(pinned.sources[0].sourceText,member.row.sourceText);
  assert.equal(reopened.find(site=>site.id===member.id)?.sources[0].sourceText,updated.sourceText);
  const retained = await surveyOptionHistory(sql,original.id);
  assert.equal(retained.entries.find(entry=>entry.siteId===member.id)?.revision,member.row.revision);
});

test("secondary options from reviewed attachments compare their commercial fields across different recovery manifests", async t=>{
  const sql = await database(t);
  async function recovered(day:number, askingRent:string):Promise<Bound> {
    const base = option(day,0);
    const sourceItem = hash("manifest-mail-" + day) + "/2/" + hash("attachment-row-" + day).slice(0,24);
    // Operators recovered all three attachments on one day. The original received dates order the offers.
    const reviewedAt = "2026-02-01T00:00:00.000Z";
    const row = {...base,observedAt:reviewedAt,sourceUpdatedAt:reviewedAt,sourceText:base.address + " offered for lease.",
      sourceKey:sourceItem + "/option/" + hash("recovered-option-" + day).slice(0,24),
      facts:{...base.facts, "Asking rent":askingRent, "Reviewed by":"reviewer-" + day,
        "Option identifier":"local-id-" + day,"Review source item":sourceItem,"Review reason":"Reviewed attachment " + day}};
    const result = await importAcquisitionRecords(sql,"fixture-custodian","manifest-" + day,{records:[row]});
    return {id:result.sites[0],row};
  }
  const first = await recovered(1,"18");
  const repeated = await recovered(2,"18");
  const changed = await recovered(3,"19");
  assert.equal((await review(sql,"same-terms",await command(sql,first,repeated))).kind,"repeat");
  const preview = await previewSurveyOptions(sql,first.id,changed.id);
  const candidate = preview.options[0].candidates[0];
  assert.equal(candidate.predecessor.siteId,repeated.id);
  assert.deepEqual(candidate.changes,[{field:"Source field · Asking rent",before:"18",after:"19"}]);
  assert.equal((await review(sql,"changed-terms",await command(sql,first,changed,repeated))).kind,"correction");
  assert.equal((await listAcquisitionSites(sql,actionable)).length,1);
});

test("an automatic pin can be grouped while an explicit address request keeps its own row both queued and completed", async t=>{
  const sql = await database(t);
  const environment = process.env.ACQUISITION_CENSUS_AUTOMATIC;
  process.env.ACQUISITION_CENSUS_AUTOMATIC = "0";
  t.after(()=>{ if (environment===undefined) delete process.env.ACQUISITION_CENSUS_AUTOMATIC; else process.env.ACQUISITION_CENSUS_AUTOMATIC=environment; });
  const addressRow = (day:number,row:number) => {
    const original = option(day,row);
    const address = (110 + row) + " Example Street, Phoenix, AZ 85001";
    return {...original,siteName:address,address,sourceText:address + " offered as a whole building.",market:"Phoenix"};
  };
  const first = await seed(sql,"originals",[addressRow(1,0),addressRow(1,1)]);
  const later = await seed(sql,"incoming",[addressRow(2,0),addressRow(2,1)]);
  const autoHash = (await readLocation(sql,later[0].id,null,true)).addressHash!;
  const manualHash = (await readLocation(sql,later[1].id,null,true)).addressHash!;
  assert.ok(autoHash && manualHash && autoHash!==manualHash);
  const request = (siteId:string,addressHash:string) => {
    const body = {siteId,provider:"us-census",addressHash};
    return withAcquisitionReceipt(sql,"fixture-reviewer","location-request",siteId,body,tx=>queueLocation(tx,siteId,null,addressHash));
  };
  const point = async () => ({latitude:33.4,longitude:-112.1});
  await review(sql,"initial-manual-pair",await command(sql,first[1],later[1]));
  assert.equal((await listAcquisitionSites(sql,actionable)).length,3);
  assert.equal((await request(later[1].id,manualHash)).queued,true);
  assert.equal((await listAcquisitionSites(sql,actionable)).length,4);
  assert.equal((await runLocationJobs(sql,false,point)).matched,1);
  assert.equal((await sql.query("SELECT 1 FROM acq_location_jobs WHERE site_id=$1",[later[1].id])).rows.length,0);
  assert.equal((await listAcquisitionSites(sql,actionable)).length,4);
  assert.equal((await runLocationJobs(sql,true,point)).matched,3);
  // The canonical site shares this address fingerprint. Its receipt must never protect a different site.
  assert.equal((await request(first[0].id,autoHash)).queued,false);
  await review(sql,"automatic-match",await command(sql,first[0],later[0]));
  assert.deepEqual(new Set((await listAcquisitionSites(sql,actionable)).map(site=>site.id)),new Set([first[0].id,first[1].id,later[1].id]));
});

test("withdrawing only the latest review restores earlier terms, retains both records, and replays safely", async t=>{
  const sql = await database(t);
  const [first] = await seed(sql,"first",[option(1,0)]);
  const [second] = await seed(sql,"second",[option(2,0,{rent:"20"})]);
  const [third] = await seed(sql,"third",[option(3,0,{rent:"22"})]);
  await review(sql,"second-offer",await command(sql,first,second));
  await review(sql,"third-offer",await command(sql,first,third,second));
  const history = await surveyOptionHistory(sql,first.id);
  const undo = (siteId:string) => {
    const entry = history.entries.find(row=>row.siteId===siteId)!;
    return {primaryId:first.id, incomingId:siteId, reviewId:entry.reviewId!, primaryVersion:history.primaryVersion,
      incomingVersion:entry.version, reason:"Reopened for independent review."};
  };
  const withdraw = (key:string, body:ReturnType<typeof undo>) => withAcquisitionReceipt(sql,"fixture-reviewer","survey-withdrawal",key,body,
    tx=>withdrawSurveyReview(tx,"fixture-reviewer",body));
  await assert.rejects(withdraw("out-of-order",undo(second.id)),/latest/i);
  await assert.rejects(withdraw("stale",{...undo(third.id),primaryVersion:history.primaryVersion-1}),/changed/i);
  await withdraw("confirmed",undo(third.id));
  assert.equal((await withdraw("confirmed",undo(third.id))).replayed,true);
  const visible = await listAcquisitionSites(sql,actionable);
  assert.deepEqual(new Set(visible.map(site=>site.id)),new Set([first.id,third.id]));
  assert.equal(visible.find(site=>site.id===first.id)?.sources.find(source=>source.isCurrent)?.sourceText,second.row.sourceText);
  const received = await surveyOptionHistory(sql,first.id);
  assert.equal(received.entries.length,3);
  const last = received.entries.find(entry=>entry.siteId===third.id)!;
  assert.equal(last.active,false);
  assert.equal(last.withdrawal?.actor,"fixture-reviewer");
  assert.equal(last.withdrawal?.reason,undo(third.id).reason);
  assert.equal((await listAcquisitionSites(sql)).length,3);
});

test("withdrawing an unchanged repeat invalidates the old preview even when a caller resubmits with a fresh receipt key", async t=>{
  const sql = await database(t);
  const [original] = await seed(sql,"first",[option(1,0)]);
  const [member] = await seed(sql,"second",[option(2,0)]);
  const old = await command(sql,original,member);
  assert.equal((await review(sql,"review",old)).kind,"repeat");
  const history = await surveyOptionHistory(sql,original.id);
  const entry = history.entries.find(row=>row.siteId===member.id)!;
  const body = {primaryId:original.id, incomingId:member.id, reviewId:entry.reviewId!, primaryVersion:history.primaryVersion,
    incomingVersion:entry.version, reason:"Reviewer withdrew the unchanged repeat."};
  await withAcquisitionReceipt(sql,"fixture-reviewer","survey-withdrawal","withdraw",body,tx=>withdrawSurveyReview(tx,"fixture-reviewer",body));
  assert.equal((await review(sql,"review",old)).replayed,true);
  await assert.rejects(review(sql,"stale-new-key",old),/changed/i);
  assert.equal((await listAcquisitionSites(sql,actionable)).length,2);
  const refreshed = await command(sql,original,member);
  assert.ok(refreshed.primaryVersion>old.primaryVersion && refreshed.incomingVersion>old.incomingVersion);
  assert.equal((await review(sql,"freshly-reviewed",refreshed)).kind,"repeat");
  assert.equal((await listAcquisitionSites(sql,actionable)).length,1);
});

test("private intake remains readable while the survey migration is awaiting deployment", async t=>{
  const sql = await memorySql(t);
  await sql.exec(await readFile("db/migrations/040_acquisition_workspace.sql","utf8"));
  const [first] = await seed(sql,"first",[option(1,0)]);
  const [second] = await seed(sql,"second",[option(2,0)]);
  assert.equal(await surveySchemaReady(sql),false);
  const rows = await listAcquisitionSites(sql,actionable);
  assert.deepEqual(new Set(rows.map(site=>site.id)),new Set([first.id,second.id]));
  assert.ok(rows.every(site=>site.sources.length===1 && !site.surveyPrimary));
});

test("a changed native primary invalidates its terms and records the exact predecessor after a new review",async t=>{
  const sql=await database(t);
  const [primary]=await seed(sql,"start",[option(1,0)]);
  const [member]=await seed(sql,"member",[option(2,0,{rent:"20"})]);
  await review(sql,"change",await command(sql,primary,member));
  const [accepted]=await listAcquisitionSites(sql,actionable);
  const newNative={...option(3,0,{rent:"23"}),sourceKey:primary.row.sourceKey,sourceUrl:primary.row.sourceUrl};
  await importAcquisitionRecords(sql,"fixture-intake","changed-native",{records:[newNative]},"gmail");
  const updated=(await listAcquisitionSites(sql,actionable)).find(site=>site.id===primary.id)!;
  assert.equal(updated.sources[0].sourceText,newNative.sourceText);
  assert.equal(updated.surveyPrimary?.needsReview,true);
  assert.ok(updated.version>accepted.version);
  await assert.rejects(decideAcquisition(sql,"fixture-reviewer","stale-decision",{
    siteId:primary.id,expectedVersion:accepted.version,decision:"hold",reason:"Stale version",
  }),/changed/i);
  const history=await surveyOptionHistory(sql,primary.id), current=history.entries.at(-1)!;
  const withdraw={primaryId:primary.id,incomingId:member.id,reviewId:current.reviewId!,
    primaryVersion:updated.version,incomingVersion:current.version,reason:"Reopen changed source."};
  await withAcquisitionReceipt(sql,"fixture-reviewer","withdraw-native","undo",withdraw,
    tx=>withdrawSurveyReview(tx,"fixture-reviewer",withdraw));
  const [next]=await seed(sql,"next",[option(4,0,{rent:"23"})]);
  await review(sql,"new-review",await command(sql,{id:primary.id,row:newNative},next));
  const last=(await surveyOptionHistory(sql,primary.id)).entries.at(-1)!;
  assert.equal(last.kind,"repeat");
  assert.deepEqual(last.predecessor,{siteId:primary.id,key:newNative.sourceKey,revision:newNative.revision,sourceUrl:newNative.sourceUrl});
});

test("survey cursors bound the serialized response and detect a change to a later page",async t=>{
  const sql=await database(t);
  const rows=(day:number)=>Array.from({length:6},(_,i)=>option(day,i));
  const first=await seed(sql,"start",rows(1)), later=await seed(sql,"later",rows(2));
  const preview=await previewSurveyOptions(sql,first[0].id,later[0].id);
  const page=surveyReadPage(preview.options.map(previewPageRow),"preview",null,"3");
  assert.equal(page.total,6);
  assert.equal(page.items.length,3);
  assert.ok(page.nextCursor);
  const tail=surveyReadPage(preview.options,"preview",page.nextCursor,"3");
  assert.equal(tail.nextCursor,null);
  assert.deepEqual([...page.items,...tail.items].map(row=>row.incoming.siteId),preview.options.map(row=>row.incoming.siteId));
  await addCase(sql,later[5].id);
  const changed=await previewSurveyOptions(sql,first[0].id,later[0].id);
  assert.throws(()=>surveyReadPage(changed.options,"preview",page.nextCursor,"3"),/changed while loading/);
  assert.throws(()=>surveyReadPage(preview.options,"different survey",page.nextCursor,"3"),/changed while loading/);
  const large=Array.from({length:10},(_,i)=>({seq:i,quotedEvidence:"x".repeat(200000)}));
  const bytes=surveyReadPage(large,"history",null,null);
  assert.equal(bytes.items.length,3);
  assert.ok(Buffer.byteLength(JSON.stringify(bytes))<768*1024);
  const row=structuredClone(preview.options[0]), pair=row.candidates[0];
  const facts=Object.fromEntries(Array.from({length:80},(_,i)=>["Field "+i,"\u0001".repeat(2000)]));
  row.incoming.facts=facts; pair.primary.facts=facts; pair.predecessor.facts=facts;
  pair.changes=[{field:"Source field · Example",before:"prior quote",after:"current quote"}];
  const compact=previewPageRow(row);
  assert.ok(Buffer.byteLength(JSON.stringify(compact))<768*1024);
  assert.deepEqual(compact.candidates[0].changes,pair.changes);
  assert.equal(compact.incoming.sourceUrl,row.incoming.sourceUrl);
});

test("a corrected survey pin reopens physical verification and new inspections cover the corrected premises",async t=>{
  const sql=await database(t);
  const geo=(day:number,pin:string,rent="18")=>{const o=option(day,1,{rent});return {...o,sourceText:o.sourceText+"\nCoordinates: "+pin};};
  const [original]=await seed(sql,"original",[geo(1,"33.5,-112.1")]);
  const [repeat]=await seed(sql,"repeat",[geo(2,"33.5,-112.1")]);
  const [price]=await seed(sql,"new-rent",[geo(3,"33.5,-112.1","20")]);
  const [incoming]=await seed(sql,"incoming",[geo(4,"33.6,-112.2","20")]);
  const identity=async()=>(await researchReferralIdentities(sql,[original.id]))[0];
  const finding={state:"verified" as const,asOf:"2026-01-03",note:"Measured bay width at the offered building.",
    source:"Site visit",sourceUrl:null,method:"site-inspection" as const,nextSource:null};
  const save=async (key:string,expectedRevision:number)=>{
    const {rows:[{version}]}=await sql.query<{version:number}>("SELECT version FROM acq_sites WHERE id=$1",[original.id]);
    return saveVerification(sql,"reviewer",key,{siteId:original.id,siteVersion:version,use:"service",criterion:"service-bays",expectedRevision,finding},null);
  };
  const fresh=async()=>(await readVerifications(sql,original.id,"service",null,null,null)).rows[0].currentSource;
  await save("inspection",0);
  const first=await identity();
  assert.equal(await fresh(),true);
  assert.equal((await review(sql,"review-repeat",await command(sql,original,repeat))).kind,"repeat");
  assert.equal((await identity()).digest,first.digest);
  assert.equal(await fresh(),true);
  assert.equal((await review(sql,"new-price",await command(sql,original,price,repeat))).kind,"correction");
  assert.equal((await identity()).digest,first.digest);
  assert.equal(await fresh(),true);
  assert.equal((await review(sql,"review-pin",await command(sql,original,incoming,price))).kind,"correction");
  const comparison=(await compareResearchReferrals(sql,original.id,repeat.id)).find(row=>row.id===original.id)!;
  assert.equal(comparison.sources[0].url,incoming.row.sourceUrl);
  assert.deepEqual(comparison.sources[0].fields.find(f=>f.field==="coordinates")?.value,"33.6,-112.2");
  assert.notEqual((await identity()).digest,first.digest);
  assert.equal(await fresh(),false);
  await save("reinspect",1);
  assert.equal(await fresh(),true);
  await addCase(sql,incoming.id);
  assert.equal((await identity()).eligible,false);
  assert.equal(await fresh(),false);
  const history=await surveyOptionHistory(sql,original.id);
  const entry=history.entries.find(row=>row.siteId===incoming.id)!;
  const withdraw={primaryId:original.id,incomingId:incoming.id,reviewId:entry.reviewId!,primaryVersion:history.primaryVersion,
    incomingVersion:entry.version,reason:"Reopened as an independent offer."};
  await withAcquisitionReceipt(sql,"reviewer","survey-withdrawal","undo",withdraw,tx=>withdrawSurveyReview(tx,"reviewer",withdraw));
  assert.equal((await identity()).digest,first.digest);
  assert.equal(await fresh(),false);
  await save("inspect-restored-premises",2);
  assert.equal(await fresh(),true);
});
