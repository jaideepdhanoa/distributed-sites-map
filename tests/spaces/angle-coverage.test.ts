import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { alternateAngles,summarizeAngleCoverage,type AngleFinding } from "../../lib/spaces/angleCoverage";
import { compatiblePhotoHistory,groundScreenSource,screenSitePhotos } from "../../lib/spaces/automatedGround";
import { anchorBatches } from "../../lib/spaces/photoAnchors";

test("inspection reports capture date and missing angle independently from the number of photos",()=>{
  const base:AngleFinding={view:"entrance",alignment:"matched",visibility:"clear",effect:"constraint",date:"2020-02",sourceUrl:"old"};
  const coverage=summarizeAngleCoverage({businessType:"Auto repair"},[base,
    {...base,date:"2026-09",visibility:"occluded",effect:"unseen",sourceUrl:"newer"},
    {...base,view:"exit",date:"",sourceUrl:"undated"},{...base,date:"2025",view:"parking",sourceUrl:"same"},
    {...base,date:"2025",view:"frontage",sourceUrl:"same"},
    {...base,view:"tow-loading",alignment:"different"},
    {...base,date:"2026-09-05",view:undefined}],new Date("2026-12-06T12:00:00Z"));
  const view=(v:string)=>coverage.views.find(x=>x.angle===v)!;
  assert.equal(view("entrance").status,"historical");
  assert.equal(view("entrance").newestCapture,"2026-09");
  assert.equal(view("entrance").newestClearCapture,"2020-02");
  assert.equal(view("exit").status,"undated");
  assert.equal(view("exit").sourceUrl,"undated");
  assert.equal(view("tow-loading").status,"missing");
  assert.equal(view("parking").status,"recent");
  assert.equal(coverage.nextView?.angle,"tow-loading");
  assert.equal(coverage.frames,4);
});

test("keeps every independent source and partitions landmark registration at the model boundary",()=>{
  assert.deepEqual(alternateAngles([1,2,3,4,5],n=>n===5 ? "rear" : "front"),[1,5,2,3,4]);
  const views=Array.from({length:16},(_,i)=>({sourceUrl:"sample"+i}));
  assert.deepEqual(anchorBatches(views).map(b=>b.length),[6,6,4]);
  assert.deepEqual(anchorBatches(Array(25).fill(views[0])).map(b=>b.length),[18,7]);
});

