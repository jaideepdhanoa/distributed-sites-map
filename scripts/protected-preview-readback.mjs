// This program runs from main. Review a replacement pin on main before testing another deployment.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repository = "jaideepdhanoa/distributed-sites-map";
const projectId = "prj_EO8tpeZtslyXHrRLvq6IO8rai5bG";
const teamId = "team_y5zoRoQKTRtBgU8TapkYj9u1";
export const candidates = JSON.parse(readFileSync(new URL("../config/reviewed-preview.json",import.meta.url),"utf8"));

const candidate = candidates.find(pin => pin.sha === process.env.REVIEWED_SHA);

function requireThat(condition) {
  if (!condition) throw new Error("check failed");
}

export function vettedHead(pr, sha) {
  const candidate = candidates.find(pin => pin.sha === sha);
  return !!candidate && pr.number === candidate.pr && pr.state === "open" &&
    pr.base?.repo?.full_name === repository && pr.base.ref === "main" &&
    pr.head?.repo?.full_name === repository && pr.head.sha === candidate.sha &&
    pr.head.ref === candidate.ref;
}

const allowedPaths = new Set([
  "/", "/selection-review", "/maplibre-gl-worker.js", "/manifest.webmanifest", "/icon.svg", "/api/me", "/api/queue", "/api/list/layout",
  ...["deals","sites","areas","depots","funnel","parcels","grid","unscreened","timeline/summary","spaces","nda","selection-review"].map(name=>"/api/data/"+name),
]);

export function allowedRead(raw, method, pin = candidate) {
  const url = new URL(raw);
  return !!pin && ["GET","HEAD"].includes(method) && url.origin === pin.origin && !url.username && !url.password &&
    (allowedPaths.has(url.pathname) || (pin.checks === "nda" && url.pathname === "/api/actions/accounts") || url.pathname.startsWith("/_next/static/") || /^\/api\/data\/sites\/[A-Za-z0-9_-]+$/.test(url.pathname));
}

async function verify() {
  requireThat(candidate);
  const response = await fetch(`https://api.github.com/repos/${repository}/pulls/${candidate.pr}`, {
    headers:{Authorization:`Bearer ${process.env.GITHUB_TOKEN}`,Accept:"application/vnd.github+json"}, redirect:"error",
  });
  requireThat(response.ok && vettedHead(await response.json(), process.env.REVIEWED_SHA));
}

async function previewIdentity() {
  const host = new URL(candidate.origin);
  requireThat(host.protocol === "https:" && !host.port && !host.username && !host.password && host.origin === candidate.origin && /^distributed-sites-[a-z0-9]+-jaideepdhanoas-projects\.vercel\.app$/.test(host.hostname));
  requireThat(/^dpl_[a-zA-Z0-9]+$/.test(candidate.deployment));
  const controlHeaders = {Authorization:"Bearer "+process.env.VERCEL_TOKEN};
  const endpoint = "https://api.vercel.com";
  const info = await fetch(endpoint+"/v13/deployments/"+candidate.deployment+"?teamId="+teamId,{headers:controlHeaders,redirect:"error"});
  requireThat(info.ok);
  const deployment = await info.json();
  requireThat(deployment.id === candidate.deployment && deployment.url === host.hostname && (deployment.projectId ?? deployment.project?.id) === projectId &&
    deployment.readyState === "READY" && (deployment.target == null || deployment.target === "preview") &&
    (deployment.gitSource?.sha ?? deployment.meta?.githubCommitSha) === candidate.sha);
  // This is the development-token exchange used by @vercel/oidc. It creates no project protection exception.
  const exchange = await fetch(endpoint+"/v1/projects/"+projectId+"/token?source=vercel-oidc-refresh&teamId="+teamId,{
    method:"POST",headers:controlHeaders,redirect:"error",
  });
  requireThat(exchange.ok);
  const {token} = await exchange.json();
  requireThat(typeof token === "string" && token.length > 0);
  return {"x-vercel-trusted-oidc-idp-token":token};
}

async function jsonAt(client, path, headers) {
  requireThat(allowedRead(candidate.origin+path,"GET"));
  const response = await client.get(candidate.origin+path,{headers,maxRedirects:0});
  requireThat(response.ok());
  return response.json();
}

