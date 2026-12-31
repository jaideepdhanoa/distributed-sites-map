import test from "node:test";
import assert from "node:assert/strict";
import {releaseReadTimeout} from "../../scripts/signed-in-release-reader.mjs";

test("only opted-in full inventory checks get the longer read budget",()=>{
  const url=path=>new URL(path,"https://example.org");
  for(const path of ["/api/data/deals","/api/data/selection-review","/api/data/space-options?view=portfolio&verifyReviewCoverage=1",
      "/api/data/space-options?view=map","/api/data/space-options?view=browser-ground-coverage"]) {
    assert.equal(releaseReadTimeout(url(path),25000),25000);
    assert.equal(releaseReadTimeout(url(path),25000,90000),90000);
    assert.equal(releaseReadTimeout(url(path),110000,90000),110000);
  }
  for(const path of ["/api/data/space-options?site=test&view=portfolio","/api/data/space-options?view=filed&site=test",
      "/api/data/space-options?view=browser-queue","/api/data/photos/fixture.jpg","/api/actions/field-visits","/api/login"]) {
    assert.equal(releaseReadTimeout(url(path),45000,90000),45000);
  }
});
