import test from "node:test";
import assert from "node:assert/strict";
import { groundFindings,groundScreenSource,filedAttribution } from "../../lib/spaces/automatedGround";
import { GroundModelAccessError, GroundResponseError, groundModelConfig, groundResponseFormat, openAiImageText } from "../../lib/spaces/groundScreenModel";
import type { SpaceSite } from "../../lib/spaces/spacePortfolio";

const date="2020-06-10", url="/api/data/photos/0123456789abcdef0123.jpg";
const photo={source:"site_visit",role:"access_spare",view_url:url,as_of:date,visibility:"map",
  analysis_permission:"team_owned" as const,analysis_permission_ref:"sample team capture"};
const site:SpaceSite={id:"PIPE-LAS-9999",city:"LAS",name:"Example",kind:"pipeline",stage:"desk",cohort:"active",
  mapped:false,linkedSiteIds:[],source:{deal_id:"PIPE-LAS-9999",kind:"pipeline",photos:[photo]}};

test("an authorized dated ground photo needs neither an aerial nor parcel number to become a lead",()=>{
  assert.equal(groundScreenSource(site)?.files.length,1);
  const sample=(props:object)=>groundScreenSource({...site,source:{...site.source!,photos:[{...photo,...props}]}});
  assert.equal(sample({as_of:""}),null);
  assert.equal(sample({as_of:"2020-02-30"}),null);
  assert.equal(sample({source:"google_street_view"}),null);
  assert.equal(sample({analysis_permission_ref:""}),null);
  assert.equal(groundScreenSource({...site,source:{...site.source!,photo_status:"Deferred"}}),null);
});
test("public imagery requires a located market point while filed photos qualify without one",()=>{
  const unfiled={...site,source:undefined};
  assert.equal(groundScreenSource({...unfiled,geometry:{type:"Point",coordinates:[0,0]}}),null);
  const located={...unfiled,geometry:{type:"Point",coordinates:[1,2]}};
  assert.deepEqual(groundScreenSource(located)?.point,{lat:2,lng:1});
  assert.equal(groundScreenSource({...located,streetAddress:"Example city (address after NDA)"}),null);
  assert.equal(groundScreenSource({...located,coordStatus:"failed"}),null);
});
test("source and capture attribution come from the selected photo; unseen remains a valid result",()=>{
  const meta={sourceUrl:url,date,attribution:"Example field team"};
  const entry={image:1,view:"entrance",area:"Front driveway",effect:"unseen",alignment:"uncertain",visibility:"occluded",observation:"A wall screens the rear.",nextCheck:"Check the rear access drawing."};
  const f=groundFindings({findings:[entry]},[meta]);
  assert.equal(f[0].effect,"unseen");
  assert.equal(f[0].sourceUrl,url);
  assert.equal(groundFindings({findings:[{...entry,effect:"candidate"}]},[meta])[0].effect,"unseen");
  assert.equal(groundFindings({findings:[{...entry,effect:"candidate",alignment:"matched",visibility:"clear"}]},[meta],"2022")[0].effect,"unseen");
  assert.throws(()=>groundFindings({findings:[{...entry,image:2}]},[meta]));
  assert.throws(()=>groundFindings({findings:[entry]},[meta,meta]));
  assert.throws(()=>groundFindings({findings:[{...entry,stalls:5}]},[meta]));
  assert.equal(filedAttribution({name:"test",photo:{...photo,attribution:"Mapillary"}}),null);
});
test("a preview never switches on paid image review, even with an OpenAI credential",()=>{
  const saved=process.env.VERCEL_ENV;
  try {process.env.VERCEL_ENV="preview";assert.equal(groundModelConfig(),null);}
  finally{if(saved===undefined)delete process.env.VERCEL_ENV;else process.env.VERCEL_ENV=saved;}
});

test("attributed Mapillary assets tolerate the historical other label and require agreeing ID, date and credited contributor",()=>{
  const open={...photo, role:"street_level",source:"other",analysis_permission:undefined,analysis_permission_ref:undefined,
    caption:"Mapillary 123456; captured "+date+" by sample-user. https://www.mapillary.com/app/?pKey=123456",
    attribution:"© sample-user / Mapillary (CC BY-SA)"};
  const source=(changes:object={})=>groundScreenSource({...site,source:{...site.source!,photos:[{...open,...changes}]}});
  assert.equal(source()?.files[0].meta.sourceUrl,"https://www.mapillary.com/app/?pKey=123456");
  assert.equal(source({as_of:"2020-01-01"}),null);
  assert.equal(source({attribution:"© another / Mapillary (CC BY-SA)"}),null);
  assert.equal(source({caption:open.caption.replace("pKey=123456","pKey=123457")}),null);
});

