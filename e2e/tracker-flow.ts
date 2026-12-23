import { randomUUID } from "node:crypto";
import { siteFields } from "../lib/tracker/model";
import { expect,test } from "@playwright/test";

test("shared tracker preserves independent edits and asks about concurrent changes",async({page,browser,baseURL})=>{
  test.setTimeout(150000);
  const phone=await browser.newPage({baseURL,viewport:{width:390,height:844}});
  const label="Trial "+randomUUID().slice(0,8);
  try{
    await page.goto("/tracker");
    await expect(page).toHaveURL(/login\?return=tracker/);
    await page.locator('[name="username"]').fill("reviewer");
    await page.locator('[name="password"]').fill(process.env.E2E_PASSWORD||"e2e-pass-actions");
    await page.getByRole("button",{name:"Sign in"}).click();
    await expect(page).toHaveURL(/\/tracker$/);
    const signIn=await phone.request.post("/api/login",{data:{username:"contributor",password:process.env.E2E_PASSWORD||"e2e-pass-actions"}});
    expect(signIn.ok()).toBeTruthy();
    await phone.goto("/tracker");
    for(const p of [phone,page])await expect(p.getByRole("heading",{name:"Capacity dashboard"})).toBeVisible();
    await page.getByRole("button",{name:"Add site",exact:true}).click();
    await page.getByLabel("Address or site name").fill(label);
    await page.getByRole("button",{name:"Save site",exact:true}).click();
    await expect(page.getByRole("button",{name:label,exact:true})).toBeVisible();
    await phone.getByRole("button",{name:"Sites",exact:true}).click();
    await expect(phone.getByRole("button",{name:label,exact:true})).toBeVisible({timeout:8000});
    for(const screen of [phone,page]){
      const table=screen.getByRole("table",{name:"Sites",exact:true});
      await expect(table.getByRole("columnheader")).toHaveCount(siteFields.length+1);
      const keys=await table.locator("thead [data-field]").evaluateAll(cells=>cells.map(cell=>cell.getAttribute("data-field")));
      expect(["address",...keys].sort()).toEqual([...siteFields].sort());
      await screen.getByRole("button",{name:"Notes",exact:true}).click();
      await expect(table.locator("thead [data-field=notes]")).toBeInViewport();
      await expect(table.locator("thead .tv-first")).toBeInViewport();
    }
    await page.getByRole("button",{name:"Edit row for "+label,exact:true}).click();
    const detail="Example note "+randomUUID().slice(0,8);
    await page.getByLabel("Notes",{exact:true}).fill(detail);
    await page.getByLabel("Charging",{exact:true}).fill("12");
    await page.getByRole("button",{name:"Save row",exact:true}).click();
    await expect(phone.getByText(detail,{exact:true})).toBeVisible({timeout:10000});
    await expect(phone.getByRole("row").filter({hasText:label}).locator("td[data-field=chargingQty]")).toHaveText("12");
    expect(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    for(const p of [phone,page])await p.getByRole("button",{name:"Dashboard",exact:true}).click();
    const a=page.getByLabel("Charging · 2026-12"),b=phone.getByLabel("Charging · 2026-12");
    const qty=String(100+Math.floor(Math.random()*10000));
    const competing=String(Number(qty)+1);
    await a.fill(qty);await b.fill(competing);
    await page.getByRole("button",{name:"Save changes"}).click();
    await expect(page.getByRole("status")).toContainText("Saved");
    await phone.getByRole("button",{name:"Save changes"}).click();
    await expect(phone.getByRole("dialog")).toContainText(qty);
    await phone.getByRole("button",{name:"Save my values"}).click();
    await expect(a).toHaveValue(competing,{timeout:8000});
    await page.getByRole("button",{name:"Outlook",exact:true}).click();
    await page.getByRole("button",{name:"Add group"}).click();
    await page.getByLabel("Group name").fill(label);
    await page.getByRole("button",{name:"Save group"}).click();
    await page.getByLabel(label+" · 2026-12").fill("18");
    await page.getByRole("button",{name:"Save changes"}).click();
    await phone.getByRole("button",{name:"Outlook",exact:true}).click();
    await expect(phone.getByLabel(label+" · 2026-12")).toHaveValue("18",{timeout:8000});
    expect(await phone.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await phone.reload();
    await expect(b).toHaveValue(competing);
    for(const title of ["Reports","Performance"]){
      await phone.getByRole("button",{name:title,exact:true}).click();
      await expect(phone.locator(".tv h2").first()).toBeVisible();
    }
  }finally{await phone.close()}
});

test("tracker comparison is private, advisory and refreshes independent of the plan",async({page})=>{
  const {withConnectionString}=await import("../lib/actions/db");
  const database="postgres://postgres:postgres@127.0.0.1:"+Number(process.env.E2E_DATABASE_PORT||55433)+"/postgres";
  const address="735 Example "+randomUUID().slice(0,8)+" Avenue";
  const key=randomUUID();
  const source={sourceSystem:"sheets",sourceKey:"comparison:"+key,sourceUrl:"https://example.test/source",
    market:"Phoenix",recordKind:"lead",address,siteName:"Synthetic property",sourceText:"Withhold private source contents",visibility:"workspace"};
  async function observe(status:string,day:string){
    const at="2026-01-"+day+"T12:00:00Z";
    const result=await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},
      data:{records:[{...source,facts:{Status:status},revision:day,observedAt:at,sourceUpdatedAt:at}]}});
    expect(result.status()).toBe(200);
    return (await result.json()).sites[0];
  }
  const id=await observe("Sourced","10");
  const login=await page.request.post("/api/login",{data:{username:"sharedreviewer",password:process.env.E2E_PASSWORD||"e2e-pass-actions"}});
  expect(login.ok()).toBeTruthy();
  const endpoint="/api/acquisition/tracker";
  const review=endpoint+"?connections=1";
  expect((await page.request.get(review)).status()).toBe(403);
  try{
    await withConnectionString(database,async sql=>{
      await sql.exec("INSERT INTO acq_tracker_grants(username,role) VALUES ('sharedreviewer','admin')");
    });
    await page.goto("/tracker");
    await page.getByRole("button",{name:"Add site",exact:true}).click();
    await page.getByLabel("Address or site name").fill(address);
    await page.getByRole("button",{name:"Save site",exact:true}).click();
    await expect(page.getByRole("button",{name:address,exact:true})).toBeVisible();
    const before=await (await page.request.get(endpoint)).json();
    await page.getByRole("button",{name:"Compare acquisitions"}).click();
    const record=page.getByRole("article",{name:address});
    await expect(record).toContainText("Sourced");
    await expect(record).toContainText("Suggestion");
    await expect(record.getByRole("link",{name:"Open referral"})).toHaveAttribute("href","/properties/"+id);
    expect(await (await page.request.get(review)).text()).not.toContain(source.sourceText);
    await page.setViewportSize({width:390,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await observe("Dropped","11");
    await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
    await expect(record).toContainText("Dropped");
    expect((await (await page.request.get(endpoint)).json()).revision).toBe(before.revision);
  }finally{
    await withConnectionString(database,async sql=>{
      await sql.exec("DELETE FROM acq_tracker_grants WHERE username='sharedreviewer'");
    });
  }
  expect((await page.request.get(review)).status()).toBe(403);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("button",{name:"Compare acquisitions"})).toHaveCount(0);
  await expect(page.getByText("Synthetic property",{exact:true})).toHaveCount(0);
});