test("thirteen independently sourced photographs resume across runs without repeating inspection",async()=>{
  const saved=globalThis.fetch;
  const envars=["KV_REST_API_URL","KV_REST_API_TOKEN","OPENAI_API_KEY","VERCEL_ENV","SPACE_PUBLIC_GROUND_DISCOVERY"] as const;
  const env=Object.fromEntries(envars.map(k=>[k,process.env[k]]));
  const kv=new Map<string,string>();const modelCounts:number[]=[];
  const jpgs=await Promise.all(Array.from({length:13},(_,i)=>sharp({create:{width:24,height:20,channels:3,background:{r:i*15,g:30,b:80}}}).jpeg().toBuffer()));
  try{
    delete process.env.VERCEL_ENV;delete process.env.SPACE_PUBLIC_GROUND_DISCOVERY;
    process.env.KV_REST_API_URL="https://synthetic-kv.example";process.env.KV_REST_API_TOKEN="synthetic";
    process.env.OPENAI_API_KEY="synthetic";
    globalThis.fetch=async(input,init)=>{
      const u=new URL(String(input));
      if(u.host==="synthetic-kv.example"){
        const [cmd,...args]=JSON.parse(String(init?.body));
        let result:unknown;
        switch(cmd) {
          case "GET":result=kv.get(args[0]) ?? null;break;
          case "MGET":result=args.map((k:string)=>kv.get(k) ?? null);break;
          case "SET": if(args.includes("NX") && kv.has(args[0])) result=null;
            else {kv.set(args[0],args[1]);result="OK";} break;
          case "INCR":result=1;break;
          case "EXPIRE":result=1;break;
          case "DEL":result=kv.delete(args[0])?1:0;break;
          case "EVAL":{
            const [,n,...rest]=args; const keys=rest.slice(0,n),values=rest.slice(n);
            assert.equal(kv.get(keys[0]),values[0]);
            if(n===1){kv.delete(keys[0]);result=1;}
            else {kv.set(keys[1],values[1]);if(n>=3 && values[3]==="1")kv.set(keys[2],values[1]);result="OK";}
            break;
          }
          default:throw Error("Unexpected test store operation "+cmd);
        }
        return Response.json({result});
      }
      if(u.host==="mapillary.img.arcgis.com")return Response.json({features:jpgs.map((_,i)=>({
        attributes:{Name:String(i+100),CreatorName:"Tester",AcquisitionDate:Date.UTC(2025,5,i+1),OrientedImageryType:"360",Sequence:String(i),
          ImagePath:"https://scontent-test.xx.fbcdn.net/m1/v/t6/image"+i},geometry:{x:1.00001*i/100000+1,y:2}}))});
      if(u.host==="api.kartaview.org")return Response.json({status:{apiCode:600},result:{data:[]}});
      if(u.host==="scontent-test.xx.fbcdn.net")return new Response(new Uint8Array(jpgs[Number(u.pathname.match(/image(\d+)$/)![1])]),{headers:{"content-type":"image/jpeg"}});
      assert.equal(u.host,"api.openai.com");
      const body=JSON.parse(String(init?.body));
      const count=body.messages[1].content.filter((p:{type:string})=>p.type==="image_url").length;
      modelCounts.push(count);
      const findings=Array.from({length:count},(_,i)=>({image:i+1,view:"entrance",area:"Access",observation:"A turn is visible.",
        effect:"candidate",alignment:"matched",visibility:"clear",nextCheck:"Check the turning path."}));
      return Response.json({choices:[{finish_reason:"stop",message:{content:JSON.stringify({findings})}}]});
    };
    const s=groundScreenSource({id:"PIPE-LAS-9999",city:"LAS",name:"Synthetic",kind:"pipeline",stage:"Desk",cohort:"active",mapped:true,
      geometry:{type:"Point",coordinates:[1,2]},linkedSiteIds:[]});
    assert.ok(s);
    const run=()=>screenSitePhotos(s,"synthetic-receipt",AbortSignal.timeout(8000),{});
    assert.equal(await run(),"deferred");assert.equal(kv.has("synthetic-receipt"),false);
    assert.equal(await run(),"reviewed");assert.equal(await run(),"current");
    assert.deepEqual(modelCounts,[6,6,1]);
    const receipt=JSON.parse(kv.get("synthetic-receipt")!);
    assert.equal(receipt.findings.length,13);
    assert.equal(new Set(receipt.findings.map((f:AngleFinding)=>f.sourceUrl)).size,13);
    assert.ok(receipt.reviewedAt && receipt.checkedAt && receipt.nextCheckAt);
  }finally{
    globalThis.fetch=saved;
    for(const k of envars){if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];}
  }
});

test("additive photo intake can retain reviewed evidence only while its prior content and permissions match",()=>{
  const key="openai-ground:"+"a".repeat(64);
  const previous=JSON.stringify({key,fileStamps:["file-A-with-permission","file-B-with-permission"]});
  assert.equal(compatiblePhotoHistory(previous,["file-A-with-permission","file-B-with-permission","file-C"]),key);
  assert.equal(compatiblePhotoHistory(previous,["file-A-with-permission"]),null);
  assert.equal(compatiblePhotoHistory(previous,["file-A-with-permission","file-B-replaced"]),null);
  assert.equal(compatiblePhotoHistory(JSON.stringify({key:"other:record",fileStamps:[]}),[]),null);
});
