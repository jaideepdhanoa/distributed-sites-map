import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";
import { memorySql } from "../helpers/sql";
import { decideAcquisition, importAcquisitionRecords } from "../../lib/acquisition/serverStore";
import { listPropertyPhotos, normalizePropertyPhoto, photoInput, readPropertyPhoto, savePropertyPhoto } from "../../lib/acquisition/propertyPhotos";

const scope={workspaceId:"110",projectId:"220"};
const task=(sourceKey:string)=>({sourceKey,sourceSystem:"asana",revision:"first",recordKind:"lead",visibility:"workspace",
  sourceUrl:"https://app.asana.com/1/110/project/220/task/"+sourceKey,observedAt:"2026-01-10T10:00:00Z",
  market:"Fixture",siteName:"Fixture address",sourceText:"Original referral"});
const rejects=(status:number)=>(e:unknown)=>Boolean(e && typeof e==="object" && "status" in e && e.status===status);
test("re-encodes a still photo with upright pixels and removes embedded metadata",async()=>{
  const original=await sharp({create:{width:32,height:18,channels:3,background:"#194769"}})
    .withMetadata({orientation:6}).jpeg().toBuffer();
  const p=await normalizePropertyPhoto(original);
  assert.equal(p.width,18);assert.equal(p.height,32);
  const info=await sharp(p.bytes).metadata();
  assert.equal(info.format,"jpeg");assert.equal(info.exif,undefined);assert.equal(info.orientation,undefined);
  await assert.rejects(()=>normalizePropertyPhoto(Buffer.from("not an image")),rejects(400));
  await assert.rejects(()=>normalizePropertyPhoto(original.subarray(0,14)),rejects(400));
});
test("binds photos to property and observed source revision and checks scope on every read and receipt replay",async t=>{
  const sql=await memorySql(t);
  for(const f of ["040_acquisition_workspace.sql","044_acquisition_project_review.sql","049_acquisition_photos.sql"])
    await sql.exec(readFileSync("db/migrations/"+f,"utf8"));
  const {sites:[a,b]}=await importAcquisitionRecords(sql,"source","seed",{records:[task("330"),task("440")]});
  const input=photoInput.parse({siteId:a,siteVersion:1,sourceSystem:"asana",sourceKey:"330",sourceRevision:"first",
    category:"Approach",caption:"South entrance",attribution:"Site visit",observedOn:"2026-01-04"});
  const photo=await normalizePropertyPhoto(await sharp({create:{width:8,height:9,channels:3,background:"#196739"}}).png().toBuffer());
  const one=await savePropertyPhoto(sql,"reviewer","photo-a",input,photo,scope);
  assert.equal(one.replayed,false);
  const replay=await savePropertyPhoto(sql,"reviewer","photo-a",input,photo,scope);
  assert.equal(replay.id,one.id);assert.equal(replay.replayed,true);
  await assert.rejects(()=>savePropertyPhoto(sql,"reviewer","photo-a",{...input,caption:"Different"},photo,scope),rejects(409));
  await assert.rejects(()=>savePropertyPhoto(sql,"reviewer","photo-stale",{...input,sourceRevision:"previous"},photo,scope),rejects(409));
  await assert.rejects(()=>savePropertyPhoto(sql,"reviewer","site-stale",{...input,siteVersion:2},photo,scope),rejects(409));
  await assert.rejects(()=>savePropertyPhoto(sql,"reviewer","wrong-site",{...input,siteId:b},photo,scope),rejects(404));
  const privateOne=await savePropertyPhoto(sql,"custodian","private",{...input,caption:"Restricted original"},photo,null);
  assert.equal((await listPropertyPhotos(sql,a,null,null)).photos.length,2);
  const listing=await listPropertyPhotos(sql,a,scope,null);
  assert.deepEqual(listing.photos.map(r=>r.id),[one.id]);assert.equal(listing.sources[0].key,"330");
  for (const grant of [null,scope]) {
    const bindings=await listPropertyPhotos(sql,a,grant,null,false);
    assert.deepEqual(bindings,{photos:[],next:null,sources:listing.sources});
  }
  assert.ok(!JSON.stringify(listing).includes("image_bytes"));assert.ok(!JSON.stringify(listing).includes("Restricted original"));
  assert.deepEqual(await readPropertyPhoto(sql,a,one.id,scope),photo.bytes);
  await assert.rejects(()=>readPropertyPhoto(sql,a,privateOne.id,scope),rejects(404));
  await assert.rejects(()=>readPropertyPhoto(sql,b,one.id,null),rejects(404));
  await decideAcquisition(sql,"custodian","separate-private-decision",{siteId:a,expectedVersion:1,decision:"hold",reason:"Restricted approval input"});
  await assert.rejects(()=>readPropertyPhoto(sql,a,one.id,scope),rejects(404));
  await assert.rejects(()=>listPropertyPhotos(sql,a,scope,null),rejects(404));
  await assert.rejects(()=>savePropertyPhoto(sql,"reviewer","photo-a",input,photo,scope),rejects(404));
  assert.deepEqual(await readPropertyPhoto(sql,a,privateOne.id,null),photo.bytes);
});
