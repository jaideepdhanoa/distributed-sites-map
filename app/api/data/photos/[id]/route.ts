import { NextResponse } from "next/server";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { sourcePhotoStream } from "@/lib/photos/source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  const { id } = await context.params;
  const verify = request.headers.get("X-Verify-Private-Photo") === "1";
  const photo = await sourcePhotoStream(id, verify, request.headers.get("If-None-Match"));
  if (!photo) return NextResponse.json({ error: "Not found" }, { status: 404, headers: privateHeaders });
  return new Response(photo.stream, {
    status: photo.stream ? 200 : 304,
    headers: {
      "Cache-Control": verify ? "private, no-store" : "private, no-cache, no-transform",
      "ETag": `"${photo.sha256}"`,
      "Vary": "Cookie, X-Verify-Private-Photo",
      "X-Photo-Source": photo.source,
      "Content-Type": photo.contentType,
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
