import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";
import { canAccessPropertyLinks, requirePropertyLinkAccess } from "@/lib/acquisition/propertyLinkAccess";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { acquisitionPropertyId, distributedPropertyId, propertyLinkCommand, readPropertyLinks,
  reversePropertyLinks, savePropertyLink } from "@/lib/acquisition/propertyLink";

function problem(error: unknown) {
  if (error instanceof InputError) return jsonError(error.message,error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.",403);
  return jsonError("Shared property research is unavailable.",503);
}

export async function GET(request: Request) {
  const user = await requirePropertyLinkAccess();
  if (!isSession(user)) return user;
  const params = new URL(request.url).searchParams;
  const id = acquisitionPropertyId.safeParse(params.get("siteId"));
  const distributed = distributedPropertyId.safeParse(params.get("distributedSiteId"));
  const query = params.get("q")?.trim() ?? "";
  if (params.has("siteId") === params.has("distributedSiteId") || (!id.success && !distributed.success) || query.length > 150) {
    return jsonError("Choose a valid property or search term.",400);
  }
  try {
    const catalog = await loadPropertyLinkCatalog();
    if (id.success) {
      const detail = await withSql(sql => readPropertyLinks(sql,id.data,catalog,query));
      return jsonOk({...detail,canEdit:canAccessPropertyLinks(user,true)});
    }
    return jsonOk(await withSql(sql => reversePropertyLinks(sql,distributed.data!,catalog)));
  } catch (error) { return problem(error); }
}

export async function POST(request: Request) {
  const user = await requirePropertyLinkAccess(true);
  if (!isSession(user)) return user;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin review is required.",403);
  const blocked = previewDatabaseWriteResponse();
  if (blocked) return blocked;
  const cmd = propertyLinkCommand.safeParse(await request.json().catch(()=>null));
  if (!cmd.success) return jsonError("Choose a property, current revisions, action and reason.",400);
  try {
    assertEventsWritable();
    const catalog = await loadPropertyLinkCatalog();
    return jsonOk(await withSql(sql => savePropertyLink(sql,user.u,request.headers.get("Idempotency-Key"),cmd.data,catalog)));
  } catch (error) { return problem(error); }
}
