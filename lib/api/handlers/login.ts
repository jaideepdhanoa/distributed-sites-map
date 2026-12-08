import { NextResponse } from "next/server";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { findUserByLogin, loginLockName, passwordMatches } from "@/lib/login";
import { clearFailures, lockoutFailure, lockStatus, recordFailure } from "@/lib/lockout";
import { sessionCookieOptions, signSession, SESSION_COOKIE } from "@/lib/session";

const GENERIC = "Wrong username or password.";
const LOCKED = "Too many attempts. Try again in 15 minutes.";
const UNAVAILABLE = "Sign-in is temporarily unavailable.";
const RESPONSE_HEADERS = { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" };
const USER_LIMIT = 5;
const IP_LIMIT = 10;

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const raw = forwarded ? forwarded.split(",")[0] : request.headers.get("x-real-ip") || "unknown";
  return raw.trim().slice(0, 80) || "unknown";
}

export async function POST(request: Request) {
  const nativeForm = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/x-www-form-urlencoded";
  function denied(message: typeof GENERIC | typeof LOCKED | typeof UNAVAILABLE, status = 401) {
    if (!nativeForm) return NextResponse.json({ error: message }, { status, headers: RESPONSE_HEADERS });
    return new NextResponse(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Distributed Sites</title></head><body><main><h1>Sign in</h1><p>${message}</p><a href="/login">Try again</a></main></body></html>`,
      { status, headers: { ...RESPONSE_HEADERS, "Content-Type": "text/html; charset=utf-8" } },
    );
  }
  if (nativeForm && !cookieWriteAllowed(request)) return denied(GENERIC, 403);
  let body: { username?: string; password?: string };
  try {
    if (nativeForm) {
      const form = new URLSearchParams(await request.text());
      body = { username: form.get("username") ?? "", password: form.get("password") ?? "" };
    } else {
      body = (await request.json()) as { username?: string; password?: string };
    }
  } catch {
    return denied(GENERIC);
  }
  const submitted = String(body.username || "").trim().toLowerCase();
  const password = String(body.password || "");
  const user = findUserByLogin(submitted);
  const lockName = user?.u || loginLockName(submitted);
  const ip = clientIp(request);
  try {
    const ipState = await lockStatus(`ip:${ip}`);
    const userState = lockName ? await lockStatus(`user:${lockName}`) : "open";
    if (ipState === "unconfigured" || userState === "unconfigured") {
      return denied(UNAVAILABLE, 503);
    }
    if (ipState === "locked" || userState === "locked") return denied(LOCKED);
  } catch (error) {
    // The attempt counter is unreachable. Passwords are still checked below, so sign-in keeps working.
    console.error(JSON.stringify({ event: "lockout_error", step: "check", failOpen: true, reason: lockoutFailure(error) }));
  }
  const ok = passwordMatches(user, password);
  if (!user || !ok) {
    try {
      if (lockName) await recordFailure(`user:${lockName}`, USER_LIMIT);
      await recordFailure(`ip:${ip}`, IP_LIMIT);
    } catch (error) {
      console.error(JSON.stringify({ event: "lockout_error", step: "record", failOpen: true, reason: lockoutFailure(error) }));
    }
    console.info(JSON.stringify({ event: "login_failed", known: Boolean(user) }));
    return denied(GENERIC);
  }
  try {
    await clearFailures(`user:${user.u}`);
  } catch (error) {
    console.error(JSON.stringify({ event: "lockout_error", step: "clear", failOpen: true, reason: lockoutFailure(error) }));
  }
  const response = nativeForm
    ? new NextResponse(null, { status: 303, headers: { ...RESPONSE_HEADERS, Location: "/" } })
    : NextResponse.json({ ok: true, role: user.role }, { headers: RESPONSE_HEADERS });
  response.cookies.set(SESSION_COOKIE, await signSession(user.u), sessionCookieOptions());
  console.info(JSON.stringify({ event: "login", user: user.u }));
  return response;
}
