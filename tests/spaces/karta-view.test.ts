import assert from "node:assert/strict";
import test from "node:test";
import { discoverKartaView, discoverKartaViewCoverage, readKartaViewImage } from "../../lib/spaces/kartaView";

const site = {lat:1.00037,lng:1.00061};
const storage = "https://storage1.openstreetcam.org/files/photo/2024/6/19/lth/fixture.jpg";
const cdn = (origin: string) => "https://cdn.kartaview.org/pr:sharp/"+Buffer.from(origin).toString("base64url");
const image = cdn(storage);
const sample = (id: number, change: Record<string,unknown>={}) => ({
  id,sequenceId:id,sequenceIndex:0,status:"active",visibility:"public",autoImgProcessingResult:"BLURRED",
  shotDate:"2024-06-19 09:16:00",dateProcessed:"2024-07-01",lat:site.lat,lng:site.lng-.0005,heading:90,
  imageLthUrl:image,projection:"PLANE",fieldOfView:"0",user:{username:"Sample contributor"},...change,
});

function provider(rows: unknown[]) {
  const calls: URL[] = [], store = new Map<string,string>();
  const cache = async ([command,key,value]: (string|number)[]) => {
    if (command==="GET") return store.get(String(key));
    store.set(String(key),String(value));
    return "OK";
  };
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(init?.redirect,"error");
    assert.equal(init?.headers,undefined);
    calls.push(new URL(String(url)));
    return Response.json({status:{apiCode:600},result:{data:rows,hasMoreData:true}});
  };
  return {cache,fetcher,calls};
}

test("one fixed public tile is shared by nearby sites; precise targeting happens locally", async () => {
  const api = provider([sample(1),sample(2)]);
  const [frame] = await discoverKartaView(site,api);
  assert.deepEqual(api.calls.map(url=>[url.hostname,url.searchParams.get("lat"),url.searchParams.get("lng")]),
    [["api.kartaview.org","1.000","1.000"]]);
  assert.deepEqual([...api.calls[0].searchParams.keys()].sort(),["itemsPerPage","lat","lng","orderBy","orderDirection","radius","zoomLevel"]);
  assert.equal(api.calls[0].searchParams.get("itemsPerPage"),"100");
  assert.equal(api.calls[0].searchParams.get("radius"),"480");
  assert.equal(frame.framing,"aligned");
  assert.equal(frame.distanceM,56);
  assert.equal(frame.revision,"2024-07-01");
  assert.equal(frame.date,"2024-06-19");
  assert.equal(frame.sourceUrl,"https://kartaview.org/details/1/0");
  assert.equal(frame.licenseUrl,"https://creativecommons.org/licenses/by-sa/4.0/");
  assert.match(frame.attribution,/Grab and KartaView Contributors.*Sample contributor/);
  assert.deepEqual(await discoverKartaView({lat:1.0019,lng:1.0019},api),[]);
  assert.equal(api.calls.length,5);
  await discoverKartaView({lat:1.0018,lng:1.0018},api);
  assert.equal(api.calls.length,5);
});

test("keeps uncertain framing distinct, checks dates, direction, distance, blur and asset origins", async () => {
  const rows = [
    sample(1,{heading:270}), sample(2,{lat:12,distance:1}), sample(3,{shotDate:"2024-02-30"}),
    sample(4,{visibility:"private"}),sample(5,{autoImgProcessingResult:"UNKNOWN"}),
    sample(6,{imageLthUrl:cdn("https://example.test/source.jpg")}),sample(7,{imageLthUrl:storage.replace("/lth/","/original/")}),
    sample(8,{heading:"0",fieldOfView:"0"}),sample(9),sample(10,{sequenceId:9,sequenceIndex:1}),sample(9),
  ];
  const frames = await discoverKartaView(site,provider(rows));
  assert.deepEqual(frames.map(x=>[x.sequenceId,x.framing]),[["9","aligned"],["8","uncertain"]]);
  assert.equal(frames[1].heading,undefined);
  assert.equal(frames[1].fieldOfView,undefined);
});

