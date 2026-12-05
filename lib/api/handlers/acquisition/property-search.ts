import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { searchPublishedProperties } from "@/lib/acquisition/propertySearch";
import { isSession } from "@/lib/guard";

export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const q=(new URL(request.url).searchParams.get("q")??"").trim();
  if (q.length>160) return jsonError("Search terms must fit in 160 characters.",400);
  try {return jsonOk({properties:await withSql(sql=>searchPublishedProperties(sql,q))});}
  catch {return jsonError("Acquisition property search is unavailable.",503);}
}
