import assert from "node:assert/strict";
import test from "node:test";
import {matchesWorkingLink, workingEconomicsHref} from "../../lib/charging/evidence";

const working={mixId:"court & drive",layoutRevision:"rev/2+east"};

test("a saved cost link pins the layout and revision without changing its map return path",()=>{
  const back="/?spaces=1&mix=court%20%26%20drive#drawing";
  const url=new URL(workingEconomicsHref("example",working.mixId,back,working.layoutRevision),"https://example.org");
  const params=url.searchParams;
  assert.equal(url.pathname,"/charging");
  assert.equal(url.hash,"#cost");
  assert.equal(params.get("site"),"example");
  assert.equal(params.get("basis"),"working");
  assert.equal(params.get("returnTo"),back);
  assert.equal(params.get("layout"),working.mixId);
  assert.equal(params.get("layoutRevision"),working.layoutRevision);
  assert.equal(matchesWorkingLink(working,params.get("layout"),params.get("layoutRevision"),working.layoutRevision),true);
});

test("a missing, replaced or superseded drawing cannot be substituted on a saved cost link",()=>{
  const {mixId,layoutRevision}=working;
  assert.equal(matchesWorkingLink(undefined,mixId,layoutRevision),false);
  assert.equal(matchesWorkingLink(working,"other",layoutRevision),false);
  assert.equal(matchesWorkingLink(working,mixId,"rev/1"),false);
  assert.equal(matchesWorkingLink(working,mixId,layoutRevision,"rev/3"),false);
  assert.equal(matchesWorkingLink(working,"",layoutRevision),false);
  assert.equal(matchesWorkingLink(working,mixId,""),false);
});

test("legacy saved cost links still resolve by mix and reject a known drawing mismatch",()=>{
  const url=new URL(workingEconomicsHref("example",working.mixId),"https://example.org");
  assert.equal(url.searchParams.has("layoutRevision"),false);
  assert.equal(matchesWorkingLink(working,working.mixId,null,working.layoutRevision),true);
  assert.equal(matchesWorkingLink(working,working.mixId,null,"rev/3"),false);
});