test("empty results cache, provider failures stay retryable and a response is capped before parsing", async () => {
  const api = provider([]);
  await assert.rejects(discoverKartaView(site,{...api,fetcher:async()=>new Response("",{status:429})}));
  await assert.rejects(discoverKartaView(site,{...api,fetcher:async()=>Response.json({status:{apiCode:400}})}));
  await assert.rejects(discoverKartaView(site,{...api,fetcher:async()=>new Response("{}",{headers:{"content-length":"3000000"}})}));
  await discoverKartaView(site,api);
  await discoverKartaView(site,api);
  assert.equal(api.calls.length,5);
  await discoverKartaView({lat:100,lng:900},api);
  assert.equal(api.calls.length,5);
});

test("only loads validated bounded JPEG bytes from provider image locations including redirects", async () => {
  const [frame] = await discoverKartaView(site,provider([sample(11)]));
  const jpg = new Uint8Array([255,216,255,224]);
  const fetcher: typeof fetch = async (url,init) => {
    assert.equal(init?.redirect,"manual");
    assert.equal(init?.headers,undefined);
    if (String(url)===image) return new Response(null,{status:302,headers:{location:storage}});
    assert.equal(String(url),storage);
    return new Response(jpg,{headers:{"content-type":"image/jpeg"}});
  };
  assert.deepEqual(await readKartaViewImage(frame,undefined,fetcher),Buffer.from(jpg));
  let calls = 0;
  await assert.rejects(readKartaViewImage(frame,undefined,async()=>{
    calls++;
    return new Response(null,{status:302,headers:{location:"https://example.test/bad.jpg"}});
  }),/location/);
  assert.equal(calls,1);
  await assert.rejects(readKartaViewImage(frame,undefined,async()=>new Response(jpg,{headers:{"content-type":"text/plain"}})),/type/);
  await assert.rejects(readKartaViewImage(frame,undefined,async()=>new Response("oops",{headers:{"content-type":"image/jpeg"}})),/JPEG/);
  await assert.rejects(readKartaViewImage(frame,undefined,async()=>new Response(jpg,{headers:{"content-type":"image/jpeg","content-length":"9000000"}})),/unavailable/);
});

test("shared subcenters recover an on-site approach when the coarse sequence representatives miss it", async () => {
  const samples = provider([]);
  const requested: string[] = [];
  const fetcher: typeof fetch = async url => {
    const q = new URL(String(url)).searchParams;
    const center = q.get("lat")+","+q.get("lng");
    requested.push(center);
    if (center === "0.999,0.999") return new Response(null,{status:500});
    const match = center === "1.001,1.001";
    return Response.json({status:{apiCode:600},result:{data:match ? [sample(3)] : [sample(7,{lat:1.008})],hasMoreData:false}});
  };
  const result = await discoverKartaViewCoverage(site,{...samples,fetcher});
  assert.deepEqual(result.frames.map(f=>f.id),["3"]);
  assert.equal(result.limited,true);
  assert.deepEqual(requested.sort(),["0.999,0.999","0.999,1.001","1.000,1.000","1.001,0.999","1.001,1.001"]);
});

test("a failing CDN rendition falls back to the same photo's second approved blurred rendition", async () => {
  const other = storage.replace("/lth/","/proc/");
  const [frame] = await discoverKartaView(site,provider([sample(12,{imageProcUrl:cdn(other),fileurlProc:other})]));
  const calls: string[] = [];
  const data = await readKartaViewImage(frame,undefined,async url=>{
    calls.push(String(url));
    if (String(url)===image) return new Response(null,{status:500});
    if (String(url)===cdn(other)) throw new TypeError("network error");
    return new Response(new Uint8Array([255,216,255,224]),{headers:{"content-type":"image/jpeg"}});
  });
  assert.equal(data.length,4);
  assert.deepEqual(calls,[image,cdn(other),other]);
});
