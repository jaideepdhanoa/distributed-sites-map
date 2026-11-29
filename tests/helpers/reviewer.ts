import type { TestContext } from "node:test";

export function registerTestReviewer(context: TestContext, username: string) {
  const previous = process.env.AUTH_USERS;
  context.after(() => {
    if (previous === undefined) delete process.env.AUTH_USERS;
    else process.env.AUTH_USERS = previous;
  });
  process.env.AUTH_USERS = JSON.stringify([{ u: username, h: "$2b$test", role: "admin", actionRole: "reviewer" }]);
}
