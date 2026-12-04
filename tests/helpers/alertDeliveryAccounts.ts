import { after, before } from "node:test";

/** Match the account-backed delivery rule for tests that insert their own pending rows. */
export function installAlertDeliveryAccounts() {
  const previous = process.env.AUTH_USERS;
  before(() => {
    process.env.AUTH_USERS = JSON.stringify([
      { u:"reviewer", h:"$2b$test", email:"reviewer@example.com" },
      { u:"jaideep", h:"$2b$test", email:"reviewer@example.org" },
    ]);
  });
  after(() => {
    if (previous === undefined) delete process.env.AUTH_USERS;
    else process.env.AUTH_USERS = previous;
  });
}
