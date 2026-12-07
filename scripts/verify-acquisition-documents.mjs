import { createHmac } from "node:crypto";
import { pathToFileURL } from "node:url";

const metadata = "/api/acquisition/depot-documents";
const asset = "/api/acquisition/depot-document-page";
const queue = "/api/acquisition/depot-document-jobs";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const statuses = ["needs_review","queued","processing","extracted","unavailable","unsupported"];
const kinds = ["identity","plan","parking","service","power","access","charging"];
const readOnly = {maxRedirects:0};
function check(value) { if (!value) throw Error("Document release check failed."); }

function pageQuery(selection, job, page) {
  return new URLSearchParams({...selection,jobId:job.id,version:job.resultId,page:String(page.page)}).toString();
}
const missingId = "00000000-0000-4000-8000-000000000000";

export async function verifyDocumentRead(client, selection, restricted = false) {
  const shared = Object.hasOwn(selection,"distributedSiteId");
  const response = await client.get(metadata+"?"+new URLSearchParams(selection),readOnly);
  if (restricted) {
    check([403,404].includes(response.status()));
    const denied = await client.get(asset+"?"+pageQuery(selection,{id:missingId,resultId:missingId},{page:1}),readOnly);
    check([403,404].includes(denied.status()));
    return {documents:"restricted",preview:"restricted"};
  }
  check(response.ok() && /no-store/i.test(response.headers()["cache-control"] || ""));
  const body = await response.json();
  check(["ready","migration-pending"].includes(body.status) && Array.isArray(body.documents));
  const missing = await client.get(asset+"?"+pageQuery(selection,{id:missingId,resultId:missingId},{page:1}),readOnly);
  check(missing.status() === 404);
  if (body.status === "migration-pending") {
    check(!body.documents.length);
    return {documents:"migration-pending",preview:"none"};
  }
  let preview = "none";
  let matchedEvidence = false;
  for (const document of body.documents) {
    check(uuid.test(document.id) && uuid.test(document.siteId) && (shared || document.siteId === selection.siteId));
    check(typeof document.title === "string" && typeof document.premises === "string" &&
      statuses.includes(document.status) && Array.isArray(document.pages));
    check(!shared || (document.documentHref === null && document.status === "extracted" && document.pages.length > 0));
    check(document.status === "extracted" || !document.pages.length);
    for (const page of document.pages) {
      check(Number.isInteger(page.page) && page.page > 0 && ["matched","unresolved"].includes(page.match) &&
        Array.isArray(page.regions) && (!shared || page.match === "matched"));
      check(page.match === "matched" || (!page.regions.length && page.imageHref === null));
      for (const region of page.regions) {
        check(kinds.includes(region.kind) && typeof region.text === "string" && region.text.trim() &&
          Array.isArray(region.box) && region.box.length === 4 &&
          region.box.every(n => Number.isFinite(n) && n >= 0 && n <= 1) &&
          region.box[0] < region.box[2] && region.box[1] < region.box[3]);
      }
      if (page.match === "matched" && page.regions.length > 0) matchedEvidence = true;
      if (page.imageHref === null) continue;
      check(uuid.test(document.resultId) && page.imageHref === asset+"?"+pageQuery(selection,document,page));
      if (preview !== "none") continue;
      // Construct the first-party request from validated IDs. Never follow the source's download URL.
      const image = await client.get(asset+"?"+pageQuery(selection,document,page),readOnly);
      check(image.ok() && image.headers()["content-type"] === "image/jpeg" &&
        /no-store/i.test(image.headers()["cache-control"] || "") && image.headers()["x-content-type-options"] === "nosniff");
      const bytes = await image.body();
      check(bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length-2) === 0xffd9);
      preview = "verified";
    }
  }
  return {documents:body.documents.length ? "available" : "empty",preview,matchedEvidence};
}

export async function verifyDocumentQueue(client, release, options = {}) {
  const releaseHeader = {"X-Acquisition-Release":release};
  const denied = await client.get(queue,{...readOnly,headers:releaseHeader});
  check([401,403].includes(denied.status()));
  if (!options.token) return "restricted";
  const headers = {...releaseHeader,Authorization:"Bearer "+options.token};
  const fetch = (path,extra={}) => client.get(path,{...readOnly,headers:{...headers,...extra}});
  const wrongRelease = (release[0] === "a" ? "b" : "a")+release.slice(1);
  check((await fetch(queue,{"X-Acquisition-Release":wrongRelease})).status() === 409);
  check((await fetch("/api/acquisition/import?propertyStatus=1")).status() === 403);
  check((await fetch(metadata+"?siteId="+missingId)).status() === 401);
  const response = await fetch(queue);
  check(response.ok());
  const body = await response.json();
  check(["ready","migration-pending"].includes(body.status));
  const fields = ["eligibleReferrals","referralsWithReferences","referralsWithMatchedPages","referralsWithoutReferences",
    "documents","rightsHeld",...statuses,"revoked","matchedPages","regions"];
  check(Object.keys(body).every(k=>["status","counts"].includes(k)) && body.counts &&
    Object.keys(body.counts).length === fields.length &&
    fields.every(k => Number.isSafeInteger(body.counts[k]) && body.counts[k]>=0));
  return body.status;
}

export function workerToken(environment) {
  if (environment.DEPOT_DOCUMENT_QA_TOKEN) return environment.DEPOT_DOCUMENT_QA_TOKEN;
  const secret = environment.DEPOT_DOCUMENT_QA_CRON_KEY?.trim();
  return secret ? createHmac("sha256",secret).update("moove:depot-document-worker:v1").digest("hex") : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let client;
  try {
    const release = process.env.EXPECTED_SHA || "";
    check(/^[a-f0-9]{40}$/.test(release));
    const token = workerToken(process.env);
    delete process.env.DEPOT_DOCUMENT_QA_CRON_KEY;
    delete process.env.DEPOT_DOCUMENT_QA_TOKEN;
    check(token);
    const {request} = await import("@playwright/test");
    client = await request.newContext({baseURL:"https://distributedsites.com",timeout:30000});
    const status = await verifyDocumentQueue(client,release,{token});
    console.log(JSON.stringify({documentQueue:status,operatorScope:"verified"}));
    if (process.env.REQUIRE_DOCUMENT_SCHEMA === "1") check(status === "ready");
  } catch {
    console.error("Document queue verification failed.");
    process.exitCode = 1;
  } finally {
    await client?.dispose().catch(()=>{});
  }
}
