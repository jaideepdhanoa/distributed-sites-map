import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, readSession } from "./lib/session";
import { acquisitionOnly } from "./lib/acquisition/serverMembership";

const OPEN = new Set([
  "/login",
  "/api/login",
  "/robots.txt",
  "/manifest.webmanifest",
  "/favicon.ico",
  "/icon.svg",
  "/apple-icon.png",
  "/icon-192.png",
  "/icon-512.png",
]);

/** Handlers that call actorFromRequest. The bearer is checked there. */
const AGENT_BEARER_PATHS = new Set(["/api/changes", "/api/data/nda", "/api/acquisition/import"]);

/** Handlers that check CRON_SECRET. The proxy only requires a Bearer header. */
const CRON_BEARER_PATHS = new Set([
  "/api/alerts/digest",
  "/api/alerts/flush",
  "/api/cron/alert-flush",
  "/api/cron/acquisition-location",
  "/api/cron/workbook-sync",
  "/api/cron/space-review",
  "/api/cron/search",
  "/api/cron/agent-feed",
  "/api/cron/stale",
  "/api/data/revalidate",
]);

function hasBearer(request: NextRequest): boolean {
  const header = request.headers.get("authorization");
  return Boolean(header && /^bearer /i.test(header.trim()));
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (OPEN.has(pathname) || pathname === "/maplibre-gl-worker.js") return NextResponse.next();
  if (pathname.startsWith("/api/agent/")) return NextResponse.next();
  const session = await readSession(request.cookies.get(SESSION_COOKIE)?.value);
  if (session) {
    const workspacePath = pathname.startsWith("/properties/") || pathname === "/acquisition" || pathname.startsWith("/acquisition/") ||
      pathname === "/api/acquisition" || pathname.startsWith("/api/acquisition/") ||
      pathname === "/api/me" || pathname === "/api/logout";
    if (!workspacePath && acquisitionOnly(session)) {
      if (pathname.startsWith("/api/")) return NextResponse.json({ error:"This account is limited to the acquisition workspace." }, { status:403, headers:privateHeaders() });
      return NextResponse.redirect(new URL("/acquisition", request.url));
    }
    const response = NextResponse.next();
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    return response;
  }
  if ((AGENT_BEARER_PATHS.has(pathname) || CRON_BEARER_PATHS.has(pathname)) && hasBearer(request)) {
    return NextResponse.next({ headers: privateHeaders() });
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: privateHeaders() });
  }
  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  return NextResponse.redirect(login);
}

function privateHeaders() {
  return { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png|icon-192.png|icon-512.png|manifest.webmanifest|maplibre-gl-worker\\.js).*)"],
};
