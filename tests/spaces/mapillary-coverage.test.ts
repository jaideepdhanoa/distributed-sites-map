import assert from "node:assert/strict";
import test from "node:test";
import { discoverMapillaryCoverage, readMapillaryImage } from "../../lib/spaces/mapillaryCoverage";

const point={lat:1.22,lng:1.35};
const url="https://scontent-test.xx.fbcdn.net/m1/v/t6/synthetic_image?fixture=1";
const date=Date.UTC(2024,6,8);
const fixture=(id:string, props:Record<string,unknown>={})=>({
  geometry:{x:point.lng-.0004,y:point.lat},
  attributes:{Name:id,ImagePath:url,CreatorName:"Synthetic Author",AcquisitionDate:date,
    CameraHeading:90,HorizontalFieldOfView:75,OrientedImageryType:"Horizontal",Sequence:id,...props},
});
function provider(features:unknown[], limited=false){
  const urls:URL[]=[];
  const fetcher:typeof fetch=async(input,init)=>{
    assert.equal(init?.redirect,"error"); assert.equal(init?.headers,undefined);
    urls.push(new URL(String(input)));
    return Response.json({exceededTransferLimit:limited,features});
  };
  return {urls,fetcher};
}
test("only geographic bounds reach the allowlisted catalog; named credits and original string IDs survive",async()=>{
  const {urls,fetcher}=provider([fixture("90071992547409931"),fixture("222",{AcquisitionDate:date+86400000})]);
  const {frames,limited}=await discoverMapillaryCoverage({...point,name:"fixture-private"} as typeof point,undefined,fetcher);
  assert.equal(limited,false); assert.equal(urls.length,1);
  assert.equal(urls[0].origin,"https://mapillary.img.arcgis.com");
  assert.equal(urls[0].pathname,"/arcgis/rest/services/Mapillary/FeatureServer/0/query");
  assert.equal(urls[0].searchParams.get("orderByFields"),"AcquisitionDate DESC");
  assert.doesNotMatch(urls[0].href,/fixture-private/);
  assert.deepEqual([...urls[0].searchParams.keys()].sort(),["f","geometry","geometryType","inSR","orderByFields","outFields","outSR","resultRecordCount","returnGeometry","spatialRel","where"].sort());
  assert.equal(frames[0].date,"2024-07-09");
  assert.equal(frames[1].sourceUrl,"https://www.mapillary.com/app/?pKey=90071992547409931");
  assert.equal(frames[1].licenseUrl,"https://creativecommons.org/licenses/by-sa/4.0/");
  assert.match(frames[1].attribution,/Synthetic Author.*Mapillary.*Esri/);
});
test("rejects unidentified, unlicensed-looking, undated, misdirected and far cameras, preserves uncertainty",async()=>{
  const far={...fixture("7"),geometry:{x:10,y:10}};
  const {fetcher}=provider([fixture("1",{CreatorName:""}),fixture("2",{AcquisitionDate:"2024-01-01"}),
    fixture("3",{ImagePath:"https://example.test/m1/v/t6/a.jpg"}),fixture("4",{CameraHeading:270}),
    fixture("5",{ImagePath:"https://scontent-test.xx.fbcdn.net/elsewhere.jpg"}),
    fixture("6",{AcquisitionDate:Date.now()+86400000}),far,fixture("8",{CameraHeading:null}),
    fixture("9",{CameraHeading:270,OrientedImageryType:"360"}),fixture("numeral")],true);
  const got=await discoverMapillaryCoverage(point,undefined,fetcher);
  assert.equal(got.limited,true);
  assert.deepEqual(got.frames.map(f=>[f.sequence,f.framing]),[["9","aligned"],["8","uncertain"]]);
  const calls=provider([]);await discoverMapillaryCoverage({lat:NaN,lng:0},undefined,calls.fetcher);
  assert.equal(calls.urls.length,0);
});
test("catalog and JPEG reads have size and type bounds; provider errors remain retryable",async()=>{
  const {frames}=await discoverMapillaryCoverage(point,undefined,provider([fixture("1")]).fetcher);
  const jpg=new Uint8Array([255,216,255,224]);
  assert.deepEqual(await readMapillaryImage(frames[0],undefined,async(input,init)=>{
    assert.equal(String(input),url);assert.equal(init?.redirect,"error");
    return new Response(jpg,{headers:{"Content-Type":"image/jpeg"}});
  }),Buffer.from(jpg));
  await assert.rejects(readMapillaryImage(frames[0],undefined,async()=>new Response("html",{headers:{"Content-Type":"image/jpeg"}})),/JPEG/);
  await assert.rejects(readMapillaryImage(frames[0],undefined,async()=>new Response(jpg,{headers:{"Content-Type":"text/plain"}})),/type/);
  await assert.rejects(readMapillaryImage({...frames[0],imageUrl:"https://user@untrusted.test/image.jpg"},undefined,async()=>{throw Error("should not fetch");}),/location/);
  await assert.rejects(discoverMapillaryCoverage(point,undefined,async()=>Response.json({error:{code:429}})),/coverage/);
  await assert.rejects(discoverMapillaryCoverage(point,undefined,async()=>new Response("{}",{headers:{"Content-Length":"4000000"}})),/unavailable/);
});

test("a successful empty ArcGIS layer is distinguishable from malformed coverage",async()=>{
  const empty={geometryType:"esriGeometryPoint",objectIdFieldName:"OBJECTID",spatialReference:{wkid:4326},
    fields:[{name:"ImagePath"}],exceededTransferLimit:false};
  assert.deepEqual(await discoverMapillaryCoverage(point,undefined,async()=>Response.json(empty)),{frames:[],limited:false});
  for(const input of [{}, {...empty,fields:[]}, {...empty,error:{code:403}}]){
    await assert.rejects(discoverMapillaryCoverage(point,undefined,async()=>Response.json(input)),/coverage/);
  }
});
