import test from "node:test";
import assert from "node:assert/strict";
import {verifyDocumentRead,verifyDocumentQueue,workerToken} from "../../scripts/verify-acquisition-documents.mjs";

const siteId="10000000-0000-4000-8000-000000000001";
const jobId="20000000-0000-4000-8000-000000000002";
const version="30000000-0000-4000-8000-000000000003";
const release="a".repeat(40);
const docs="/api/acquisition/depot-documents";
const asset="/api/acquisition/depot-document-page";
const queue="/api/acquisition/depot-document-jobs";
const selection={siteId};
const imageHref=asset+"?"+new URLSearchParams({siteId,jobId,version,page:"1"});
const page={page:1,match:"matched",regions:[{kind:"parking",text:"Example row",box:[0.1,0.1,0.9,0.8]}],imageHref};
const document={id:jobId,siteId,resultId:version,title:"Example drawing",premises:"Example premises",status:"extracted",documentHref:null,pages:[page]};
function reply(status, data, headers={}) {
  return {status:()=>status,ok:()=>status>=200 && status<300,headers:()=>({"cache-control":"private, no-store",...headers}),
    json:async()=>data,body:async()=>data};
}
function reader(documents, render=()=>reply(200,Buffer.from([255,216,255,217]),{"content-type":"image/jpeg","x-content-type-options":"nosniff"})) {
  const requests=[];
  return {requests,async get(path,options) {
    requests.push(path);
    assert.equal(options.maxRedirects,0);
    if(path.startsWith(docs+"?")) return reply(200,{status:"ready",documents});
    if(path===imageHref) return render();
    if(path.startsWith(asset+"?")) return reply(404,{});
    throw Error("Unrecognized read");
  }};
}

test("source document read verifies a private versioned preview without fetching its original source",async()=>{
  const api=reader([{...document,documentHref:"https://example.org/private",sourceHref:"https://example.org/referral"}]);
  assert.deepEqual(await verifyDocumentRead(api,selection),{documents:"available",preview:"verified",matchedEvidence:true});
  assert.equal(api.requests.length,3);
  assert.ok(api.requests.every(path=>path.startsWith("/api/acquisition/")));
  assert.deepEqual(await verifyDocumentRead(reader([]),selection),{documents:"empty",preview:"none",matchedEvidence:false});
});

test("release checks reject external previews, wrong versions, mismatched premises and invalid bytes",async()=>{
  for(const bad of [
    {...document,siteId:jobId},{...document,pages:[{...page,imageHref:"https://example.org/private"}]},
    {...document,pages:[{...page,imageHref:imageHref+"&extra=1"}]},
    {...document,pages:[{...page,match:"unresolved"}]},
    {...document,pages:[{...page,regions:[{kind:"parking",text:"Test",box:[0.4,0.3,0.1,0.2]}]}]},
  ]) await assert.rejects(verifyDocumentRead(reader([bad]),selection));
  await assert.rejects(verifyDocumentRead(reader([document],()=>reply(200,Buffer.from("html"),{"content-type":"text/html"})),selection));
  await assert.rejects(verifyDocumentRead(reader([{...document,documentHref:"https://example.org/original"}]),{distributedSiteId:"PIPE-PHX-9997"}));
});

test("a summary reader must be denied metadata and page bytes",async()=>{
  const deny={get:async(_path,opts)=>{assert.equal(opts.maxRedirects,0);return reply(403,{})}};
  assert.deepEqual(await verifyDocumentRead(deny,selection,true),{documents:"restricted",preview:"restricted"});
  await assert.rejects(verifyDocumentRead(reader([]),selection,true));
  await assert.rejects(verifyDocumentRead({get:async path=>reply(path.startsWith(asset)?200:403,{})},selection,true));
});

test("the worker readback requires release pinning and cannot reuse the token for baseline or human data",async()=>{
  const token=workerToken({DEPOT_DOCUMENT_QA_CRON_KEY:"example only"});
  assert.match(token,/^[a-f0-9]{64}$/);
  assert.equal(workerToken({DEPOT_DOCUMENT_QA_TOKEN:"dedicated",DEPOT_DOCUMENT_QA_CRON_KEY:"ignored"}),"dedicated");
  const counts={eligibleReferrals:8,referralsWithReferences:5,referralsWithMatchedPages:2,referralsWithoutReferences:3,
    documents:7,rightsHeld:1,needs_review:2,queued:1,processing:0,extracted:2,unavailable:1,unsupported:1,revoked:0,matchedPages:3,regions:6};
  const checks=[];
  const api={async get(path,{headers,maxRedirects}) {
    assert.equal(maxRedirects,0);
    checks.push(path);
    if(!headers.Authorization) return reply(401,{});
    assert.equal(headers.Authorization,"Bearer "+token);
    if(headers["X-Acquisition-Release"]!==release)return reply(409,{});
    if(path===queue)return reply(200,{status:"ready",counts});
    return reply(path.startsWith(docs)?401:403,{});
  }};
  assert.equal(await verifyDocumentQueue(api,release,{token}),"ready");
  assert.equal(checks.length,5);
  const held=counts.rightsHeld;
  delete counts.rightsHeld;
  await assert.rejects(verifyDocumentQueue(api,release,{token}));
  counts.rightsHeld=held;
  counts.unexpected="unapproved output";
  await assert.rejects(verifyDocumentQueue(api,release,{token}));
});
