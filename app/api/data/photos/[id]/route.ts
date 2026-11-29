import { NextResponse } from "next/server";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { photoContentType } from "@/lib/photos/bytes";
import { sourcePhotoStream } from "@/lib/photos/source";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireUser();
  if (!isSession(session)) return session;
  const { id } = await context.params;
  const photo = await sourcePhotoStream(id, request.headers.get("X-Verify-Private-Photo") === "1");
  if (!photo) return NextResponse.json({ error: "Not found" }, { status: 404, headers: privateHeaders });
  return new Response(photo.stream, {
    headers: {
      "Cache-Control": "private, max-age=86400, no-transform",
      "X-Photo-Source": photo.source,
      "Content-Type": photo.contentType || photoContentType(id),
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
}
