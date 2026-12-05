import { z } from "zod";
import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { requirePropertyLinkAccess } from "@/lib/acquisition/propertyLinkAccess";
import { readLinkedProperty } from "@/lib/acquisition/propertyLink";
import { currentSnapshotMeta, readGeneratedOptional } from "@/lib/snapshot/read";
import { parcelOutline } from "@/lib/acquisition/parcelOutline";
import { propertyEvidence } from "@/lib/acquisition/propertyEvidence";
import { isSession } from "@/lib/guard";
import { isProtectedId, omitProtectedSites } from "@/lib/protectedSite";
import { loadPropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";

export async function GET(request:Request) {
  const session=await requirePropertyLinkAccess();
  if (!isSession(session)) return session;
  const id=z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!id.success) return jsonError("Supply a valid referral.",400);
  try {
    const catalog=await loadPropertyLinkCatalog();
    const linked=await withSql(sql=>readLinkedProperty(sql,id.data,catalog));
    if (!linked || isProtectedId(linked.siteId) || isProtectedId(linked.universeId)) return jsonError("No linked property is available.",404);
    const universe=omitProtectedSites(catalog.sites).find(f=>f.properties.site_id===linked.universeId && !f.properties.quarantine);
    const deal=catalog.deals.find(f=>f.properties.deal_id===linked.siteId)?.properties;
    if (isProtectedId(deal?.universe_id) || (!universe && !deal)) return jsonError("No linked evidence is available.",404);
    const site=universe?.properties;
    const identities=[
      ...(deal?.apn ? [{id:deal.deal_id,apn:deal.apn}]:[]),
      ...(site?.apn ? [{id:site.site_id,apn:site.apn}]:[])
    ];
    const outline=identities.length ? parcelOutline(readGeneratedOptional("parcels.geojson"),identities,currentSnapshotMeta()?.createdAt || null) : null;
    return jsonOk(propertyEvidence(linked.siteId,deal || null,site || null,outline));
  } catch(error) {
    if (error instanceof InputError) return jsonError(error.message,error.status);
    return jsonError("Property evidence is temporarily unavailable.",503);
  }
}