test("the image request uses the selected OpenAI credential and binds gateway routing to OpenAI only",async()=>{
  const originalFetch=globalThis.fetch;
  const keys=["VERCEL_ENV","OPENAI_API_KEY","AI_GATEWAY_API_KEY"] as const;
  const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
  try{
    delete process.env.VERCEL_ENV;
    process.env.OPENAI_API_KEY="synthetic-unit-test";
    process.env.AI_GATEWAY_API_KEY="synthetic-unit-test";
    const endpoints:string[]=[];
    const router:unknown[]=[];
    const formats:unknown[]=[];
    globalThis.fetch=async(url,init)=>{
      endpoints.push(String(url));
      const input=JSON.parse(String(init?.body));
      assert.equal(input.store,false);
      assert.equal(init?.redirect,"error");
      router.push(input.providerOptions);
      formats.push(input.response_format);
      return Response.json({choices:[{finish_reason:"stop",message:{content:"{}"}}]});
    };
    const req=(structured=false)=>openAiImageText("Return JSON",[{type:"text",text:"Synthetic image check"}],new AbortController().signal,96,structured);
    await req();
    delete process.env.OPENAI_API_KEY;
    await req(true);
    assert.deepEqual(endpoints,["https://api.openai.com/v1/chat/completions","https://ai-gateway.vercel.sh/v1/chat/completions"]);
    assert.deepEqual(router,[undefined,{gateway:{only:["openai"]}}]);
    assert.deepEqual(formats,[{type:"json_object"},groundResponseFormat]);
    const schema=groundResponseFormat.json_schema.schema;
    assert.equal(groundResponseFormat.json_schema.strict,true);
    assert.deepEqual(schema.required,["findings"]);
    assert.equal(schema.additionalProperties,false);
    assert.equal(schema.properties?.findings?.type,"array");
    globalThis.fetch=async()=>Response.json({error:{type:"access_denied",message:"Untrusted message"}},{status:403});
    await assert.rejects(req,(e:unknown)=>e instanceof GroundModelAccessError && e.reason==="model-access-denied" && e.message==="model-access-denied");
    globalThis.fetch=async()=>Response.json({error:{type:"not-an-approved-code",message:"Private text"}},{status:403});
    await assert.rejects(req,(e:unknown)=>e instanceof GroundModelAccessError && e.reason==="model-forbidden");
    globalThis.fetch=async()=>new Response("",{status:429});
    await assert.rejects(req,(e:unknown)=>e instanceof GroundResponseError && e.reason==="model-rate-limit");
    globalThis.fetch=async()=>new Response("",{status:402});
    await assert.rejects(req,GroundModelAccessError);
  } finally {
    globalThis.fetch=originalFetch;
    for(const k of keys){if(saved[k]===undefined) delete process.env[k];else process.env[k]=saved[k];}
  }
});

test("a failed provider lookup leaves an independent Mapillary finding available to the normal worker",async()=>{
  const {loadAutomaticPhotoInputs}=await import("../../lib/spaces/automatedGround");
  const {default:sharp}=await import("sharp");
  const jpeg=await sharp({create:{width:20,height:16,channels:3,background:"blue"}}).jpeg().toBuffer();
  const src=groundScreenSource({...site,source:undefined,streetAddress:"123 Synthetic Avenue",
    geometry:{type:"Point",coordinates:[1,2]}});
  assert.ok(src);
  const save=globalThis.fetch;
  const calls:string[]=[];
  try{
    globalThis.fetch=async(input,init)=>{
      const url=new URL(String(input)); calls.push(url.hostname);
      assert.ok(!url.href.includes("Synthetic")&&!url.href.includes(site.id));
      if(url.hostname==="api.kartaview.org")return Response.json({}, {status:503});
      if(url.hostname==="mapillary.img.arcgis.com")return Response.json({features:[{geometry:{x:1,y:2},
        attributes:{Name:"90071992547409977",CreatorName:"Example photographer",AcquisitionDate:Date.UTC(2021,1,2),
          ImagePath:"https://scontent-test.xx.fbcdn.net/m1/v/t6/synthetic",OrientedImageryType:"360"}}]});
      assert.equal(init?.redirect,"error");
      assert.equal(url.hostname,"scontent-test.xx.fbcdn.net");
      return new Response(new Uint8Array(jpeg),{headers:{"content-type":"image/jpeg"}});
    };
    const result=await loadAutomaticPhotoInputs(src,AbortSignal.timeout(2000));
    assert.equal(result.issue,"street-coverage");assert.equal(result.inputs.length,1);
    assert.equal(result.inputs[0].meta.sourceUrl,"https://www.mapillary.com/app/?pKey=90071992547409977");
    assert.equal(result.inputs[0].origin,"street");
    assert.equal(calls.filter(x=>x==="api.kartaview.org").length,1);
  }finally{globalThis.fetch=save;}
});
