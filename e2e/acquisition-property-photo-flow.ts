import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import sharp from "sharp";

test("a reviewer uploads a dated property photo and the signed-out image remains private",async({page,playwright})=>{
  const title="Private photo fixture "+randomUUID().slice(0,8);
  const signIn=await page.request.post("/api/login",{data:{username:"acqreviewer",password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
  expect(signIn.ok()).toBeTruthy();
  await page.goto("/acquisition?view=new");
  await page.getByLabel("Site name or identifying address").fill(title);
  await page.getByLabel("Market",{exact:true}).fill("Example");
  await page.getByRole("button",{name:"Save referral"}).click();
  await expect(page.getByRole("heading",{name:title,exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Property evidence",exact:true}).click();
  await page.getByRole("group",{name:"Physical evidence"}).getByRole("button",{name:"Imagery",exact:true}).click();
  const photos=page.getByRole("region",{name:"Property photos"});
  await photos.getByRole("button",{name:"Add photo"}).click();
  const buffer=await sharp({create:{width:16,height:24,channels:3,background:"#18496c"}}).png().toBuffer();
  await photos.locator('input[type="file"]').setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer});
  await photos.getByLabel("What it shows").fill("Synthetic visit entrance");
  await photos.getByLabel("Photographer or evidence source").fill("Synthetic site visit");
  await photos.getByLabel("Date photographed, if known").fill("2026-01-17");
  await photos.getByRole("button",{name:"Save photo"}).click();
  const image=photos.getByRole("img",{name:"Synthetic visit entrance"});
  await expect(image).toBeVisible();
  const href=new URL((await image.getAttribute("src"))!,page.url()).toString();
  const verified=await page.request.get(href);
  expect(verified.status()).toBe(200);
  expect(verified.headers()["content-type"]).toBe("image/jpeg");
  const anonymous=await playwright.request.newContext();
  try {expect((await anonymous.get(href)).status()).toBe(401);} finally {await anonymous.dispose();}
});
