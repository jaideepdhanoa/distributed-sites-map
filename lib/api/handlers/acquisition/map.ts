import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { isSession } from "@/lib/guard";
import { requireAcquisitionUser, canReadPrivateAcquisitionSources } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import { canAccessPropertyLinks } from "@/lib/acquisition/propertyLinkAccess";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { verifiedLinkedPins } from "@/lib/acquisition/propertyLink";
import { portfolioLocations, applyLinkedPins } from "@/lib/acquisition/locationPortfolio";

export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const list=new URL(request.url).searchParams.get("ids")?.split(",");
  const input=z.array(z.uuid()).min(1).max(50).safeParse(list);
  if (!input.success) return jsonError("Choose a group of up to 50 properties.",400);
  const ids=[...new Set(input.data)];
  const full=canReadPrivateAcquisitionSources(user);
  const scope=full ? null : acquisitionProjectReview(user);
  try {
    const {rows,hasLinks}=await withSql(async sql=>{
      const rows=await portfolioLocations(sql,ids,full,scope);
      const links=canAccessPropertyLinks(user) && await sql.query(
        "SELECT 1 FROM acq_property_links WHERE acquisition_site_id=ANY($1::uuid[]) LIMIT 1",[ids]);
      return {rows,hasLinks:links && links.rows.length>0};
    });
    if (!hasLinks) return jsonOk({locations:rows});
    // Linked data is supplementary. The native map remains usable during a
    // snapshot outage, with no fallback to unverified cross-program geometry.
    try {
      const catalog=await loadPropertyLinkCatalog();
      const pins=await withSql(sql=>verifiedLinkedPins(sql,ids,catalog));
      return jsonOk({locations:applyLinkedPins(rows,pins)});
    } catch { return jsonOk({locations:rows,linkedUnavailable:true}); }
  } catch {return jsonError("The portfolio map is unavailable.",503);}
}
