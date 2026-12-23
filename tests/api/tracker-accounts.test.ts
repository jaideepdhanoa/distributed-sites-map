import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import bcrypt from "bcryptjs";
import { getUsers } from "../../lib/users";
import { signSession, readSession } from "../../lib/session";
import { trackerAccounts } from "../../lib/tracker/accounts";
import { findUserByLogin, passwordMatches, loginLockName } from "../../lib/login";
import { canReadPrivateAcquisitionSources } from "../../lib/acquisition/serverMembership";
import { canWriteContent } from "../../lib/actions/roles";

const env = process.env;
const h = bcrypt.hashSync("fixture access", 12);
const primary = {u:"operator", name:"Original User", role:"user", h, email:"prior@example.org"};
const account = {u:"tracker-0123456789abcdef", name:"Demo Editor", email:"demo.editor@example.org", h};
const existing = [{u:"operator", email:"team@example.org"}];
function configure(...editors: unknown[]) {
  process.env.TRACKER_EDITOR_ACCOUNTS = JSON.stringify({editors, existing});
}
beforeEach(() => {
  process.env = {...env, AUTH_SECRET:"local fixture", AUTH_USERS:JSON.stringify([primary]),
    ALERT_EMAILS:JSON.stringify({operator:"team@example.org"})};
});
afterEach(() => {process.env = env;});

test("the supplemental login uses normal authentication and grants editing only in the tracker", async () => {
  configure({...account, role:"admin", actionRole:"reviewer"});
  const user = findUserByLogin("  DEMO.EDITOR@example.org ");
  assert.equal(user?.u, account.u);
  assert.equal(passwordMatches(user,"fixture access"), true);
  assert.equal(loginLockName(account.email), account.u);
  const token = await signSession(account.u);
  const session = await readSession(token);
  assert.deepEqual(session, {u:account.u, role:"user", actionRole:"viewer", trackerEditor:true});
  assert.equal(canReadPrivateAcquisitionSources(session), false);
  assert.equal(canWriteContent(session.actionRole), false);
  const status = trackerAccounts(getUsers().filter(user => !user.trackerEditor));
  assert.equal(status.ready, true);
  assert.equal(status.existing, 1);
  assert.equal(findUserByLogin(existing[0].email)?.u, primary.u);
  configure();
  assert.equal(await readSession(token), null);
});

test("a malformed or conflicting roster cannot change primary accounts or take over a sign-in", () => {
  delete process.env.TRACKER_EDITOR_ACCOUNTS;
  const original = getUsers();
  process.env.TRACKER_EDITOR_ACCOUNTS = "{";
  assert.deepEqual(getUsers(), original);
  for (const row of [null, {...account, h:"bad"}, {...account, u:primary.u},
      {...account, email:"TEAM@example.org"}, {...account, email:primary.email},
      {...account, email:"operator.other@example.org"}, {...account, name:primary.name}]) {
    configure(row);
    assert.deepEqual(getUsers(), original);
  }
  configure(account, {...account, u:"tracker-aaaaaaaaaaaaaaaa"});
  assert.deepEqual(getUsers(), original);
  configure(account, {...account, email:"second@example.org"});
  assert.deepEqual(getUsers(), original);
  configure(account);
  process.env.ACQUISITION_PRIVATE_VIEWERS = account.u;
  assert.deepEqual(getUsers(), original);
  delete process.env.ACQUISITION_PRIVATE_VIEWERS;
  process.env.ALERT_EMAILS = JSON.stringify({[account.u]:"wrong@example.org"});
  assert.deepEqual(getUsers(), original);
  delete process.env.ALERT_EMAILS;
  for (const value of ["", "{", "[]", "[{}]"]) {
    process.env.AUTH_USERS = value;
    assert.deepEqual(getUsers(), []);
  }
});
