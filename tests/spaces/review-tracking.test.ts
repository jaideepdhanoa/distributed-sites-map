import assert from "node:assert/strict";
import test from "node:test";
import { displayReviewTracking, reconcileReview } from "../../lib/spaces/reviewTracking";

const first = "2026-01-01T00:00:00.000Z";
const later = "2026-01-03T00:00:00.000Z";
const attempt = "2026-01-03T00:03:00.000Z";
const changed = "2026-01-04T09:00:00.000Z";
const site = {id:"synthetic-property", inputVersion:"location-1"};

test("missing address, new inputs, completed review and repeated sweep have distinct timestamps", () => {
  const hold = reconcileReview(null, {...site, blocked:"Address withheld."}, first)!;
  assert.deepEqual([hold.status, hold.queuedAt, hold.lastAttemptAt, hold.reviewedAt], ["blocked", first, null, null]);
  const located = {...site, inputVersion:"location-2"};
  const queue = reconcileReview(hold, located, later)!;
  assert.equal(queue.firstSeenAt, first);
  assert.equal(queue.queuedAt, later);
  assert.equal(queue.reason, null);
  assert.equal(displayReviewTracking(queue, Date.parse(later) + 86_400_000).overdue, true);
  const passed = reconcileReview(queue, {...located, attemptedAt:attempt, receipt:{status:"reviewed", reviewedAt:attempt}}, attempt)!;
  assert.deepEqual([passed.status, passed.reviewSource, passed.reviewedAt, passed.lastAttemptAt],
    ["reviewed", "Ground photos", attempt, attempt]);
  assert.equal(reconcileReview(passed, {...located, receipt:{status:"reviewed", reviewedAt:attempt}}, changed), passed);
  const requeue = reconcileReview(passed, {...located, inputVersion:"updated-photo-or-promotion"}, changed)!;
  assert.deepEqual([requeue.status, requeue.queuedAt, requeue.reviewedAt], ["queued", changed, attempt]);
  assert.equal(reconcileReview(requeue, {...located, attemptedAt:changed, receipt:{status:"reviewed", reviewedAt:changed}}, changed), requeue);
  assert.equal(reconcileReview(requeue, located, later), requeue);
});

test("existing source, retry, and expiry preserve the last actual review and age of a queued retry", () => {
  const queued = reconcileReview(null, {...site, previousReviewAt:first}, later)!;
  assert.deepEqual([queued.status, queued.reviewedAt], ["queued", first]);
  const failed = reconcileReview(queued, {...site, attemptedAt:attempt, receipt:{
    status:"unavailable", checkedAt:attempt, nextCheckAt:changed, reason:"street-coverage",
  }}, attempt)!;
  assert.equal(failed.status, "retry");
  assert.equal(failed.nextCheckAt, changed);
  assert.match(failed.reason ?? "", /catalog/);
  const eligible = reconcileReview(failed, site, changed)!;
  assert.equal(eligible.reviewedAt, first);
  assert.equal(eligible.queuedAt, later);
  assert.equal(eligible.nextCheckAt, null);
  const noImages = reconcileReview(eligible, {...site, attemptedAt:changed, receipt:{status:"no-source"}}, changed)!;
  assert.equal(noImages.status, "blocked");
  assert.equal(noImages.reviewedAt, first);
});

test("Google inspection closes matching inputs and a blocked browser attempt does not close updated inputs", () => {
  const scanned = {status:"inspected", reviewedAt:first, viewCount:4, note:"Current entry inspected."};
  const browser = reconcileReview(null, {...site, browser:scanned}, later)!;
  assert.deepEqual([browser.status,browser.reviewedAt,browser.reviewSource], ["reviewed",first,"Google Street View"]);
  assert.equal(reconcileReview(browser, {...site,browser:scanned}, attempt),browser);
  const next = reconcileReview(browser,{...site,inputVersion:"different-file",browser:scanned},changed)!;
  assert.equal(next.status,"queued");
  assert.equal(next.reviewedAt,first);
  const blocked = reconcileReview(next, {...site,inputVersion:"different-file",browser:{...scanned,status:"identity-uncertain",viewCount:0,reviewedAt:changed}}, changed)!;
  assert.equal(blocked.status,"queued");
  assert.equal(blocked.lastAttemptAt,changed);
  assert.equal(blocked.reviewedAt,first);
});

