import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";

const origin = "http://127.0.0.1:" + Number(process.env.E2E_SERVER_PORT || 3456);
const database = "postgres://postgres:postgres@127.0.0.1:" + Number(process.env.E2E_DATABASE_PORT || 55433) + "/postgres";

function referral(sourceKey: string, siteName: string, uses: string[], facts: Record<string,string>) {
  return {
    sourceSystem: "asana", sourceKey, revision: "v1", recordKind: "lead", visibility: "workspace",
    sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
    address: "12 Example Workshop Road", market: "Example market", siteName, uses, facts,
    observedAt: "2030-06-03T10:00:00Z",
  };
}

async function importReferrals(request: APIRequestContext, ...records: ReturnType<typeof referral>[]) {
  const res = await request.post("/api/acquisition/import", {
    headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": randomUUID() },
    data: { records },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).sites as string[];
}

async function signIn(request: APIRequestContext, username: string) {
  const res = await request.post("/api/login", {
    data: { username, password: process.env.E2E_PASSWORD || "e2e-pass-actions" },
  });
  expect(res.status()).toBe(200);
}

async function runWorker(request: APIRequestContext) {
  const res = await request.get("/api/cron/property-research", {
    headers: { Authorization: "Bearer e2e-snapshot-secret-not-for-production" },
  });
  expect(res.status()).toBe(200);
}

async function queueFor(ids: string[]) {
  return withConnectionString(database, async sql => (await sql.query<{
    site_id: string; version: string | number; processed_version: string | number; run_id: string | null;
  }>("SELECT site_id, version, processed_version, run_id FROM acq_property_research_inputs WHERE site_id=ANY($1::uuid[]) ORDER BY site_id", [ids])).rows);
}

async function complete(request: APIRequestContext, ids: string[]) {
  await expect.poll(async () => {
    await runWorker(request);
    const inputs = await queueFor(ids);
    return inputs.length === ids.length && inputs.every(row => row.run_id && row.version === row.processed_version);
  }, {timeout:30_000}).toBe(true);
  return queueFor(ids);
}

async function sharedRunCount(a: string, b: string) {
  return withConnectionString(database,async sql=>(await sql.query<{count:number}>(
    "SELECT count(*)::int AS count FROM acq_property_research_runs WHERE member_ids @> $1::uuid[]",[[a,b]])).rows[0].count);
}

const researchUrl = (siteId: string) => "/api/acquisition/property-research?" + new URLSearchParams({siteId});

test("a reviewed property shares one research run and refreshes it after a source correction", async ({request, baseURL}) => {
  expect(baseURL).toBe(origin);
  const batch = String(Date.now());
  const first = referral(batch+"1","Example charging workshop",["Pit stop"],{"Parcel ID":"EXAMPLE-300"});
  const power = "300 A at the workshop panel";
  const second = {
    ...referral(batch+"2","Example maintenance offer",["Service center"],{"Power availability":power}),
    sourceSystem:"gmail",visibility:"restricted",sourceUrl:"https://mail.google.com/mail/u/0/#all/"+batch+"2",
  };
  const [a,b] = await importReferrals(request, first, second);
  expect(new Set([a,b]).size).toBe(2);
  await signIn(request,"acqreviewer");
  const bySite = async (id: string) => {
    const res = await request.get(researchUrl(id));
    expect(res.status()).toBe(200);
    return await res.json();
  };
  const initial = await complete(request,[a,b]);
  expect(initial[0].run_id).not.toBe(initial[1].run_id);
  expect(JSON.stringify(await bySite(a))).not.toContain(power);

  async function review(action: "set" | "reverse", expectedRevision: number) {
    const version = async (id: string) => {
      const detail = await request.get("/api/acquisition/detail?siteId="+id);
      expect(detail.ok()).toBeTruthy();
      return (await detail.json()).version;
    };
    const res = await request.post("/api/acquisition/identity",{
      headers: { Origin: origin, "Sec-Fetch-Site":"same-origin", "Idempotency-Key": randomUUID() },
      data: {
        action, siteId:a, otherId:b, siteVersion:await version(a), otherVersion:await version(b),
        expectedRevision, reason:"Fixture reviewer compared both offered footprints.",
        ...(action === "set" ? {relation:"same_place"} : {}),
      },
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).revision).toBe(expectedRevision+1);
  }
  await review("set",0);
  const shared = await complete(request,[a,b]);
  expect(shared[0].run_id).toBe(shared[1].run_id);
  expect(JSON.stringify(await bySite(a))).toContain(power);
  await signIn(request,"projectreviewer");
  expect(JSON.stringify(await bySite(a))).not.toContain(power);
  expect((await request.get(researchUrl(b))).status()).toBe(404);
  await signIn(request,"acqreviewer");
  await importReferrals(request,first,second);
  expect(await complete(request,[a,b])).toEqual(shared);

  const newPower = "225 A at the workshop panel";
  const correction = {...second, revision:"v2",observedAt:"2030-06-04T10:00:00Z",facts:{"Power availability":newPower}};
  const runCount = await sharedRunCount(a,b);
  // The Actions PostgreSQL service gives each simultaneous request a separate connection.
  if (process.env.E2E_POSTGRES_SERVICE === "1") {
    await Promise.all([importReferrals(request,correction),importReferrals(request,correction)]);
  } else await importReferrals(request,correction);
  expect(JSON.stringify(await bySite(a))).not.toContain(power);
  if (process.env.E2E_POSTGRES_SERVICE === "1") await Promise.all([runWorker(request),runWorker(request)]);
  const refreshed = await complete(request,[a,b]);
  expect(refreshed[0].run_id).toBe(refreshed[1].run_id);
  expect(refreshed[0].run_id).not.toBe(shared[0].run_id);
  expect(await sharedRunCount(a,b)).toBe(runCount+1);
  expect(JSON.stringify(await bySite(a))).toContain(newPower);

  await review("reverse",1);
  expect(JSON.stringify(await bySite(a))).not.toContain(newPower);
  const separate = await complete(request,[a,b]);
  expect(separate[0].run_id).not.toBe(separate[1].run_id);
  expect(JSON.stringify(await bySite(a))).not.toContain(newPower);
  expect(JSON.stringify(await bySite(b))).toContain(newPower);
});

for (const width of [1360,390]) {
  test("a reviewer compares three uses of the same property at "+width+"px", async ({page,baseURL}) => {
    expect(baseURL).toBe(origin);
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({width,height:width===390?844:900});
    const key = String(Date.now())+width;
    const flyerUrl="https://example.org/test-workshop-floor-plan.pdf";
    const flyer=width===390 ? "Workshop floor plan.pdf" : flyerUrl;
    const documentRequests:string[]=[];
    page.on("request",req=>{if(req.url()===flyerUrl) documentRequests.push(req.url());});
    const property = referral(key,"Example Fleet Workshop",["Pit stop","Service center","Employee parking"],{
      "Parcel ID":"EXAMPLE-700", "Power availability":"Panel report lists 480 V; capacity study pending",
      "Service bays":"Four covered service bays", "Parking spaces":"16 spaces proposed", "Hours of access":"Weekdays","Flyer / Links":flyer,
    });
    const [siteId] = await importReferrals(page.request,property);
    await complete(page.request,[siteId]);
    await signIn(page.request,"acqreviewer");
    await page.goto("/acquisition?site="+siteId);
    await page.getByRole("link",{name:"Open property workspace"}).click();
    await expect(page).toHaveURL(url=>url.pathname==="/properties/"+siteId);
    const shared = page.getByRole("region",{name:"Shared property research",exact:true});
    const assessments = page.getByRole("region",{name:"Use assessments",exact:true});
    const physical = shared.getByRole("group",{name:"Physical evidence",exact:true});
    const uses = assessments.getByRole("group",{name:"Assessment use",exact:true});
    await expect(shared.getByRole("heading",{name:"Physical property",exact:true})).toBeVisible();
    const imagery=physical.getByRole("button",{name:"Imagery",exact:true});
    await imagery.click();
    const documents=shared.getByRole("region",{name:"Flyers and source documents",exact:true});
    await expect(documents).toContainText(flyer);
    await expect(documents.getByRole("link",{name:/Open original referral/})).toHaveAttribute("href",property.sourceUrl);
    await expect(documents.locator("img,iframe,object")).toHaveCount(0);
    await expect(documents.locator('a[href="'+flyerUrl+'"]')).toHaveCount(width===390 ? 0 : 1);
    await expect(imagery).toContainText("Open");
    expect(documentRequests).toEqual([]);
    await physical.getByRole("button",{name:"Parcel",exact:true}).click();
    await expect(shared).toContainText("EXAMPLE-700");
    const reported:Record<string,string>={Charging:"Pit stop","Service depot":"Service center",Parking:"Employee parking"};
    expect(await uses.evaluate(group=>{
      const bounds=group.getBoundingClientRect();
      return Array.from(group.querySelectorAll("button")).every(button=>{
        const child=button.getBoundingClientRect();
        return child.left>=bounds.left && child.right<=bounds.right;
      });
    })).toBe(true);
    for (const use of ["Charging","Service depot","Parking"]) {
      const choice = uses.getByRole("button",{name:use,exact:true});
      await choice.click();
      await expect(choice).toHaveAttribute("aria-pressed","true");
      await expect(assessments).toContainText("Reported use on this referral · "+reported[use]);
      await expect(assessments).toContainText(use === "Charging" ? /stall|layout/i : use === "Service depot" ? /bays|lifts/i : /spaces|hours/i);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS === "1") {
      const directory = "review-shots/property-research";
      await mkdir(directory,{recursive:true});
      await shared.screenshot({path:join(directory,"evidence-"+width+".png"),animations:"disabled"});
      await assessments.screenshot({path:join(directory,"uses-"+width+".png"),animations:"disabled"});
    }
    await signIn(page.request,"projectreviewer");
    await page.reload();
    await expect(shared).toBeVisible();
    await expect(uses.getByRole("button",{name:"Service depot",exact:true})).toBeVisible();
    await signIn(page.request,"acqreader");
    const restrictedReads: string[] = [];
    page.on("request",req=>{if (new URL(req.url()).pathname==="/api/acquisition/property-research") restrictedReads.push(req.url());});
    await page.goto("/acquisition?site="+siteId);
    await expect(page.getByRole("heading",{name:"Source summary",exact:true})).toBeVisible();
    await expect(shared).toHaveCount(0);
    expect(restrictedReads).toEqual([]);
    expect((await page.request.get(researchUrl(siteId))).status()).toBe(403);
  });
}
