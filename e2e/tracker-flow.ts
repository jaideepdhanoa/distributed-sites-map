import { randomUUID } from "node:crypto";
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
