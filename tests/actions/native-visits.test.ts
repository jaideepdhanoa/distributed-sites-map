import assert from "node:assert/strict";
import test from "node:test";
import { listAudit } from "../../lib/actions/audit";
import { migrate } from "../../lib/actions/migrate";
import { readNativeVisits, saveNativeVisit } from "../../lib/actions/nativeVisits";
import { InputError } from "../../lib/actions/text";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";
import { nativeVisitCommand, nativeVisitAccess, type NativeVisitCommand } from "../../lib/selection/nativeVisit";
import { memorySql } from "../helpers/sql";

const siteId = "PIPE-PHX-9997";
const requested:NativeVisitCommand = {siteId,expectedVersion:0,choice:{decision:"Visit",preferredDate:"2026-12-11",note:"Measure the turning aisle."}};
const cleared:NativeVisitCommand = {siteId,expectedVersion:1,booking:{status:"Ready to arrange",condition:"Operator confirmed the access window.",confirmedDate:"2026-12-12",sourceRef:"CM-0001",sourceDate:"2026-12-05"}};
const site = {eligible:true};
function request() {
  return new Request("https://example.test/api/actions/field-visits",{headers:{"Idempotency-Key":crypto.randomUUID()}});
}
const status = (code:number) => (err:unknown) => err instanceof InputError && err.status === code;

test("strict commands and existing roles keep inputs in their visit scope", () => {
  assert.deepEqual(nativeVisitAccess("viewer"),{canChoose:false,canCoordinate:false});
  assert.deepEqual(nativeVisitAccess("contributor"),{canChoose:true,canCoordinate:false});
  assert.deepEqual(nativeVisitAccess("reviewer"),{canChoose:true,canCoordinate:true});
  assert.ok(nativeVisitCommand.safeParse(requested).success);
  assert.ok(nativeVisitCommand.safeParse({...cleared,booking:{...cleared.booking,sourceRef:"https://example.org/visit-evidence"}}).success);
  const invalid = [{...requested,stage:"Offer"}, {...requested,choice:{...requested.choice,actor:"other"}},
    {...requested,booking:cleared.booking}, {...requested,siteId:EXCLUDED_SITE_ID},
    {...requested,choice:{...requested.choice,preferredDate:"2025-02-30"}},
    {...cleared,booking:{...cleared.booking,status:"On hold"}},
    {...cleared,booking:{...cleared.booking,condition:"   "}},
    {...cleared,booking:{...cleared.booking,sourceRef:"javascript:alert(1)"}},
    {...cleared,booking:{...cleared.booking,sourceRef:null}},
    {...cleared,booking:{...cleared.booking,sourceDate:"2026-02-30"}}];
  for (const value of invalid) assert.equal(nativeVisitCommand.safeParse(value).success,false);
});

test("native site events separate authors, replay safely, reject stale and restricted writes, and read back both choices", async t => {
  const sql = await memorySql(t);
  await migrate(sql);
  const key = request();
  const saveChoice = (body=requested) => saveNativeVisit(sql,key,"visitor","contributor",body,site);
  const first = await saveChoice();
  assert.equal(first.version,1);
  assert.equal(first.choice?.actor,"visitor");
  assert.equal(first.choice?.preferredDate,"2026-12-11");
  assert.match(first.choice!.updatedAt,/\+00:00$/);
  assert.equal(first.booking,null);
  assert.deepEqual(await saveChoice(),first);
  await assert.rejects(saveChoice({...requested,choice:{...requested.choice,decision:"Maybe"}}),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"other","contributor",requested,site),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"reader","viewer",requested,site),status(403));
  await assert.rejects(saveNativeVisit(sql,request(),"visitor","contributor",cleared,site),status(403));
  await assert.rejects(saveNativeVisit(sql,request(),"coordinator","reviewer",cleared,{eligible:true,hold:"Offering is withdrawn."}),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"coordinator","reviewer",cleared,site),status(409));
  const bookingKey = request();
  const awaiting = {...cleared,booking:{...cleared.booking,status:"Evidence needed first" as const,confirmedDate:null}};
  const second = await saveNativeVisit(sql,bookingKey,"coordinator","reviewer",awaiting,site);
  assert.equal(second.version,2);
  assert.deepEqual(second.choice,first.choice);
  assert.equal(second.booking?.actor,"coordinator");
  assert.equal(second.booking?.confirmedDate,null);
  assert.equal(second.booking?.sourceRef,"CM-0001");
  assert.equal(second.booking?.sourceDate,"2026-12-05");
  assert.deepEqual(await saveNativeVisit(sql,bookingKey,"coordinator","reviewer",awaiting,{eligible:false}),second);
  assert.deepEqual(await readNativeVisits(sql),{[siteId]:second});
  const pass = {...requested,expectedVersion:2,choice:{decision:"Pass" as const,preferredDate:null,note:null}};
  const third = await saveNativeVisit(sql,request(),"visitor","contributor",pass,site);
  assert.deepEqual(third.booking,second.booking);
  assert.equal(third.choice?.preferredDate,null);
  await assert.rejects(saveNativeVisit(sql,request(),"coordinator","reviewer",{...cleared,expectedVersion:3},site),status(409));
  await assert.rejects(saveNativeVisit(sql,request(),"visitor","contributor",{...requested,siteId:"PIPE-LAS-9999"},{eligible:false}),status(404));
  await assert.rejects(saveNativeVisit(sql,new Request("https://example.test"),"visitor","contributor",requested,site),status(400));
  assert.equal((await sql.query("SELECT id FROM audit_log WHERE action='field.visit'")).rows.length,3);
  assert.equal((await listAudit(sql)).some(a=>a.action==="field.visit"),false);
});