test("an unstamped browser receipt retains the original input baseline across retries and source changes",()=>{
  const review={status:"no-panorama",reviewedAt:first,viewCount:0,note:"The site lacked a panorama."};
  const original=reconcileReview(null,{...site,browser:review},later)!;
  assert.equal(displayReviewTracking(original).staleBrowserAttemptAt,null);
  const updated=reconcileReview(original,{...site,inputVersion:"new-photo",browser:review},attempt)!;
  assert.equal(Date.parse(displayReviewTracking(updated).staleBrowserAttemptAt!),Date.parse(first));
  const tried=reconcileReview(updated,{...site,inputVersion:"new-photo",browser:{...review,reviewedAt:changed}},changed)!;
  assert.equal(displayReviewTracking(tried).staleBrowserAttemptAt,null);
});

test("a failed repeat browser visit advances the attempt without redating a successful inspection",()=>{
  const browser={status:"inspected",reviewedAt:first,note:"Entrance checked.",viewCount:1};
  const original=reconcileReview(null,{...site,browser},later)!;
  const failure={...browser,latestFollowUp:{checkedAt:attempt}};
  const tried=reconcileReview(original,{...site,browser:failure},attempt)!;
  assert.deepEqual([tried.lastAttemptAt,tried.reviewedAt,tried.browserReviewAt],[attempt,first,first]);
  const newInput=reconcileReview(tried,{...site,inputVersion:"new-file",browser:failure},changed)!;
  assert.equal(newInput.status,"queued");
  assert.equal(displayReviewTracking(newInput).staleBrowserAttemptAt,attempt);
});

test("a parcel baseline and matched image identities survive renewal, partial coverage, outages and failed browser retries",()=>{
  const browser={status:"inspected",reviewedAt:first,note:"Entry inspected.",viewCount:1};
  const historic=reconcileReview(null,{...site,browser},first)!;
  const observation={...site,browser,browserParcelVersion:"parcel-a"};
  const photo=(id:string,alignment="matched")=>({imageDigest:id.repeat(64),alignment});
  const receipt={status:"reviewed" as const,reviewedAt:later,findings:[photo("a"),photo("b")]};
  const baseline=reconcileReview(historic,{...observation,receipt},later)!;
  assert.equal(displayReviewTracking(baseline).browserEvidenceChangedAt,undefined);
  assert.ok(!("browserImages" in displayReviewTracking(baseline)));
  const partial=reconcileReview(baseline,{...observation,receipt:{...receipt,findings:[photo("a"),photo("c","uncertain")]}},attempt)!;
  const failed=reconcileReview(partial,{...observation,receipt:{status:"unavailable"}},attempt)!;
  const renewed=reconcileReview(failed,{...observation,receipt:{...receipt,reviewedAt:attempt,findings:[photo("b"),photo("a")]}},attempt)!;
  assert.equal(displayReviewTracking(renewed).browserEvidenceChangedAt,undefined);
  const fresh={...receipt,reviewedAt:attempt,findings:[photo("c")]};
  const updated=reconcileReview(renewed,{...observation,receipt:fresh},attempt)!;
  assert.equal(displayReviewTracking(updated).browserEvidenceChangedAt,attempt);
  const retry=reconcileReview(updated,{...observation,receipt:fresh,browser:{...browser,latestFollowUp:{checkedAt:changed}}},changed)!;
  assert.equal(displayReviewTracking(retry).browserEvidenceChangedAt,attempt);
  const completed={...observation,browser:{...browser,reviewedAt:"2026-01-05T00:00:00.000Z"}};
  const reviewed=reconcileReview(retry,completed,completed.browser.reviewedAt)!;
  assert.equal(displayReviewTracking(reviewed).browserEvidenceChangedAt,undefined);
  const refiled="2026-01-06T00:00:00.000Z";
  const newParcel=reconcileReview(reviewed,{...completed,browserParcelVersion:"parcel-b"},refiled)!;
  assert.equal(displayReviewTracking(newParcel).browserEvidenceChangedAt,refiled);
  assert.equal(reconcileReview(newParcel,{...completed,browserParcelVersion:"parcel-b"},"2026-01-07T00:00:00.000Z"),newParcel);
});
