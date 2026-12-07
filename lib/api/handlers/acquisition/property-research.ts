import { z } from "zod";
import { withSql, type Sql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { isSession } from "@/lib/guard";
import { canReadPrivateAcquisitionSources, requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview, projectSiteVersion, type ProjectReview } from "@/lib/acquisition/serverProjectReview";
import { readDeskAssessments } from "@/lib/acquisition/depotDeskStore";
import { nativeProperty } from "@/lib/acquisition/propertyWorkspace";
import { canReadProjectReadings, currentProjectReadings } from "@/lib/acquisition/projectReadingStore";
import { loadPropertyLinkCatalog, type PropertyLinkCatalog } from "@/lib/acquisition/propertyLinkCatalog";
import { resolveResearchProperty } from "@/lib/acquisition/researchIdentity";
import { readProjectResearchPacket, readPropertyResearch } from "@/lib/acquisition/propertyResearchStore";

import { addResearchFinding, emptyPropertyResearch, type PropertyResearchView } from "@/lib/acquisition/propertyResearch";
import { catalogEvidence } from "@/lib/acquisition/catalogEvidence";
import { addLinkedResearch, canReadLinkedCharging, linkedChargingResearch } from "@/lib/acquisition/linkedResearch";
import { currentResearchSources } from "@/lib/acquisition/propertyResearchEngine";
import { distributedOffer, referralOffer } from "@/lib/acquisition/propertyOffers";
import { nativeResearchPreview } from "@/lib/acquisition/nativeResearchPreview";
import { propertyResearchInstalled } from "@/lib/acquisition/researchReadiness";
import { primeSnapshot } from "@/lib/snapshot/read";
import { chargingSiteFor } from "../actions/charging";

const emptyCatalog = (): PropertyLinkCatalog => ({targets:new Map(),sites:[],deals:[]});
const missing = () => new InputError("Acquisition property was not found.",404);

async function scopedView(sql: Sql, siteId: string, scope: ProjectReview, catalog: PropertyLinkCatalog): Promise<PropertyResearchView> {
  if (await projectSiteVersion(sql,siteId,scope) === undefined) throw missing();
  const cache = await readProjectResearchPacket(sql,siteId,scope);
  const report = cache?.report ?? emptyPropertyResearch();
  if (catalog.targets.size && await canReadProjectReadings(sql,siteId,scope,false)) {
    const { published } = await currentProjectReadings(sql,siteId,scope,false,catalog);
    for (const reading of published) for (const note of reading.observations) {
      addResearchFinding(report,reading.category==="flood" ? "parcel" : "power",{
        label:reading.label,value:note.value,basis:reading.label.includes("conflict") ? "disputed" : reading.category!=="service" ? "mapped" : ["Verified reading","Documented service"].includes(note.basis) ? "verified" : "reported",
        date:note.date,source:"Published reading · "+note.basis,href:null,premises:"Authorized project referral",
      });
    }
  }
  // Every observation above is sourced from this granted referral or its current explicit publication.
  return { categories:report.categories,sourceDocuments:report.sourceDocuments ?? [],siteId,status:cache?.state==="ready"?"ready":"pending",checkedAt:cache?.checkedAt || null,linkedCharging:null };
}

export async function GET(request: Request) {
  const user = await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const full = canReadPrivateAcquisitionSources(user);
  const scope = full ? null : acquisitionProjectReview(user);
  if (!full && !scope) return jsonError("Source access is required.",403);
  const parsed = z.uuid().safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!parsed.success) return jsonError("Choose a valid property.",400);
  const siteId = parsed.data;
  try {
    const legacy = await withSql(async sql=>{
      if (await propertyResearchInstalled(sql)) return null;
      await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        const result=await nativeResearchPreview(sql,siteId,scope);
        await sql.exec("COMMIT");
        return result;
      } catch(error) { await sql.exec("ROLLBACK"); throw error; }
    });
    if (legacy) return jsonOk(legacy);

    // Acquire no pooled connection while the snapshot and charging APIs load their own dependencies.
    const needCatalog = await withSql(async sql => {
      if (scope) return canReadProjectReadings(sql,siteId,scope,false);
      if (!await nativeProperty(sql,siteId,true)) throw missing();
      return true;
    });
    await primeSnapshot();
    const catalog = needCatalog ? await loadPropertyLinkCatalog() : emptyCatalog();
    const linkedId = canReadLinkedCharging(full,user.actionRole) ? await withSql(async sql =>
      (await resolveResearchProperty(sql,siteId,catalog)).distributedSiteId) : null;
    const charging = linkedId ? await chargingSiteFor(linkedId,user.actionRole).then(linkedChargingResearch).catch(()=>null) : null;

    const response = await withSql(async sql => {
      await sql.exec("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      try {
        let view: PropertyResearchView;
        if (scope) view = await scopedView(sql,siteId,scope,catalog);
        else {
          if (!await nativeProperty(sql,siteId,true)) throw missing();
          const cache = await readPropertyResearch(sql,siteId,catalog);
          const report = cache?.report ?? emptyPropertyResearch();
          // The current identity is resolved independently of prior research. Withdrawn and
          // superseded links cannot return their old physical record, images or model.
          const current = cache?.distributedSiteId ? catalog.targets.get(cache.distributedSiteId)?.target : null;
          const linked = current && catalogEvidence(catalog,current);
          if (current && linked) addLinkedResearch(report,linked,current.address || current.name);
          const priced = current && current.siteId===linkedId ? charging : null;
          const offers = [];
          if (cache.memberIds.length>1 || current) {
            const members = await currentResearchSources(sql,cache.memberIds);
            for (const id of cache.memberIds) {
              const offer = referralOffer(id,members.get(id) ?? []);
              if (offer) offers.push(offer);
            }
            if (current) {
              const deal = canReadLinkedCharging(full,user.actionRole)
                ? catalog.deals.find(item=>item.properties.deal_id===current.siteId)?.properties : undefined;
              offers.push(distributedOffer(current,deal,priced));
            }
          }
          view = {...(offers.length>1 ? {offerComparison:offers} : {}),deskAssessments:await readDeskAssessments(sql,siteId,user.u),categories:report.categories,sourceDocuments:report.sourceDocuments ?? [],outline:linked?.outline,siteId,status:cache?.state==="retry"?"failed":cache?.state || "pending",
            checkedAt:cache?.checkedAt || null,linkedCharging:priced};
        }
        await sql.exec("COMMIT");
        return view;
      } catch (error) { await sql.exec("ROLLBACK"); throw error; }
    });
    return jsonOk(response);
  } catch (error) {
    return error instanceof InputError ? jsonError(error.message,error.status) : jsonError("Property research is temporarily unavailable.",503);
  }
}
