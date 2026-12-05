import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requirePropertyLinkAccess } from "@/lib/acquisition/propertyLinkAccess";
import { readLinkedProperty } from "@/lib/acquisition/propertyLink";
import { catalogEvidence } from "@/lib/acquisition/catalogEvidence";
import { isSession } from "@/lib/guard";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";

export async function GET(request:Request) {
  const session=await requirePropertyLinkAccess();
  if (!isSession(session)) return session;
  const id=z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!id.success) return jsonError("Supply a valid referral.",400);
  try {
    const catalog=await loadPropertyLinkCatalog();
    const linked=await withSql(sql=>readLinkedProperty(sql,id.data,catalog));
    const evidence=linked && catalogEvidence(catalog,linked);
    return evidence ? jsonOk(evidence) : jsonError("No linked evidence is available.",404);
  } catch(error) {
    if (error instanceof InputError) return jsonError(error.message,error.status);
    return jsonError("Property evidence is temporarily unavailable.",503);
  }
}
