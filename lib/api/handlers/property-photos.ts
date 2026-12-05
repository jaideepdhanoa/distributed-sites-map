import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { canAccessPropertyLinks, requirePropertyLinkAccess } from "@/lib/acquisition/propertyLinkAccess";
import { isDistributedTargetId, loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { listReusedPhotos, readPhotoReuseState, readReusedPhoto, savePhotoReuse } from "@/lib/acquisition/photoReuseStore";
import { photoReuseCommand } from "@/lib/acquisition/photoReuseTypes";
import { acquisitionOnly } from "@/lib/acquisition/serverMembership";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession, privateHeaders, requireUser } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";

const id = z.uuid().transform(value => value.toLowerCase());
const sourceQuery = z.strictObject({ siteId: id, photoId: id });
const distributedSiteId = z.string().max(80).refine(isDistributedTargetId);
const viewerQuery = z.union([
  z.strictObject({ distributedSiteId, photoId: id }),
  z.strictObject({ distributedSiteId, after: id.optional() }),
]);

function problem(error: unknown) {
  if (error instanceof InputError) return jsonError(error.message, error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.", 403);
  return jsonError("Shared property photos are unavailable.", 503);
}

export async function GET(request: Request) {
  const user = await requireUser();
  if (!isSession(user)) return user;
  const params = Object.fromEntries(new URL(request.url).searchParams);
  try {
    if ("siteId" in params) {
      if (!canAccessPropertyLinks(user, true)) return jsonError("Photo sharing access is required.", 403);
      const parsed = sourceQuery.safeParse(params);
      if (!parsed.success) return jsonError("Choose a referral and photo.", 400);
      const { siteId, photoId } = parsed.data;
      const catalog = await loadPropertyLinkCatalog().catch(() => null);
      const state = await withSql(sql => readPhotoReuseState(sql, siteId, photoId, catalog));
      return jsonOk({ ...state, catalogAvailable: catalog !== null });
    }

    if (acquisitionOnly(user)) return jsonError("Distributed Sites access is required.", 403);
    const parsed = viewerQuery.safeParse(params);
    if (!parsed.success) return jsonError("Choose a Distributed Sites property and valid photo reference.", 400);
    const query = parsed.data;
    const catalog = await loadPropertyLinkCatalog();
    if (!catalog.targets.has(query.distributedSiteId)) return jsonError("Property was not found.", 404);
    if ("photoId" in query) {
      const bytes = await withSql(sql => readReusedPhoto(sql, query.distributedSiteId, query.photoId, catalog));
      return new Response(Uint8Array.from(bytes), { headers: {
        ...privateHeaders, "Content-Type": "image/jpeg", "Content-Disposition": 'inline; filename="property-photo.jpg"',
        "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
      } });
    }
    return jsonOk(await withSql(sql => listReusedPhotos(sql, query.distributedSiteId, catalog, query.after ?? null)));
  } catch (error) { return problem(error); }
}

export async function POST(request: Request) {
  const user = await requirePropertyLinkAccess(true);
  if (!isSession(user)) return user;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin request is required.", 403);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  const key = request.headers.get("Idempotency-Key");
  if (!key || !/^[A-Za-z0-9._:-]{1,200}$/.test(key)) return jsonError("Provide a valid save reference.", 400);
  const result = photoReuseCommand.safeParse(await request.json().catch(() => null));
  if (!result.success) return jsonError("Choose the photo, current revision and sharing details.", 400);
  try {
    assertEventsWritable();
    const catalog = result.data.action === "publish" ? await loadPropertyLinkCatalog() : null;
    return jsonOk(await withSql(sql => savePhotoReuse(sql, user.u, key, result.data, catalog)));
  } catch (error) { return problem(error); }
}