async function acquisitionRecords(client, headers) {
  const deals = (await jsonAt(client,"/api/data/deals",headers)).features.map(f=>f.properties);
  const site = deals.find(d=>d.pipelineTrack === "filed" && d.kind === "pipeline" && !d.universe_id && d.name)
    || deals.find(d=>d.kind === "pipeline" && d.name);
  requireThat(site?.deal_id);
  const linked = new Set(deals.map(d=>d.universe_id));
  const sites = (await jsonAt(client,"/api/data/sites",headers)).features.map(f=>f.properties)
    .filter(s=>s.origin === "universe" && s.counts_as_site && !s.duplicate_of && !s.linked_deal_id && !linked.has(s.site_id) && !s.land_only && (s.parcel_acres ?? s.lot_ac) > 0);
  const reference = sites.find(s=>["PHX","LAS","MIA"].includes(s.city) && sites.some(other=>other.city === s.city && other.site_id !== s.site_id && (other.parcel_acres ?? other.lot_ac) !== (s.parcel_acres ?? s.lot_ac)));
  requireThat(reference);
  const second = sites.find(s=>s.city === reference.city && s.site_id !== reference.site_id && (s.parcel_acres ?? s.lot_ac) !== (reference.parcel_acres ?? reference.lot_ac));
  return { site, reference, second };
}

async function ndaRecord(client, headers) {
  const data = await jsonAt(client, "/api/data/nda", headers);
  const rows = data.queue.filter(row => /^NDA-[0-9]+$/.test(row.nda_id));
  const row = rows.find(row => row.source_ref) ?? rows[0];
  requireThat(row);
  return row;
}

async function walkNda(page, row, actor) {
  await page.goto(candidate.origin+"/?nda="+encodeURIComponent(row.nda_id), {waitUntil:"domcontentloaded"});
  await page.getByTestId("nda-detail").waitFor();
  await page.getByTestId("nda-edit").click();
  const form = page.getByTestId("nda-edit-form");
  await form.getByRole("heading", {name:"Edit "+row.nda_id,exact:true}).waitFor();
  await form.getByText("Saving as "+actor, {exact:true}).waitFor();
  const source = form.getByLabel("Source reference", {exact:true});
  await source.scrollIntoViewIfNeeded();
  requireThat(await source.inputValue() === "" && await source.getAttribute("placeholder") === (row.source_ref || "Document or message reference"));
  for (const label of ["Stage","Court","NDA owner","Next step","Next step due","Status note"]) {
    requireThat(await form.getByLabel(label, {exact:true}).isVisible());
  }
  requireThat(await form.getByTestId("nda-save").isDisabled());
  await form.getByRole("button", {name:"Cancel",exact:true}).click();
  requireThat(!await form.isVisible());
}

