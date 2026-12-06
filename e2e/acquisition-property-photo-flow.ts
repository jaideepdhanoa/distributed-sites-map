import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import sharp from "sharp";

test("a dated property photo follows the current premises and stays in source history after a correction",async({page,playwright,baseURL})=>{
  const origin="http://127.0.0.1:"+Number(process.env.E2E_SERVER_PORT || 3456);
  expect(baseURL).toBe(origin);
  const key=String(Date.now());
  async function refer(revision:number,unit:string) {
    const res=await page.request.post("/api/acquisition/import",{
      headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},
      data:{records:[{sourceSystem:"asana",sourceKey:key,recordKind:"lead",visibility:"workspace",revision:String(revision),
        sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+key,
        siteName:"Example fleet building",address:"16 Example Road, Unit "+unit,market:"Example",uses:["Service center"],
        facts:{},observedAt:"2030-05-0"+revision+"T12:00:00Z"}]},
    });
    expect(res.status()).toBe(200);
    return (await res.json()).sites[0] as string;
  }
  const siteId=await refer(1,"A");
  const signIn=await page.request.post("/api/login",{data:{username:"acqreviewer",password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
  expect(signIn.ok()).toBeTruthy();
  async function report(request:APIRequestContext) {
    const res=await request.get("/api/acquisition/property-research?siteId="+siteId);
    expect(res.status()).toBe(200);
    return res.json();
  }
  async function finishResearch() {
    await expect.poll(async()=>{
      const worker=await page.request.get("/api/cron/property-research",{headers:{Authorization:"Bearer e2e-snapshot-secret-not-for-production"}});
      expect(worker.status()).toBe(200);
      return (await report(page.request)).status;
    },{timeout:30000}).toBe("ready");
  }
  const photos=page.getByRole("region",{name:"Property photos",exact:true});
  const caption="Synthetic Unit A entrance";
  const image=photos.getByRole("img",{name:caption,exact:true});
  async function openImagery() {
    await page.goto("/properties/"+siteId+"?section=evidence");
    await page.getByRole("group",{name:"Physical evidence"}).getByRole("button",{name:"Imagery",exact:true}).click();
    await expect(photos.getByRole("button",{name:"Add photo"})).toBeVisible();
  }
  await finishResearch();
  await openImagery();
  const uses=page.getByRole("region",{name:"Use assessments",exact:true});
  const choice=uses.getByRole("group",{name:"Assessment use",exact:true});
  await choice.getByRole("button",{name:"Parking",exact:true}).click();
  await expect(uses).toContainText("Exploring an additional use · Parking");
  await choice.getByRole("button",{name:"Service depot",exact:true}).click();
  await expect(uses).toContainText("Reported use on this referral · Service center");
  await photos.getByRole("button",{name:"Add photo"}).click();
  const buffer=await sharp({create:{width:16,height:24,channels:3,background:"#18496c"}}).png().toBuffer();
  await photos.locator('input[type="file"]').setInputFiles({name:"synthetic.png",mimeType:"image/png",buffer});
  await photos.getByLabel("What it shows").fill(caption);
  await photos.getByLabel("Photographer or evidence source").fill("Synthetic site visit");
  await photos.getByLabel("Date photographed, if known").fill("2026-01-17");
  const [saved]=await Promise.all([
    page.waitForResponse(res=>res.request().method()==="POST" && new URL(res.url()).pathname==="/api/acquisition/photos"),
    photos.getByRole("button",{name:"Save photo"}).click(),
  ]);
  expect(saved.status()).toBe(201);
  const photoId=(await saved.json()).id;
  await finishResearch();
  await openImagery();
  await expect(image).toBeVisible();
  await image.scrollIntoViewIfNeeded();
  await expect.poll(()=>image.evaluate(node=>(node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const href=new URL((await image.getAttribute("src"))!,page.url()).toString();
  const verified=await page.request.get(href);
  expect(verified.status()).toBe(200);
  expect(verified.headers()["content-type"]).toBe("image/jpeg");
  const anonymous=await playwright.request.newContext();
  try {expect((await anonymous.get(href)).status()).toBe(401);} finally {await anonymous.dispose();}
  await page.getByRole("button",{name:"First review",exact:true}).click();
  await expect(image).toBeVisible();

  expect(await refer(2,"B")).toBe(siteId);
  expect(JSON.stringify(await report(page.request))).not.toContain(photoId);
  await openImagery();
  await expect(photos).toContainText("No current research photo for this referral.");
  await expect(image).toHaveCount(0);
  await finishResearch();
  expect(JSON.stringify(await report(page.request))).not.toContain(photoId);
  const bindings=await page.request.get("/api/acquisition/photos?siteId="+siteId+"&bindings=1");
  expect(bindings.status()).toBe(200);
  expect(await bindings.json()).toMatchObject({photos:[],next:null,sources:[{revision:"2"}]});
  await openImagery();
  await expect(image).toHaveCount(0);
  await page.getByRole("button",{name:"First review",exact:true}).click();
  await expect(photos).toContainText("No current photo in the available research.");
  await expect(image).toHaveCount(0);
  await page.getByRole("button",{name:"Source history",exact:true}).click();
  await page.getByText("Referral photo history",{exact:true}).click();
  const history=page.getByRole("region",{name:"Referral photo history"});
  await expect(history.getByRole("img",{name:caption,exact:true})).toBeVisible();
  await expect(history).toContainText("source revision 1");
});
