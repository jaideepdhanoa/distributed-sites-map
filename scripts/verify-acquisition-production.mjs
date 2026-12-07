import { chromium, request } from "@playwright/test";
import { verifyDocumentRead } from "./verify-acquisition-documents.mjs";

const origin = "https://distributedsites.com";
const apiPaths = new Set([
  "/api/data/selection-review", "/api/me", "/api/acquisition", "/api/acquisition/detail", "/api/acquisition/property-link",
  "/api/acquisition/location", "/api/acquisition/photos", "/api/acquisition/property-evidence",
  "/api/acquisition/verification", "/api/acquisition/map", "/api/acquisition/property-research",
  "/api/acquisition/depot-documents", "/api/acquisition/depot-document-page",
]);

function allowed(raw, method) {
  const url = new URL(raw);
  if (url.origin !== origin || url.username || url.password || !["GET", "HEAD"].includes(method)) return false;
  return apiPaths.has(url.pathname) || url.pathname === "/acquisition" || url.pathname === "/selection-review" ||
    /^\/properties\/[0-9a-f-]{36}$/i.test(url.pathname) || url.pathname.startsWith("/_next/static/") ||
    ["/icon.svg", "/favicon.ico", "/manifest.webmanifest", "/maplibre-gl-worker.js"].includes(url.pathname);
}

function requireResult(value) { if (!value) throw Error("Check failed"); }

