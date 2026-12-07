export async function signedInReleaseReader(origin, credentials, readTimeoutMs = 25000) {
  if (!credentials.username || !credentials.password) throw Error("The signed-in release check requires its existing E2E account.");
  const login = await fetch(new URL("/api/login", origin), {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials), signal: AbortSignal.timeout(30000),
  });
  if (!login.ok) throw Error("The release check could not sign in.");
  const cookie = login.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
  if (!cookie) throw Error("The release check did not receive a session.");
  return (path, headers = {}) => fetch(new URL(path, origin), { redirect: "error", headers: { ...headers, cookie }, signal: AbortSignal.timeout(readTimeoutMs) });
}
