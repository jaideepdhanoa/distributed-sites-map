import assert from "node:assert/strict";
import test from "node:test";
import { ndaWorkLabel, suggestStage } from "../../lib/nda";

test("an instruction to send a form is distinct from a completed transmission", () => {
  for (const status of ["Broker asked — send our form", "Our form ready for review", "Our form has not been sent", "Request their form"]) {
    assert.equal(suggestStage(status), "requested");
  }
  assert.equal(suggestStage("Our form sent to counsel"), "our_form_sent");
  assert.equal(suggestStage("They requested their form"), "requested");
  assert.equal(suggestStage("Their form received"), "their_form_received");
});

test("our-court missing next steps show internal triage without inventing a commitment", () => {
  const row = { court: "us", stage: "requested", owner: "", next_step: "" };
  assert.match(ndaWorkLabel(row), /assign an owner/);
  assert.match(ndaWorkLabel({ ...row, owner: "reviewer" }), /confirm the next action/);
  assert.equal(ndaWorkLabel({ ...row, next_step: "Review Section 4" }), "Review Section 4");
  assert.equal(ndaWorkLabel({ ...row, stage: "executed" }), "Closed");
});
