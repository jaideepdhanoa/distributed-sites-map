import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";
import { publishSnapshot, selectLive } from "../lib/snapshot/store";
import { snapshotFiles } from "../tests/fixtures/site-fixture.mjs";

const database = "postgres://postgres:postgres@127.0.0.1:" + Number(process.env.E2E_DATABASE_PORT || 55433) + "/postgres";

async function login(request: APIRequestContext, username: string) {
  const res = await request.post("/api/login",{data:{username,password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
  expect(res.ok()).toBeTruthy();
}

test("a shared reviewer confirms property evidence, opens the same location and removes the link", async ({page,playwright,browser,baseURL,request}) => {
  test.slow();
  const key = randomUUID();
  const name = "Example first-review referral " + key.slice(0,8);
  const fixture = snapshotFiles() as unknown as Record<string,{features:{properties:Record<string,unknown>}[]}>;
  const deals = fixture["generated/deals.geojson"];
  const deal = deals.features.find(f=>f.properties.deal_id === "PIPE-PHX-0009")!.properties;
  Object.assign(deal,{cap_c_amps:800,cap_c_volts:480,cap_c_phase:"3-phase",cap_c_confidence:"Verified",
    cap_c_source:"Synthetic utility letter",cap_c_as_of:"2030-01-11"});
  const {id,previous} = await withConnectionString(database,async sql=>{
    const previous = await selectLive(sql);
    const snap = await publishSnapshot(sql,{sourceRunId:key,gitSha:"test",workbookModifiedAt:null,files:[
      {name:"deals.geojson",body:JSON.stringify(deals)},
      {name:"sites.geojson",body:JSON.stringify(fixture["generated/sites.geojson"])},
    ]});
    return {id:snap.id,previous:previous?.id};
  });
  async function refreshSnapshot() {
    // The cache worker uses its own credentials while browser sessions change roles.
    return request.post("/api/data/revalidate",{headers:{Authorization:"Bearer e2e-snapshot-secret-not-for-production"}});
  }
  try {
    expect((await refreshSnapshot()).status(),"Activate synthetic property evidence").toBe(200);
    await login(page.request,"sharedreviewer");
    const taskKey=String(Date.now());
    const record={sourceSystem:"asana",sourceKey:taskKey,revision:key,recordKind:"lead",visibility:"workspace",
      sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+taskKey,observedAt:"2030-01-12T12:00:00Z",
      market:"Phoenix",address:deal.address,siteName:name,uses:["Service center"],facts:{}};
    const seed=await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":key},data:{records:[record]}});
    expect(seed.status()).toBe(200);
    const [siteId]= (await seed.json()).sites as string[];
    const evidencePath = "/api/acquisition/property-evidence?siteId="+siteId;
    const lookup = "/api/acquisition/property-link?siteId="+siteId;
    const reverse = "/api/acquisition/property-link?distributedSiteId="+deal.deal_id;
    expect((await page.request.get(evidencePath)).status()).toBe(404);
    await page.goto("/acquisition?site="+siteId);
    await page.getByRole("button",{name:"Property evidence",exact:true}).click();
    const panel = page.getByRole("region",{name:"Distributed Sites research"});
    await panel.getByText("Match a Distributed Sites property",{exact:true}).click();
    await panel.getByLabel("Compare with").selectOption(String(deal.deal_id));
    await panel.getByLabel("What identifies this as the same property?").fill("The fixture survey confirms the same site and offered footprint.");
    await panel.getByRole("button",{name:"Confirm same property"}).click();
    await expect(panel).toContainText("800 A");
    await expect(panel).toContainText("Synthetic utility letter");
    await expect(panel).toContainText("2030-01-11");
    const share=page.getByRole("region",{name:"Shared project readings"});
    await share.getByRole("button",{name:"Share readings with project reviewers"}).click();
    await share.getByRole("checkbox",{name:/Electrical service/}).check();
    await share.getByRole("button",{name:"Share selected readings"}).click();
    await expect(share.getByRole("status")).toContainText("Readings shared");
    const {placeId}=await (await page.request.get(lookup)).json();
    const phone=await browser.newContext({baseURL,viewport:{width:390,height:850}});
    try {
      await login(phone.request,"projectreviewer");
      const reader=await phone.newPage();
      await reader.goto("/properties/"+siteId);
      await expect(reader).toHaveURL(url=>url.pathname==="/properties/"+placeId);
      await reader.goto("/properties/"+placeId);
      await expect(reader.getByRole("heading",{name,exact:true})).toBeVisible();
      const published=reader.getByRole("region",{name:"Shared project readings"});
      await expect(published).toContainText("800 A");
      await expect(published).toContainText("2030-01-11");
      await expect(published).not.toContainText("Synthetic utility letter");
      await expect(published.getByRole("button")).toHaveCount(0);
      expect((await phone.request.get(evidencePath)).status()).toBe(403);
      await share.getByRole("button",{name:"Manage shared readings"}).click();
      await share.getByRole("checkbox",{name:/Electrical service/}).uncheck();
      await share.getByRole("button",{name:"Remove shared readings"}).click();
      await expect(share.getByRole("status")).toContainText("Shared readings removed");
      await reader.goto("/properties/"+placeId);
      await expect(reader.getByText(/could not be found|not found/i).first()).toBeVisible();
      await reader.goto("/properties/"+siteId);
      await expect(reader.getByRole("heading",{name,exact:true})).toBeVisible();
      await expect(reader).toHaveURL(url=>url.pathname==="/properties/"+siteId);
      await expect(published).toHaveCount(0);
      await share.getByRole("button",{name:"Share readings with project reviewers"}).click();
      await share.getByRole("checkbox",{name:/Electrical service/}).check();
      await share.getByRole("button",{name:"Share selected readings"}).click();
      await expect(share.getByRole("status")).toContainText("Readings shared");
    } finally {await phone.close();}
    const restricted = await playwright.request.newContext({baseURL});
    try {
      await login(restricted,"acqreviewer");
      for (const path of [lookup,reverse,evidencePath]) expect((await restricted.get(path)).status()).toBe(403);
    } finally { await restricted.dispose(); }
    await panel.getByRole("link",{name:"Open map and dossier"}).click();
    const drawer = page.locator("aside.drawer");
    await expect(drawer).toHaveAttribute("data-record",String(deal.deal_id));
    await drawer.getByText("Property, contacts and sources",{exact:true}).click();
    await drawer.getByRole("region",{name:"Acquisition at this property"}).getByRole("link",{name,exact:true}).click();
    await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
    await expect(page).toHaveURL(url=>url.pathname==="/properties/"+placeId);
    await page.getByRole("button",{name:"Property evidence",exact:true}).click();
    await panel.getByText("Review property link",{exact:true}).click();
    await panel.getByLabel("Why should this link be removed?").fill("The replacement offer is for a different suite.");
    await panel.getByRole("button",{name:"Remove link"}).click();
    await expect(page).toHaveURL(url=>url.pathname==="/properties/"+siteId);
    await expect(panel.getByRole("link",{name:"Open map and dossier"})).toHaveCount(0);
    await expect(panel).not.toContainText("800 A");
    expect((await page.request.get(evidencePath)).status()).toBe(404);
    expect((await (await page.request.get(reverse)).json()).acquisitions).toEqual([]);
    await login(page.request,"projectreviewer");
    expect((await (await page.request.get("/api/acquisition/project-readings?siteId="+siteId)).json()).published).toEqual([]);
    await page.goto("/properties/"+placeId);
    await expect(page.getByRole("heading",{name,exact:true})).toHaveCount(0);
    await expect(page.getByText(/could not be found|not found/i).first()).toBeVisible();
    await page.goto("/properties/"+siteId);
    await expect(page.getByRole("heading",{name,exact:true})).toBeVisible();
    await expect(page).toHaveURL(url=>url.pathname==="/properties/"+siteId);
    await expect(page.getByRole("region",{name:"Shared project readings"})).toHaveCount(0);
  } finally {
    await withConnectionString(database,async sql=>{
      await sql.query("DELETE FROM snapshots WHERE id=$1",[id]);
      if (previous) await sql.query("UPDATE snapshots SET status='live' WHERE id=$1",[previous]);
    });
    expect.soft((await refreshSnapshot()).status(),"Restore the earlier snapshot").toBe(200);
  }
});