// Only fixed capabilities and stage labels may cross into a workflow log.
const receipt = { signedIn:false, distributedSites:false, scope:"unchecked", intake:false, dossier:"unchecked", location:"unchecked", propertyMap:false, propertyResearch:"unchecked", documents:"unchecked", preview:"unchecked", sharedDocuments:"unchecked" };
let stage = "release", client, browser;
try {
  requireResult(/^[a-f0-9]{40}$/.test(process.env.EXPECTED_SHA || ""));
  client = await request.newContext({ baseURL:origin, timeout:30000 });
  let deployed = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const login = await client.get("/login", { maxRedirects:0 });
    if (login.ok() && /<meta\b[^>]*name="build-sha"[^>]*content="([a-f0-9]{40})"/i.exec(await login.text())?.[1] === process.env.EXPECTED_SHA) {
      deployed = true;
      break;
    }
    if (attempt < 29) await new Promise(resolve => setTimeout(resolve, 5000));
  }
  requireResult(deployed);

  stage = "sign-in";
  const {E2E_USERNAME:username, E2E_PASSWORD:password} = process.env;
  requireResult(username && password);
  requireResult((await client.post("/api/login", { data:{username,password}, maxRedirects:0 })).ok());
  delete process.env.E2E_USERNAME;
  delete process.env.E2E_PASSWORD;
  const me = await client.get("/api/me", {maxRedirects:0});
  requireResult(me.ok());
  const account = await me.json();
  requireResult(typeof account.canViewAcquisition === "boolean");
  receipt.signedIn = true;

  browser = await chromium.launch();
  const context = await browser.newContext({ storageState:await client.storageState(), serviceWorkers:"block" });
  await context.routeWebSocket(/.*/, socket => socket.close());
  await context.route("**/*", async route => {
    const req = route.request();
    if (!allowed(req.url(), req.method())) return route.abort();
    try {
      // Cap redirects at every hop, including redirects on first-party assets.
      const res = await route.fetch({maxRedirects:0});
      const next = res.headers().location;
      if (next && !allowed(new URL(next, req.url()).href, req.method())) return route.abort();
      await route.fulfill({response:res});
    } catch { await route.abort().catch(() => {}); }
  });

  const page = await context.newPage();
  page.setDefaultTimeout(120000);
  stage = "distributed-sites";
  const [selection] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === "/api/data/selection-review" && r.request().method() === "GET"),
    page.goto(origin + "/selection-review", {waitUntil:"domcontentloaded"}),
  ]);
  requireResult(selection.ok());
  await page.getByRole("heading", {name:"Selection review", exact:true}).waitFor();
  await page.locator('main [aria-live="polite"]').filter({hasText:/^\d+ of \d+ active sites$/}).waitFor();
  receipt.distributedSites = true;

  stage = "intake";
  const access = await client.get("/api/acquisition?pageSize=1", {maxRedirects:0});
  if (!account.canViewAcquisition) {
    requireResult(access.status() === 403);
    receipt.scope = "distributed-sites-only";
    stage = "acquisition-access";
    throw Error("Acquisition access unavailable");
  }
  requireResult(access.ok());
  const {canReadPrivateSources} = await access.json();
  if (process.env.REQUIRE_FULL_SOURCE === "1") requireResult(canReadPrivateSources === true);
  requireResult(typeof canReadPrivateSources === "boolean");
  await page.goto(origin + "/acquisition", {waitUntil:"domcontentloaded"});
  const intake = page.getByRole("region", {name:"Intake", exact:true});
  const referral = intake.locator(".acq-record-link").first();
  await referral.waitFor();
  receipt.intake = true;
  const evidence = intake.locator('a[href^="/properties/"]').first();
  const hasSource = await evidence.count() > 0;
  receipt.scope = canReadPrivateSources ? "full-source" : hasSource ? "project-source" : "summary";
  requireResult(!canReadPrivateSources || hasSource);

  stage = "dossier";
  if (hasSource) {
    const [res] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === "/api/acquisition/location" && r.request().method() === "GET"),
      evidence.click(),
    ]);
    requireResult(res.ok() && /^\/properties\/[0-9a-f-]{36}$/i.test(new URL(page.url()).pathname));
    await page.getByRole("heading", {name:"Location and imagery", exact:true}).waitFor();
    receipt.dossier = "source";
    stage = "location";
    const location = await res.json();
    requireResult(["source-pin","linked-pin","geocoded","pending","available","needs-review","no-address","outside-coverage"].includes(location.status));
    receipt.location = location.point ? "point-visible" : "review-state-visible";

    stage = "property-research";
    const siteId = new URL(res.url()).searchParams.get("siteId");
    requireResult(/^[0-9a-f-]{36}$/i.test(siteId || ""));
    const response = await client.get("/api/acquisition/property-research?" + new URLSearchParams({siteId}), {maxRedirects:0});
    requireResult(response.ok());
    const research = await response.json();
    requireResult(research.siteId === siteId && ["pending","ready","failed"].includes(research.status));
    requireResult(["parcel","imagery","access","power"].every(key => research.categories.some(category => category.key === key)));
    await page.getByRole("region", {name:"Shared property research",exact:true}).waitFor();
    const uses = page.getByRole("group", {name:"Assessment use",exact:true});
    for (const name of ["Charging","Service depot","Parking"]) await uses.getByRole("button",{name,exact:true}).waitFor();
    receipt.propertyResearch = research.status;
    requireResult(research.status !== "failed");
    stage = "depot-documents";
    const observed = await verifyDocumentRead(client,{siteId});
    Object.assign(receipt,observed);
    if (observed.documents === "available") await page.getByRole("region",{name:"Depot flyer evidence",exact:true}).locator(".depot-doc-detail h4").first().waitFor();
    if (canReadPrivateSources) {
      // A release operator may pin a privately configured pilot without including its identity in CI receipts.
      const pilotSite = process.env.DEPOT_DOCUMENT_QA_SITE_ID;
      if (pilotSite) {
        requireResult(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(pilotSite));
        const pilotRead = await verifyDocumentRead(client,{siteId:pilotSite});
        requireResult(pilotRead.documents === "available" && pilotRead.matchedEvidence === true);
        await page.goto(origin+"/properties/"+pilotSite+"?section=evidence",{waitUntil:"domcontentloaded"});
        await page.getByRole("region",{name:"Depot flyer evidence",exact:true}).locator(".depot-doc-detail h4").first().waitFor();
        receipt.pilotDocuments = "matched-page-observations";
        receipt.pilotPreview = pilotRead.preview;
      }
      const links = await client.get("/api/acquisition/property-link?"+new URLSearchParams({siteId:pilotSite || siteId}),{maxRedirects:0});
      requireResult(links.ok());
      const sharedId = (await links.json()).linked?.siteId;
      receipt.sharedDocuments = sharedId
        ? (await verifyDocumentRead(client,{distributedSiteId:sharedId})).documents : "no-confirmed-link";
    } else {
      receipt.sharedDocuments = (await verifyDocumentRead(client,{distributedSiteId:"PIPE-PHX-9997"},true)).documents;
    }
  } else {
    const siteId = new URL(await referral.getAttribute("href"), origin).searchParams.get("site");
    requireResult(/^[0-9a-f-]{36}$/i.test(siteId || ""));
    await referral.click();
    await page.getByRole("heading", {name:"Source summary", exact:true}).waitFor();
    requireResult(await page.getByRole("button",{name:"Property evidence",exact:true}).count() === 0);
    receipt.dossier = "summary";
    receipt.location = "restricted";
    stage = "property-research";
    const restricted = await client.get("/api/acquisition/property-research?" + new URLSearchParams({siteId}), {maxRedirects:0});
    requireResult(restricted.status() === 403);
    requireResult(await page.getByRole("region",{name:"Shared property research",exact:true}).count() === 0);
    receipt.propertyResearch = "restricted";
    stage = "depot-documents";
    Object.assign(receipt,await verifyDocumentRead(client,{siteId},true));
    receipt.sharedDocuments = (await verifyDocumentRead(client,{distributedSiteId:"PIPE-PHX-9997"},true)).documents;
  }

  if (process.env.REQUIRE_DOCUMENT_SCHEMA === "1") requireResult(receipt.documents !== "migration-pending");
  stage = "property-map";
  await page.getByRole("navigation",{name:"Acquisition workspace"}).getByRole("link",{name:"Depot candidates",exact:true}).click();
  const views = page.getByRole("group",{name:"Map or list"});
  await views.getByRole("button",{name:"List",exact:true}).click();
  await page.getByRole("heading",{name:"Candidate list",exact:true}).waitFor();
  await views.getByRole("button",{name:"Map",exact:true}).click();
  const map = page.getByRole("region",{name:"Property map",exact:true});
  await map.getByRole("heading",{name:"Depot candidates",exact:true}).waitFor();
  await map.locator(".acq-map-sites li").first().waitFor();
  receipt.propertyMap = true;
  stage = "complete";
} catch {
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await client?.dispose().catch(() => {});
  console.log(JSON.stringify({stage, ...receipt}));
}
