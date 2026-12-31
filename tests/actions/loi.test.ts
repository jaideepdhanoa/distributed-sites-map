import assert from "node:assert/strict";
import test from "node:test";
import { audit, listAudit } from "../../lib/actions/audit";
import { migrate } from "../../lib/actions/migrate";
import { InputError } from "../../lib/actions/text";
import { EXCLUDED_SITE_ID } from "../../lib/alerts/excluded";
import { newProposal } from "../../lib/loi/proposal";
import { loiAccess, parseLoiSave, readLoi, saveLoi, type LoiSource } from "../../lib/loi/server";
import { memorySql } from "../helpers/sql";

const site = "PIPE-LAS-9993";
const source: LoiSource = {site, linked:null, basis:"synthetic", selectedCase:null};
const data = newProposal("2026-01-01");
function request() {
  return new Request("https://example.test/api/loi",{method:"POST",headers:{"Idempotency-Key":crypto.randomUUID()}});
}
const status = (code:number) => (e:unknown) => e instanceof InputError && e.status === code;

test("internal LOI writes cannot supply authority, identity, approval or a different action",()=>{
  assert.equal(loiAccess("reviewer"),true);
  assert.equal(loiAccess("contributor"),false);
  assert.equal(loiAccess("viewer"),false);
  const input = {site, data, expectedRevision:0, sourceRevision:"a".repeat(24)};
  assert.deepEqual(parseLoiSave(input),input);
  for (const patch of [
    {site:EXCLUDED_SITE_ID},{site:"LAND-LAS-9993"},{expectedRevision:-1},{sourceRevision:"fake"},
    {actor:"someone"},{stage:"Offer"},{data:{...data,approved:true}},
    {data:{...data,options:[{...data.options[0],sent:{revision:1,record:"https://example.test/previous",date:"2026-01-01"}}]}},
    {data:{...data,options:[{...data.options[0],approvedBy:"someone"}]}},
  ]) assert.throws(()=>parseLoiSave({...input,...patch}),status(400));
});

test("internal drafts preserve private revisions and fail closed on stale inputs or competing saves",async t=>{
  const sql = await memorySql(t);
  await migrate(sql);
  const empty = await readLoi(sql,"reviewer",source);
  assert.equal(empty.revision,0);
  assert.equal(empty.data,null);
  await assert.rejects(readLoi(sql,"viewer",source),status(403));
  await assert.rejects(readLoi(sql,"reviewer",{...source,site:EXCLUDED_SITE_ID}),status(404));
  await assert.rejects(readLoi(sql,"reviewer",source,1),status(404));
  const cmd = parseLoiSave({site,data,expectedRevision:0,sourceRevision:empty.sourceRevision});
  const key = request();
  await assert.rejects(saveLoi(sql,key,"editor","contributor",source,cmd),status(403));
  await assert.rejects(saveLoi(sql,key,"editor","reviewer",source,{...cmd,site:"PIPE-LAS-9992"}),status(404));
  const first = await saveLoi(sql,key,"editor","reviewer",source,cmd);
  assert.equal(first.revision,1);
  assert.equal(first.stale,false);
  assert.deepEqual(first.data,data);
  assert.equal(first.history[0].actor,"editor");
  assert.match(first.history[0].at,/\+00:00$/);
  assert.deepEqual(await saveLoi(sql,key,"editor","reviewer",source,cmd),first);
  await assert.rejects(saveLoi(sql,key,"editor","reviewer",source,{...cmd,expectedRevision:1}),status(409));
  await assert.rejects(saveLoi(sql,request(),"second","reviewer",source,cmd),status(409));
  const next = {...cmd,expectedRevision:1,data:{...data,decision:"Revisit access."}};
  await assert.rejects(saveLoi(sql,request(),"second","reviewer",{...source,basis:"changed"},next),status(409));
  await assert.rejects(readLoi(sql,"reviewer",{...source,selectedCase:"unexpected:1"}),status(409));
  await audit(sql,{actorId:"field",targetKind:"deal",targetId:site,action:"field.visit",after:{version:1}});
  const changed = await readLoi(sql,"reviewer",source);
  assert.equal(changed.stale,true);
  assert.notEqual(changed.sourceRevision,empty.sourceRevision);
  await assert.rejects(saveLoi(sql,request(),"second","reviewer",source,next),status(409));
  const latest = await saveLoi(sql,request(),"second","reviewer",source,{...next,sourceRevision:changed.sourceRevision});
  assert.equal(latest.stale,false);
  assert.equal(latest.data?.decision,next.data.decision);
  assert.deepEqual(latest.history.map(h=>h.revision),[2,1]);
  const prior = await readLoi(sql,"reviewer",source,1);
  assert.deepEqual(prior.data,data);
  assert.equal(prior.canEdit,false);
  assert.equal(prior.stale,true);
  assert.equal((await readLoi(sql,"reviewer",{...source,site:"PIPE-LAS-9992"})).data,null);
  assert.equal((await listAudit(sql)).some(row=>row.action==="loi.draft"),false);
  assert.equal((await sql.query("SELECT 1 FROM events WHERE site_id=$1",[site])).rows.length,0);
  assert.equal((await sql.query("SELECT 1 FROM charging_site_case WHERE site_id=$1",[site])).rows.length,0);
  const receipts = (await sql.query("SELECT response FROM change_receipts WHERE actor IN ('editor','second')")).rows;
  assert.equal(receipts.length,2);
  assert.ok(receipts.every(r=>Object.keys(r.response).join(",")==="revision"));
});
