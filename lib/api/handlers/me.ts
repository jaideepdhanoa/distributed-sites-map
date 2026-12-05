import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { acquisitionOnly, canReadPrivateAcquisitionSources, canViewAcquisition } from "@/lib/acquisition/serverMembership";
import { actionsEnabled } from "@/lib/actions/db";
import { readSession, SESSION_COOKIE } from "@/lib/session";

export async function GET() {
  const jar = await cookies();
  const session = await readSession(jar.get(SESSION_COOKIE)?.value);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  }
  return NextResponse.json(
    { ...session, canViewAcquisition: canViewAcquisition(session),
      canReadLinkedProperties: !acquisitionOnly(session) && canReadPrivateAcquisitionSources(session), actionsEnabled: !acquisitionOnly(session) && actionsEnabled() },
    { headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } },
  );
}
