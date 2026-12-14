import assert from "node:assert/strict";
import test from "node:test";
import { listAudit } from "../../lib/actions/audit";
import { migrate } from "../../lib/actions/migrate";
import { readNativeVisits, saveNativeVisit } from "../../lib/actions/nativeVisits";
import { InputError } from "../../lib/actions/text";
import { PolicyError } from "../../lib/policy/banned";
import { nativeVisitCommand } from "../../lib/selection/nativeVisit";
import type { VisitEvidence } from "../../lib/selection/visitEvidence";
import { memorySql } from "../helpers/sql";

const siteId = "PIPE-PHX-9998";
const scopeKey = "test-layout-revision";
const site = {eligible:true,scopeKeys:[scopeKey]};
const evidence:VisitEvidence = {
  scopeKey, asOf:"2025-02-21", source:"Sample dated drawings and utility letter", note:"Peak access tested.",
  access:"verified", staffing:"verified", power:"verified", rights:"verified", condition:"verified",
  posts:1, conversion:0, displaced:0, availableKw:1200, availableOn:"2025-04-01", neededOn:"2025-05-01", utilityQuote:0,
};
const booking = {status:"Ready to arrange", condition:"Example visit approved.", confirmedDate:"2025-03-01"} as const;
const request = () => new Request("https://example.test/api/actions/field-visits", {headers:{"Idempotency-Key":crypto.randomUUID()}});
const status = (code:number) => (err:unknown) => err instanceof InputError && err.status === code;

test("the screening command requires a scoped, dated finding without client attribution or clearance", () => {
  const input = {siteId,expectedVersion:0,evidence};
  assert.deepEqual(nativeVisitCommand.parse(input),input);
  for (const override of [{version:1},{actor:"someone"},{source:" "},{scopeKey:""},{asOf:"2025-02-31"},{power:"yes"},
    {availableKw:undefined},{availableOn:undefined},{neededOn:undefined},{utilityQuote:undefined},
    {conversion:undefined},{displaced:undefined},{posts:0}]) {
    assert.equal(nativeVisitCommand.safeParse({...input,evidence:{...evidence,...override}}).success,false);
  }
  assert.equal(nativeVisitCommand.safeParse({...input,booking}).success,false);
  assert.equal(nativeVisitCommand.safeParse({siteId,expectedVersion:0,booking:{...booking,evidenceVersion:1}}).success,false);
});

test("reviewer evidence replays safely, locks to a live scenario and preserves visit dates across revisions", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const input = {siteId,expectedVersion:0,evidence};
  const key = request();
  const save = (body=input) => saveNativeVisit(sql,key,"reviewer","reviewer",body,site);
  for (const role of ["viewer","contributor"] as const) {
    await assert.rejects(saveNativeVisit(sql,request(),role,role,input,site),status(403));
  }
  await assert.rejects(saveNativeVisit(sql,request(),"reviewer","reviewer",input,{eligible:false}),status(404));
  await assert.rejects(saveNativeVisit(sql,request(),"reviewer","reviewer",input,{eligible:true,scopeKeys:[]}),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"reviewer","reviewer",{siteId,expectedVersion:0,booking},site),status(409));
  const disallowed = ["555","000","1234"].join("-");
  for (const field of ["source","note"]) {
    await assert.rejects(save({...input,evidence:{...evidence,[field]:disallowed}}),PolicyError);
  }
  const first = await save();
  assert.deepEqual(await save(),first);
  assert.equal(first.evidence?.actor,"reviewer");
  assert.equal(first.evidence?.version,1);
  assert.equal(first.booking,null);
  assert.equal(first.choice,null);
  await assert.rejects(save({...input,evidence:{...evidence,note:"Changed."}}),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"reviewer","reviewer",input,site),status(409));
  const current = {...site,clearedScopeKey:scopeKey,evidenceVersion:1};
  const ready = {siteId,expectedVersion:1,booking};
  for (const unavailable of [site,{...current,hold:"Check availability."},{...current,clearedScopeKey:"changed"},
    {...current,evidenceVersion:0}]) {
    await assert.rejects(saveNativeVisit(sql,request(),"reviewer","reviewer",ready,unavailable),status(409));
  }
  const booked = await saveNativeVisit(sql,request(),"coordinator","reviewer",ready,current);
  assert.equal(booked.booking?.evidenceVersion,1);
  assert.equal(booked.booking?.confirmedDate,booking.confirmedDate);
  assert.deepEqual(booked.evidence,first.evidence);
  const selected = await saveNativeVisit(sql,request(),"visitor","contributor",{
    siteId,expectedVersion:2,choice:{decision:"Visit",preferredDate:"2025-03-01",note:null},
  },site);
  assert.deepEqual(selected.evidence,first.evidence);
  const updated = await saveNativeVisit(sql,request(),"other","reviewer",{
    siteId,expectedVersion:3,evidence:{...evidence,access:"blocked",note:"Gate no longer available."},
  },{...site,hold:"Keep this site on hold."});
  assert.deepEqual(updated.booking,booked.booking);
  assert.deepEqual(updated.choice,selected.choice);
  assert.equal(updated.evidence?.version,4);
  assert.notEqual(updated.evidence?.version,updated.booking?.evidenceVersion);
  await assert.rejects(saveNativeVisit(sql,request(),"coordinator","reviewer",{...ready,expectedVersion:4},current),status(409));
  assert.deepEqual((await readNativeVisits(sql,siteId))[siteId],updated);
  assert.equal((await sql.query("SELECT id FROM audit_log WHERE action='field.visit'")).rows.length,4);
  assert.equal((await listAudit(sql)).some(a=>a.action==="field.visit"),false);
});
