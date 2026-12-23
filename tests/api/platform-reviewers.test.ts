import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import bcrypt from "bcryptjs";
import { findUserByLogin } from "../../lib/login";
import { getUsers } from "../../lib/users";
import { readSession, signSession } from "../../lib/session";
import { canDecide } from "../../lib/actions/roles";
import { trackerUser } from "../../lib/tracker/store";
import { canAddAcquisitionEvidence, canManageAcquisitionSources, canReadPrivateAcquisitionSources, canReviewAcquisition } from "../../lib/acquisition/serverMembership";
import { acquisitionEnrollmentCounts } from "../../lib/acquisition/serverEnrollment";

const env = process.env;
const h = bcrypt.hashSync("fixture access", 12);
const editor = {u:"tracker-0123456789abcdef", name:"Team Editor", email:"team.editor@example.org", h};
const member = {u:"member", email:"original@example.org", h, role:"user", actionRole:"contributor"};
const custodian = {u:"custodian", h, role:"admin"};
const original = {u:member.u, email:member.email, scope:"shared"};
const additional = {email:editor.email, scope:"acquisition"};

beforeEach(() => {
  process.env = {...env, AUTH_SECRET:"local fixture", AUTH_USERS:JSON.stringify([member,custodian]),
    TRACKER_EDITOR_ACCOUNTS:JSON.stringify({editors:[editor]}), ALERT_EMAILS:"{}",
    ACQUISITION_PRIVATE_VIEWERS:custodian.u, ACQUISITION_REVIEWERS:custodian.u,
    PLATFORM_REVIEWERS:JSON.stringify([original,additional])};
});
afterEach(() => { process.env = env; });

test("review grants follow existing sign-ins and expire on removal, including in existing sessions", async () => {
  const token = await signSession(editor.u);
  const legacy = await signSession(member.u);
  const source = await readSession(token);
  const shared = await readSession(legacy);
  const admin = await readSession(await signSession(custodian.u));
  assert(source && shared && admin);
  assert.equal(findUserByLogin(editor.email)?.u,editor.u);
  assert.equal(findUserByLogin(member.u)?.actionRole,"reviewer");
  for (const person of [source,shared]) {
    assert.equal(person.role,"user");
    assert.equal(canDecide(person.actionRole),true);
    assert.equal(trackerUser(person).defaultRole,"editor");
    assert.equal(trackerUser(person).trackerEditor,true);
    assert.equal(canManageAcquisitionSources(person),false);
    assert.equal("email" in person || "h" in person,false);
  }
  assert(canReviewAcquisition(source) && canAddAcquisitionEvidence(source));
  assert(!canReviewAcquisition(shared) && !canReadPrivateAcquisitionSources(shared));
  assert(canManageAcquisitionSources(admin));
  assert.equal(trackerUser(admin).defaultRole,"admin");
  assert.deepEqual(acquisitionEnrollmentCounts(),{workspace:3,privateSources:2,reviewers:2,unresolved:0});
  delete process.env.PLATFORM_REVIEWERS;
  assert.equal((await readSession(legacy))?.actionRole,"contributor");
  const reverted = await readSession(token);
  assert(reverted && reverted.actionRole === "viewer" && !canReadPrivateAcquisitionSources(reverted));
  assert.equal(trackerUser(reverted).defaultRole,"editor");
});

test("invalid, ambiguous and unmatched rosters leave every login and base role intact", () => {
  for (const invalid of [null, {...original,scope:"admin"}, {...original,u:undefined}, {...original,u:"nobody"},
      {...original,u:custodian.u}, {...original,email:"changed@example.org"}, additional]) {
    process.env.PLATFORM_REVIEWERS = JSON.stringify([additional,invalid]);
    assert.deepEqual(getUsers().map(user=>user.actionRole),["contributor",null,"viewer"]);
  }
  process.env.PLATFORM_REVIEWERS = JSON.stringify([original,additional]);
  process.env.ALERT_EMAILS = JSON.stringify({member:"changed@example.org"});
  assert.equal(getUsers().some(user=>user.platformReview),false);
  delete process.env.ALERT_EMAILS;
  process.env.AUTH_USERS = JSON.stringify([member,{...member,u:"duplicate"}]);
  assert.equal(getUsers().some(user=>user.platformReview),false);
  process.env.AUTH_USERS = JSON.stringify([{...member,email:""}]);
  assert.equal(getUsers().filter(user=>user.platformReview).length,2);
  process.env.PLATFORM_REVIEWERS = "{";
  assert.equal(getUsers().some(user=>user.platformReview),false);
});
