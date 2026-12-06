import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { addResearchFinding, emptyPropertyResearch, type PropertyResearchView } from "./propertyResearch";
import { projectKey, projectSiteVersion, type ProjectReview } from "./serverProjectReview";
import { nativeProperty } from "./propertyWorkspace";

type NativePhoto = {id:string; category:string; caption:string; attribution:string; date:string|null; premises:string};

// SQL fragments in both the pre-migration view and persisted native photo projection
// use the acq_property_photos alias p. Reattachment after a correction or reversal
// can establish a fresh binding. An active effective correction still requires its own image.
export const currentSurveyPhotoBinding = `NOT EXISTS(SELECT FROM acq_survey_links l WHERE l.primary_id=p.site_id AND l.kind='correction')
  AND NOT EXISTS(SELECT FROM acq_survey_reviews l LEFT JOIN acq_survey_withdrawals w ON w.review_id=l.id
    WHERE l.primary_id=p.site_id AND l.kind='correction' AND
      (l.recorded_at>=p.recorded_at OR w.recorded_at>=p.recorded_at))`;

/** 053 read-only compatibility. The caller owns a consistent read-only transaction.
 * Current relation, source revision and project audience must all permit a native image. */
export async function nativeResearchPreview(sql:Sql,siteId:string,scope:ProjectReview|null):Promise<PropertyResearchView> {
  const allowed=scope ? (await projectSiteVersion(sql,siteId,scope))!==undefined : await nativeProperty(sql,siteId,true);
  if (!allowed) throw new InputError("Acquisition property was not found.",404);
  const report=emptyPropertyResearch();
  const {rows}=await sql.query<NativePhoto>(`SELECT p.id,p.category,p.caption,p.attribution,p.observed_on::text AS date,
    COALESCE(NULLIF(o.payload->>'address',''),NULLIF(o.payload->>'siteName',''),'Submitted premises') AS premises
    FROM acq_property_photos p JOIN acq_sources s ON (s.site_id,s.source_system,s.source_key,s.current_revision)
      =(p.site_id,p.source_system,p.source_key,p.source_revision)
    JOIN acq_observations o ON (o.source_system,o.source_key,o.revision)=(s.source_system,s.source_key,s.current_revision)
    WHERE p.site_id=$1 AND ($2::text IS NULL OR p.scope_key=$2) AND o.payload->>'recordKind' <> 'example'
      AND ${currentSurveyPhotoBinding}
      AND p.site_version >= (SELECT max(v.site_version) FROM acq_sources a JOIN acq_observations v
        ON (v.source_system,v.source_key,v.revision)=(a.source_system,a.source_key,a.current_revision) WHERE a.site_id=p.site_id)
    ORDER BY p.recorded_at,p.id`,[siteId,scope?projectKey(scope):null]);
  for(const photo of rows) addResearchFinding(report,"imagery",{label:photo.category+" photo",value:photo.caption,
    basis:"reported",source:photo.attribution,date:photo.date,premises:photo.premises,
    href:"/api/acquisition/photos?"+new URLSearchParams({siteId,photoId:photo.id})});
  return {...report,siteId,status:"pending",schemaReady:false,checkedAt:null,linkedCharging:null};
}
