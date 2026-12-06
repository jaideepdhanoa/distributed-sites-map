import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Sql } from "../actions/db";
import { InputError } from "../actions/text";
import { looksLikeImage } from "../photos/bytes";
import { withAcquisitionReceipt } from "./serverStore";
import { authorizeProjectDecision, projectKey, projectSitePredicate, projectUrlPrefix, type ProjectReview } from "./serverProjectReview";
import { maxPropertyPhotoBytes, photoCategories, type PropertyPhoto, type PropertyPhotoSource } from "./propertyPhotoTypes";

const nonempty = (max:number) => z.string().trim().min(1).max(max).refine(s=>!s.includes("\0"));
export const photoId = z.uuid().transform(s=>s.toLowerCase());
export const photoInput = z.strictObject({
  siteId:photoId, siteVersion:z.number().int().positive().max(2147483647),
  sourceSystem:z.enum(["sheets","asana","gmail","manual"]), sourceKey:nonempty(500), sourceRevision:nonempty(500),
  category:z.enum(photoCategories), caption:nonempty(480), attribution:nonempty(220), observedOn:z.iso.date().nullable(),
});
type PhotoInput = z.infer<typeof photoInput>;

export async function normalizePropertyPhoto(bytes:Buffer) {
  if (!bytes.length || bytes.length > maxPropertyPhotoBytes || !looksLikeImage(bytes))
    throw new InputError("Choose a JPEG, PNG or WebP photo up to 4 MB.");
  try {
    const { default:sharp } = await import("sharp");
    const image = sharp(bytes,{limitInputPixels:48000000,failOn:"error"});
    const metadata = await image.metadata();
    if (!["jpeg","png","webp"].includes(metadata.format) || (metadata.pages ?? 1) !== 1)
      throw new Error("Unsupported photo");
    const result = await image.rotate().resize({width:1800,height:1800,fit:"inside",withoutEnlargement:true})
      .flatten({background:"#ffffff"}).jpeg({quality:82}).toBuffer({resolveWithObject:true});
    if (result.data.length > 3145728) throw new Error("Oversize photo");
    return {bytes:result.data,width:result.info.width,height:result.info.height};
  } catch { throw new InputError("The photo could not be decoded. Choose a still JPEG, PNG or WebP under 48 megapixels."); }
}

// Authority and data projection share a transaction snapshot. A project user can
// access only photos deposited in the same authorized project.
const permittedSite = (scope:ProjectReview|null) => scope
  ? `SELECT p.id,p.version FROM acq_sites p CROSS JOIN (SELECT $2::text AS prefix,$3::text AS scope_key) grant_scope
     WHERE p.id=$1::uuid AND ${projectSitePredicate}`
  : "SELECT p.id,p.version FROM acq_sites p WHERE p.id=$1::uuid AND $2::text IS NULL AND $3::text IS NULL";
const accessArgs = (siteId:string,scope:ProjectReview|null) => [siteId, scope ? projectUrlPrefix(scope) : null, scope ? projectKey(scope) : null];
const missing = () => new InputError("Acquisition property or photo was not found.",404);

export async function assertPhotoSiteAccess(sql:Sql,siteId:string,scope:ProjectReview|null) {
  if (!(await sql.query(permittedSite(scope),accessArgs(siteId,scope))).rows.length) throw missing();
}

