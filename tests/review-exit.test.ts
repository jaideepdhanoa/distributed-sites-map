import assert from "node:assert/strict";
import test from "node:test";
import { exitReviewSearch } from "../lib/reviewExit.ts";

const live = "city=PHX&funnel=pipeline&review=1&i=1&qmarket=PHX&qstage=any&site=PIPE-PHX-0004";

test("one exit restores the page that opened review", () => {
  const prior = "city=PHX&funnel=pipeline&view=list";
  assert.equal(exitReviewSearch(live, prior), prior);
  assert.equal(exitReviewSearch(live, "?" + prior), prior);
});

test("an exit with no saved page leaves review and the site sheet", () => {
  const next = new URLSearchParams(exitReviewSearch(live, null));
  assert.equal(next.get("review"), null);
  assert.equal(next.get("i"), null);
  assert.equal(next.get("site"), null);
  assert.equal(next.get("city"), "PHX");
  assert.equal(next.get("qmarket"), "PHX");
});
