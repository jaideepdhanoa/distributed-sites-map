import assert from "node:assert/strict";
import test from "node:test";

test("only the pinned open PR from this repository and reviewed head passes", async () => {
  const { candidate, vettedHead } = await import("../../scripts/protected-preview-readback.mjs");
  const repo = {full_name:"jaideepdhanoa/distributed-sites-map"};
  const pr = {number:candidate.pr,state:"open",base:{ref:"main",repo},head:{ref:candidate.ref,repo,sha:candidate.sha}};
  assert.ok(vettedHead(pr,candidate.sha));
  assert.ok(!vettedHead({...pr,state:"closed"},candidate.sha));
  assert.ok(!vettedHead({...pr,head:{...pr.head,repo:{full_name:"other/fork"}}},candidate.sha));
  assert.ok(!vettedHead({...pr,head:{...pr.head,sha:"other"}},candidate.sha));
  assert.ok(!vettedHead(pr,"other"));
});
test("the preview browser accepts only specified same-origin reads", async () => {
  const { allowedRead, candidate } = await import("../../scripts/protected-preview-readback.mjs");
  assert.ok(allowedRead(candidate.origin+"/api/data/sites/WB-PHX-9001","GET"));
  assert.ok(allowedRead(candidate.origin+"/_next/static/file.js","GET"));
  for (const path of ["/api/cron/search","/api/data/revalidate","/api/login","/api/changes","/api/actions/accounts"]) {
    assert.equal(allowedRead(candidate.origin+path,"GET"),false);
  }
  assert.equal(allowedRead(candidate.origin+"/api/queue","POST"),false);
  assert.equal(allowedRead("https://distributedsites.com/api/data/sites","GET"),false);
  assert.equal(allowedRead(candidate.origin+".example.invalid/api/me","GET"),false);
});