export async function listPropertyPhotos(sql:Sql,siteId:string,scope:ProjectReview|null,after:string|null,includePhotos=true) {
  const result = await sql.query<{photos:PropertyPhoto[];sources:PropertyPhotoSource[]}>(
    `WITH permitted AS (${permittedSite(scope)}), visible AS (
      SELECT a.id,a.category,a.caption,a.attribution,a.observed_on,a.recorded_at,a.recorded_by,a.width,a.height,a.source_system,a.source_key,a.source_revision FROM acq_property_photos a JOIN permitted p ON p.id=a.site_id WHERE $5::boolean AND ($3::text IS NULL OR a.scope_key=$3)
    ) SELECT
      COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY f."recordedAt" DESC, f.id DESC) FROM (
        SELECT v.id,v.category,v.caption,v.attribution,v.observed_on::text AS "observedOn",v.recorded_at AS "recordedAt",
          v.recorded_by AS "recordedBy",v.width,v.height,v.source_system AS "sourceSystem",v.source_key AS "sourceKey",v.source_revision AS "sourceRevision"
        FROM visible v WHERE ($4::uuid IS NULL OR (v.recorded_at,v.id) < (SELECT c.recorded_at,c.id FROM visible c WHERE c.id=$4))
        ORDER BY v.recorded_at DESC,v.id DESC LIMIT 25
      ) f),'[]'::jsonb) AS photos,
      COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.system,s.key) FROM (
        SELECT src.source_system AS system,src.source_key AS key,src.current_revision AS revision,
          concat(src.source_system,' · ',coalesce(nullif(o.payload->>'siteName',''),src.source_key)) AS label
        FROM acq_sources src JOIN acq_observations o ON (src.source_system,src.source_key,src.current_revision)=(o.source_system,o.source_key,o.revision)
        WHERE src.site_id=p.id
      ) s),'[]'::jsonb) AS sources FROM permitted p`,[...accessArgs(siteId,scope),after,includePhotos]);
  if (!result.rows.length) throw missing();
  const { photos,sources } = result.rows[0];
  const page=photos.slice(0,24);
  return {photos:page,sources,next:photos.length>24 ? page[page.length-1].id : null};
}

export async function readPropertyPhoto(sql:Sql,siteId:string,id:string,scope:ProjectReview|null) {
  const rows = await sql.query<{image_bytes:Buffer}>(`WITH permitted AS (${permittedSite(scope)})
    SELECT a.image_bytes FROM acq_property_photos a JOIN permitted p ON p.id=a.site_id
    WHERE a.id=$4 AND ($3::text IS NULL OR a.scope_key=$3)`,[...accessArgs(siteId,scope),id]);
  if (!rows.rows.length) throw missing();
  return Buffer.from(rows.rows[0].image_bytes);
}

export async function savePropertyPhoto(sql:Sql,actor:string,key:string|null,input:PhotoInput,
  photo:Awaited<ReturnType<typeof normalizePropertyPhoto>>,scope:ProjectReview|null) {
  const digest=createHash("sha256").update(photo.bytes).digest("hex");
  return withAcquisitionReceipt(sql,actor,"property-photo",key,{...input,digest,scope:scope ? projectKey(scope):null},async tx=>{
    const binding=await tx.query<{version:number;revision:string}>(`SELECT p.version,s.current_revision AS revision FROM acq_sites p
      JOIN acq_sources s ON s.site_id=p.id WHERE p.id=$1 AND (s.source_system,s.source_key)=($2,$3) FOR UPDATE OF p`,
      [input.siteId,input.sourceSystem,input.sourceKey]);
    if (!binding.rows.length) throw missing();
    if (binding.rows[0].version!==input.siteVersion || binding.rows[0].revision!==input.sourceRevision)
      throw new InputError("The evidence changed. Refresh this property and confirm the photo's source.",409);
    const id=randomUUID();
    await tx.query(`INSERT INTO acq_property_photos
      (id,site_id,site_version,source_system,source_key,source_revision,scope_key,category,caption,attribution,observed_on,recorded_by,width,height,image_bytes)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [id,input.siteId,input.siteVersion,input.sourceSystem,input.sourceKey,input.sourceRevision,scope ? projectKey(scope):null,
        input.category,input.caption,input.attribution,input.observedOn,actor,photo.width,photo.height,photo.bytes]);
    return {id,siteId:input.siteId};
  },scope ? tx=>authorizeProjectDecision(tx,input.siteId,scope) : undefined);
}
