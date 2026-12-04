import { actionsEnabled, withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { canReadPrivateAcquisitionSources, requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { getSiteSourceHistory } from "@/lib/acquisition/sourceHistory";
import { isSession } from "@/lib/guard";
import { z } from "zod";

export async function GET(request: Request) {
  const session = await requireAcquisitionUser();
  if (!isSession(session)) return session;
  if (!canReadPrivateAcquisitionSources(session)) return jsonError("Private acquisition source access is required.",403);
  const id=z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!id.success) return jsonError("Supply a valid site ID.",400);
  if (!actionsEnabled()) return jsonError("Acquisition history is unavailable.",503);
  try {
    return jsonOk(await withSql(sql=>getSiteSourceHistory(sql,id.data)));
  } catch {
    return jsonError("Acquisition history is unavailable.",503);
  }
}
