// Only full inventory requests in the signed-in audit get a larger budget.
// Keep individual site checks, images, queues and login on their normal limits.
export function releaseReadTimeout(url, readTimeoutMs, portfolioTimeoutMs=readTimeoutMs) {
  if (url.searchParams.has("site")) return readTimeoutMs;
  const bulk=url.pathname==="/api/data/deals" || url.pathname==="/api/data/selection-review" ||
    (url.pathname==="/api/data/space-options" && ["portfolio","map","browser-ground-coverage"].includes(url.searchParams.get("view")));
  return bulk ? Math.max(readTimeoutMs,portfolioTimeoutMs) : readTimeoutMs;
}

export async function signedInReleaseReader(origin, credentials, readTimeoutMs = 25000, portfolioTimeoutMs = readTimeoutMs) {
  if (!credentials.username || !credentials.password) throw Error("The signed-in release check requires its existing E2E account.");
  const login = await fetch(new URL("/api/login", origin), {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials), signal: AbortSignal.timeout(30000),
  });
  if (!login.ok) throw Error("The release check could not sign in.");
  const cookie = login.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
  if (!cookie) throw Error("The release check did not receive a session.");
  return (path, headers = {}) => {
    const url = new URL(path, origin);
    const timeout = releaseReadTimeout(url,readTimeoutMs,portfolioTimeoutMs);
    return fetch(url, { redirect: "error", headers: { ...headers, cookie }, signal: AbortSignal.timeout(timeout) });
  };
}
