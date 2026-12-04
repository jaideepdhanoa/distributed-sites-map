import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { machineImportRole, scopedObservations } from "../../lib/acquisition/continuousIntake";

const scope = JSON.stringify({ sheets:["test-book:5"], asanaWorkspace:"10", asanaProject:"11", mailbox:"sample@example.test" });
const date = "2026-01-10T10:00:00.000Z";
const base = { sourceSystem:"asana", sourceKey:"12", revision:"v1", sourceUrl:"https://app.asana.com/1/10/project/11/task/12",
  siteName:"Forwarded property", market:"Sample", sourceUpdatedAt:date, observedAt:date, sourceText:"Offered parcel 333." };
const sheet = {...base, sourceSystem:"sheets", sourceKey:"test-book:5:id:100", sourceUrl:"https://docs.google.com/spreadsheets/d/test-book/edit#gid=5"};
const gmail = {...base, sourceSystem:"gmail", sourceKey:"a".repeat(64)+"/option/"+"b".repeat(24),
  sourceUrl:"https://mail.google.com/mail/u/sample%40example.test/#all/abc0123", facts:{"Property reference":"333"}};

test("source-only identities accept matching keys and URLs and cannot join or disclose observations",()=>{
  assert.equal(scopedObservations("queue",{records:[base,sheet]},scope).records.length,2);
  assert.equal(scopedObservations("gmail",{records:[gmail]},scope).records.length,1);
  for(const row of [gmail,{...base,sourceKey:"66"},{...base,visibility:"workspace"},{...base,identityKey:"merge"},
    {...base,sourceUrl:base.sourceUrl.replace("project/11","project/90")},{...sheet,sourceKey:"other:5:id:100"}, {...sheet,sourceUrl:sheet.sourceUrl.replace("#gid=5","#gid=6")}])
    assert.throws(()=>scopedObservations("queue",{records:[row]},scope));
  for(const row of [base,sheet,{...gmail,sourceUrl:gmail.sourceUrl.replace("sample%40","person%40")},{...gmail,address:"Other"},
    {...gmail,facts:{additional:"private"}},{...gmail,siteName:"unrelated information"},{...gmail,uses:["new"]}])
    assert.throws(()=>scopedObservations("gmail",{records:[row]},scope));
  assert.throws(()=>scopedObservations("queue",{action:"summaries",records:[base]},scope));
  assert.throws(()=>scopedObservations("queue",{records:Array(26).fill(base)},scope));
  assert.throws(()=>scopedObservations("gmail",{records:[gmail]},"{"));
  for (const malformed of [{mailbox:47},{sheets:[true]},{asanaWorkspace:null}]) {
    assert.throws(()=>scopedObservations("gmail",{records:[gmail]},JSON.stringify({...JSON.parse(scope),...malformed})),
      (error:unknown)=>!!error && typeof error === "object" && "status" in error && error.status === 403);
  }
});

test("a credential must select exactly one scope", t=>{
  const vars = ["ACQUISITION_QUEUE_TOKEN_SHA256","ACQUISITION_GMAIL_TOKEN_SHA256","ACQUISITION_IMPORT_TOKEN_SHA256"];
  const old = vars.map(k=>process.env[k]);
  t.after(()=>vars.forEach((k,i)=>{if(old[i]===undefined) delete process.env[k];else process.env[k]=old[i];}));
  for (const key of vars) delete process.env[key];
  const raw = "synthetic unit fixture";
  const token=raw.replaceAll(" ","-");
  const hash=createHash("sha256").update(token).digest("hex");
  const request = new Request("https://example.test",{headers:{Authorization:"Bearer "+token}});
  process.env.ACQUISITION_GMAIL_TOKEN_SHA256=hash;
  assert.equal(machineImportRole(request),"gmail");
  process.env.ACQUISITION_QUEUE_TOKEN_SHA256=hash;
  assert.equal(machineImportRole(request),null);
  delete process.env.ACQUISITION_GMAIL_TOKEN_SHA256;
  assert.equal(machineImportRole(request),"queue");
  process.env.ACQUISITION_IMPORT_TOKEN_SHA256=hash;
  assert.equal(machineImportRole(request),null);
});
