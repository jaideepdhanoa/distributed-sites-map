import { strict as assert } from "node:assert";
import test from "node:test";
import sharp from "sharp";
import { matchPhotoAreas } from "../../lib/spaces/photoAnchorModel";
import type { Assessment, Zone } from "../../lib/spaces/options";

const a:Zone={kind:"pad",label:"local east-parcel memo",points:[[0,10],[50,10],[50,45],[0,45]]};
const b:Zone={kind:"vacuum",label:"internal tenant memo",points:[[50,10],[85,10],[85,45],[50,45]]};
const frame={id:"original-raster",width:200,height:100,src:"private/source-reference",source:"unpublished source",date:"2024-01-01",
  metersPerPixel:.75};
const row:Assessment={status:"reviewed",summary:"internal deal summary",segment:"wash",cohort:"active",recorded:null,
  baseline:"unconfirmed",image:frame,zones:[a,b],revision:"fixture-r1"};
const marks=[
  {feature:"canopy end",aerial:"square canopy tip next to the wall",ground:"short canopy edge meets the wall"},
  {feature:"retaining wall",aerial:"turns toward the canopy end",ground:"wall corner just below the canopy tip"},
];

async function fixture() {
  const source=sharp({create:{width:200,height:100,channels:3,background:"#eee"}});
  const aerial=await source.clone().png().toBuffer(), image=await source.jpeg().toBuffer();
  return {aerial,assessment:row,fields:[{id:"private-area-a",zone:a},{id:"private-area-b",zone:b}],
    views:[{id:"private-observation",area:"End row",description:"The canopy terminates at the wall corner.",image}],
    signal:new AbortController().signal};
}

test("only a unique, independently corroborated photo match is returned, and compiled prompts keep source identifiers local",async t=>{
  const originalKey=process.env.OPENAI_API_KEY, originalEnv=process.env.VERCEL_ENV;
  t.after(()=>{
    if(originalKey===undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY=originalKey;
    if(originalEnv===undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV=originalEnv;
  });
  process.env.OPENAI_API_KEY="synthetic-unit-test"; delete process.env.VERCEL_ENV;
  const args=await fixture();
  const match={view:"V1",fields:["F1"],landmarks:marks};
  let result={matches:[match]};
  let requests=0;
  t.mock.method(globalThis,"fetch",async(_url:unknown,init:RequestInit)=>{
    requests++;
    const body=JSON.parse(String(init.body));
    assert.equal(body.response_format.json_schema.name,"match_photo_to_outline");
    assert.equal(body.response_format.json_schema.strict,true);
    assert.equal(body.store,false);
    const content=body.messages[1].content;
    assert.equal(content.filter((part:{type:string})=>part.type==="image_url").length,2);
    assert.equal(content.some((part:{text?:string})=>part.text?.includes("P1")),true);
    assert.doesNotMatch(JSON.stringify(content),/private-|local east-parcel memo|internal tenant memo|internal deal summary|unpublished source/i);
    return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify(result)}}]});
  });
  const [located]=await matchPhotoAreas(args);
  assert.equal(located.id,"private-observation"); assert.equal(located.field,"private-area-a");
  assert.match(located.landmark,/canopy end/); assert.match(located.landmark,/retaining wall/);
  for(const wrong of [
    {...match,fields:[]}, {...match,fields:["F1","F2"]}, {...match,landmarks:[marks[0]]},
    {...match,landmarks:[marks[0],{...marks[0],feature:"Canopy-end"}]},
  ]) {
    result={matches:[wrong]};
    assert.deepEqual(await matchPhotoAreas(args),[]);
  }
  for(const wrong of [{...match,view:"V2"},{...match,fields:["F3"]}]) {
    result={matches:[wrong]};
    await assert.rejects(matchPhotoAreas(args),/Invalid photo-to-outline response/);
  }
  const second={...args.views[0],id:"private-other-lead"};
  result={matches:[match,match]};
  await assert.rejects(matchPhotoAreas({...args,views:[...args.views,second]}),/Invalid photo-to-outline response/);
  assert.equal(requests,8);
});

test("no provider call when geometry is missing, incompatible, overlapping, unregistered, or outside the assessment",async t=>{
  t.mock.method(globalThis,"fetch",async()=>assert.fail("unexpected model request"));
  const args=await fixture(), overlap={...b,points:a.points};
  assert.deepEqual(await matchPhotoAreas({...args,assessment:{...row,status:"hold"}}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,assessment:{...row,image:{...frame,metersPerPixel:undefined}}}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,assessment:{...row,image:{...frame,width:400}}}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,assessment:{...row,zones:[overlap]},fields:[args.fields[0]]}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,assessment:{...row,zones:[a,overlap]},fields:[args.fields[0]]}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,fields:[args.fields[0],args.fields[0]]}),[]);
  assert.deepEqual(await matchPhotoAreas({...args,fields:[args.fields[0],{...args.fields[0],id:"different-name"}]}),[]);
});