let stage = "trusted revision";
async function walk() {
  requireThat(candidate && ["acquisition","nda"].includes(candidate.checks));
  const username = process.env.QA_USERNAME;
  const password = process.env.QA_PASSWORD;
  stage = "QA credentials and preview access";
  requireThat(username && password && process.env.VERCEL_TOKEN);
  const {chromium,request} = await import("@playwright/test");
  const client = await request.newContext();
  let browser;
  try {
    stage = "Vercel project and short-lived identity";
    const headers = await previewIdentity();
    stage = "preview build identity";
    const login = await client.get(candidate.origin+"/login",{headers,maxRedirects:0});
    requireThat(login.ok());
    const meta = /<meta\b[^>]*name="build-sha"[^>]*content="([a-f0-9]{40})"/i.exec(await login.text());
    requireThat(meta?.[1] === candidate.sha);
    stage = "QA sign-in";
    // Send the password to the verified app endpoint only. Preview JavaScript never receives it.
    const response = await client.post(candidate.origin+"/api/login",{headers,data:{username,password},maxRedirects:0});
    requireThat(response.ok());
    const me = await jsonAt(client,"/api/me",headers);
    requireThat(me.u === username.trim().toLowerCase() && me.actionsEnabled);
    stage = "authorized review records";
    const nda = candidate.checks === "nda";
    const records = nda ? await ndaRecord(client, headers) : await acquisitionRecords(client, headers);
    const storageState = await client.storageState();
    const browserEnv = Object.fromEntries(["HOME","PATH","TMPDIR","LANG","LD_LIBRARY_PATH"].filter(name=>process.env[name]).map(name=>[name,process.env[name]]));
    browser = await chromium.launch({env:browserEnv});
    for (const [label,width,height] of [["desktop",1440,900],["phone",390,844]]) {
      const context = await browser.newContext({storageState,viewport:{width,height},isMobile:label === "phone",hasTouch:label === "phone",serviceWorkers:"block",acceptDownloads:false});
      try {
        await context.routeWebSocket("**/*", socket=>socket.close());
        // Recheck every redirect and subresource. Allow only this preview’s read surfaces.
        await context.route("**/*", async route=>{
          const req = route.request();
          if (!allowedRead(req.url(),req.method())) return route.abort();
          try {
            const res = await route.fetch({headers:{...await req.allHeaders(),...headers,"accept-encoding":"identity"},maxRedirects:0,timeout:20000});
            try {
              // The API client returns a decoded body. Preserve the original MIME and cache headers.
              const normalized = {...res.headers()};
              delete normalized["content-encoding"];
              delete normalized["content-length"];
              delete normalized["transfer-encoding"];
              await route.fulfill({status:res.status(),headers:normalized,body:await res.body()});
            } finally { await res.dispose(); }
          } catch { await route.abort().catch(()=>{}); }
        });
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        if (nda) {
          stage = label+" NDA edit form";
          await walkNda(page, records, me.u);
          console.log(label+" passed the signed-in read-only NDA edit-form check");
          continue;
        }
        const { site, reference, second } = records;
        const go = path=>page.goto(candidate.origin+path,{waitUntil:"domcontentloaded"});
        stage = label+" pipeline and queue";
        const queue = page.waitForResponse(r=>new URL(r.url()).pathname === "/api/queue" && r.ok()).then(()=>true,()=>false);
        await go("/?funnel=pipeline&city=all&view=list");
        const compare = page.getByRole("button",{name:"Compare sites",exact:true});
        await compare.waitFor();
        requireThat(await queue);
        // Wait for the data to appear in the component. This also verifies the signed-in list.
        await page.locator("[data-site-row]").first().waitFor();
        const badge = page.getByTestId("queue-count");
        const open = await badge.count() ? Number((await badge.innerText()).replaceAll(",","")) : 0;
        await page.locator(".workspace-jobs .review-launch").click();
        const position = await page.getByTestId("review-position").innerText();
        if (open) requireThat(Number(/of\s+([\d,]+)/.exec(position)?.[1]?.replaceAll(",","")) === open);
        else requireThat(/\b0\b/.test(position));
        stage = label+" deep-linked record";
        await go("/?funnel=pipeline&view=list&site="+encodeURIComponent(site.deal_id));
        await page.getByRole("heading",{name:site.name,exact:true}).first().waitFor();
        requireThat(!await page.getByTestId("site-missing").isVisible());
        stage = label+" compare entry";
        await compare.click();
        await page.getByText(/Select two to four sites in the list/).waitFor();
        stage = label+" parcel acreage";
        const query = new URLSearchParams({funnel:"universe",stage:"universe",view:"list",city:reference.city,compare:[reference.site_id,second.site_id].join("|")});
        await go("/?"+query);
        const area = page.locator("#comparison-facts tr").filter({has:page.getByRole("rowheader",{name:"Parcel area"})});
        await area.waitFor();
        const values = await area.locator("td").allTextContents();
        for (const record of [reference,second]) requireThat(values.some(value=>value.includes((record.parcel_acres ?? record.lot_ac)+" ac")));
        stage = label+" acquisition shortlist";
        await go("/?funnel=pipeline&view=list");
        await page.getByRole("link",{name:"Acquisition shortlist"}).click();
        await page.getByRole("heading",{name:"Acquisition shortlist"}).waitFor();
        await page.getByText(/shortlisted.*active pipeline sites/i).waitFor();
        console.log(label+" passed five signed-in read-only checks");
      } finally { await context.close(); }
    }
  } finally {
    await browser?.close();
    await client.dispose();
  }
}

async function main() {
  try {
    if (process.argv[2] === "verify") await verify();
    else if (process.argv[2] === "walk") await walk();
    else throw new Error("unknown mode");
  } catch {
    // Playwright errors, network responses and assertion values can contain private records.
    console.error("Preview readback could not complete · "+stage);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
