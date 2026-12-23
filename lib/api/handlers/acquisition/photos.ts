import { withSql } from "@/lib/actions/db";
import { jsonError, jsonOk } from "@/lib/actions/http";
import { InputError } from "@/lib/actions/text";
import { canAddAcquisitionEvidence, canReadPrivateAcquisitionSources, requireAcquisitionUser } from "@/lib/acquisition/serverAccess";
import { acquisitionProjectReview } from "@/lib/acquisition/serverProjectReview";
import { assertPhotoSiteAccess, listPropertyPhotos, normalizePropertyPhoto, photoId, photoInput, readPropertyPhoto, savePropertyPhoto } from "@/lib/acquisition/propertyPhotos";
import { canManageAcquisitionSources } from "@/lib/acquisition/serverMembership";
import { maxPropertyPhotoBytes } from "@/lib/acquisition/propertyPhotoTypes";
import { cookieWriteAllowed } from "@/lib/changes/csrf";
import { assertEventsWritable, ProductionWriteRefused } from "@/lib/changes/guard";
import { isSession, privateHeaders } from "@/lib/guard";
import { previewDatabaseWriteResponse } from "@/lib/preview/block";

function failure(error:unknown) {
  if (error instanceof InputError) return jsonError(error.message,error.status);
  if (error instanceof ProductionWriteRefused) return jsonError("The database is unavailable for this change.",403);
  return jsonError("Property photos are unavailable.",503);
}

async function multipart(request:Request) {
  const limit = maxPropertyPhotoBytes + 32768;
  const contentType=request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\s*;/i.test(contentType)) throw new InputError("Choose a photo to upload.",415);
  if (!request.body || Number(request.headers.get("content-length"))>limit) throw new InputError("Photo exceeds the upload limit.",413);
  const reader=request.body.getReader(), chunks:Uint8Array[]=[];
  let total=0;
  try {
    for (;;) {
      const { value,done }=await reader.read();
      if (done) break;
      total+=value.byteLength;
      if (total>limit) { await reader.cancel(); throw new InputError("Photo exceeds the upload limit.",413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const body=Uint8Array.from(Buffer.concat(chunks));
  try { return await new Response(body,{headers:{"Content-Type":contentType}}).formData(); }
  catch { throw new InputError("The photo upload was incomplete."); }
}

export async function GET(request:Request) {
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const global=canReadPrivateAcquisitionSources(user), scope=global ? null : acquisitionProjectReview(user);
  if (!global && !scope) return jsonError("Source access is required.",403);
  const params=new URL(request.url).searchParams;
  const site=photoId.safeParse(params.get("siteId"));
  const image=photoId.nullable().safeParse(params.get("photoId")), after=photoId.nullable().safeParse(params.get("after"));
  if (!site.success || !image.success || !after.success) return jsonError("Choose a property and a valid photo.",400);
  try {
    if (image.data) {
      const bytes=await withSql(sql=>readPropertyPhoto(sql,site.data,image.data!,scope));
      return new Response(Uint8Array.from(bytes),{headers:{...privateHeaders,"Content-Type":"image/jpeg",
        "Content-Disposition":'inline; filename="property-photo.jpg"',"X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"}});
    }
    const page=await withSql(sql=>listPropertyPhotos(sql,site.data,scope,after.data,params.get("bindings")!=="1"));
    return jsonOk({...page,canUpload:canAddAcquisitionEvidence(user)||Boolean(scope),projectScoped:Boolean(scope),
      canManageReuse:canManageAcquisitionSources(user)});
  } catch(error) {return failure(error);}
}

export async function POST(request:Request) {
  const blocked=previewDatabaseWriteResponse();
  if (blocked) return blocked;
  if (!cookieWriteAllowed(request)) return jsonError("A same-origin upload is required.",403);
  const user=await requireAcquisitionUser();
  if (!isSession(user)) return user;
  const global=canAddAcquisitionEvidence(user),scope=global ? null : acquisitionProjectReview(user);
  if (!global && !scope) return jsonError("Property evidence access is required.",403);
  const site=photoId.safeParse(new URL(request.url).searchParams.get("siteId"));
  if (!site.success) return jsonError("Choose a property.",400);
  const key=request.headers.get("Idempotency-Key");
  if (!key || !/^[A-Za-z0-9._:-]{1,200}$/.test(key)) return jsonError("Provide a valid upload reference.",400);
  try {
    assertEventsWritable();
    await withSql(sql=>assertPhotoSiteAccess(sql,site.data,scope));
    const form=await multipart(request);
    const raw=form.get("metadata"), image=form.get("photo");
    if (typeof raw!=="string" || !image || typeof image==="string" || form.getAll("photo").length!==1 || form.getAll("metadata").length!==1)
      return jsonError("Add one photo and its source details.",400);
    if (!image.size || image.size>maxPropertyPhotoBytes) return jsonError("Choose a photo up to 4 MB.",413);
    let metadata:unknown;
    try {metadata=JSON.parse(raw);} catch {return jsonError("Invalid photo source details.",400);}
    const data=photoInput.safeParse(metadata);
    if (!data.success || data.data.siteId!==site.data) return jsonError("Choose the property, source and photo details.",400);
    const normalized=await normalizePropertyPhoto(Buffer.from(await image.arrayBuffer()));
    const saved=await withSql(sql=>savePropertyPhoto(sql,user.u,key,data.data,normalized,scope));
    return jsonOk(saved,saved.replayed?200:201);
  } catch(error) {return failure(error);}
}
