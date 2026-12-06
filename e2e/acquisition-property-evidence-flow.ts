import {randomUUID} from "node:crypto";
import {expect,test} from "@playwright/test";

for(const width of [390,1280]) {
  test("a project reviewer inspects native property evidence with its provenance at "+width+"px",async({page})=>{
    const key=String(Date.now())+width;
    const record={sourceSystem:"asana",sourceKey:key,revision:key,visibility:"workspace",recordKind:"lead",
      sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+key,observedAt:"2030-05-02T12:00:00Z",
      siteName:"Example research lot "+key,market:"Example market",sourceText:"Synthetic site research.",uses:["Employee parking"],
      facts:{"Coordinates":"35.123456,-114.123456","Power availability":"200 A from panel observation","Parcel ID":"T-200"}};
    const seed=await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},data:{records:[record]}});
    expect(seed.status()).toBe(200);
    const [siteId]=(await seed.json()).sites as string[];
    const login=async(username:string)=>{
      const response=await page.request.post("/api/login",{data:{username,password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
      expect(response.status()).toBe(200);
    };
    await login("projectreviewer");
    const external:string[]=[];
    page.on("request",request=>{
      if (/google\.com\/maps|arcgisonline\.com|example\.org/.test(request.url())) external.push(request.url());
    });
    await page.setViewportSize({width,height:900});
    await page.goto("/acquisition?section=evidence&site="+siteId);
    await expect(page.getByRole("heading",{name:"Location and imagery"})).toBeVisible();
    await expect(page.getByText("35.123456, -114.123456",{exact:true})).toBeVisible();
    await expect(page.locator(".property-location").getByText(/T-200/)).toBeVisible();
    await expect(page.locator(".property-referral-research").getByText(/200 A from panel observation/)).toBeVisible();
    await expect(page.getByRole("link",{name:"Asana referral"}).first()).toHaveAttribute("href",record.sourceUrl);
    await expect(page.getByRole("button",{name:"Load aerial and available imagery"})).toBeVisible();
    expect(external).toEqual([]);
    await expect(page.getByRole("heading",{name:"Distributed Sites research"})).toHaveCount(0);
    expect((await page.request.get("/api/acquisition/property-evidence?siteId="+siteId)).status()).toBe(403);
    await page.getByRole("button",{name:"First review",exact:true}).click();
    const evidence=page.getByRole("region",{name:"Candidate evidence",exact:true});
    await expect(evidence.getByRole("heading",{name:"Platform checks"})).toBeVisible();
    await expect(evidence.getByText("Coordinates reported by source")).toBeVisible();
    await expect(evidence.getByText("T-200",{exact:true})).toBeVisible();
    await expect(evidence.getByRole("progressbar",{name:"Criteria with source evidence"})).toBeVisible();
    await expect(evidence.getByRole("heading",{name:"Next check"})).toBeVisible();
    expect(external).toEqual([]);

    await login("acqreader");
    const restrictedReads:string[]=[];
    page.on("request",request=>{
      const path=new URL(request.url()).pathname;
      if (/^\/api\/acquisition\/(location|photos|verification|property-evidence)$/.test(path)) restrictedReads.push(path);
    });
    await page.reload();
    await expect(page.getByRole("heading",{name:"Source summary"})).toBeVisible();
    await expect(page.getByRole("button",{name:"Property evidence",exact:true})).toHaveCount(0);
    await expect(page.getByRole("heading",{name:"Platform checks"})).toHaveCount(0);
    await expect(page.getByText("T-200",{exact:true})).toHaveCount(0);
    expect(restrictedReads).toEqual([]);
    expect((await page.request.get("/api/acquisition/location?siteId="+siteId)).status()).toBe(403);
  });
}

for (const width of [390, 1280]) {
  test("a reviewer checks an excerpt's rent on the shared property at "+width+"px", async ({page}) => {
    const key = String(Date.now())+width;
    const shared = {identityKey:randomUUID(), revision:"1", observedAt:"2030-05-02T12:00:00Z",
      siteName:"Example rent review "+key, address:"21 Sample Avenue", market:"Example market", recordKind:"lead"};
    const gmail = { ...shared, sourceSystem:"gmail", sourceKey:key, visibility:"restricted",
      sourceUrl:"https://mail.google.com/mail/u/0/#all/"+key, sourceText:"Address: 21 Sample Avenue\nRent:" };
    const asana = { ...shared, sourceSystem:"asana", sourceKey:key, visibility:"workspace",
      sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+key, sourceText:"A project referral." };
    const seeded = await page.request.post("/api/acquisition/import", {headers:{Authorization:"Bearer e2e-acquisition-import",
      "Idempotency-Key":randomUUID()}, data:{records:[asana,gmail]}});
    expect(seeded.status()).toBe(200);
    const [siteId] = (await seeded.json()).sites as string[];
    async function login(username:string) {
      const response = await page.request.post("/api/login", {data:{username,password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
      expect(response.status()).toBe(200);
    }
    await page.setViewportSize({width,height:900});
    await login("acqreviewer");
    await page.goto("/properties/"+siteId);
    const heading = page.getByRole("heading",{name:"Check rent in the original"});
    await expect(page.getByRole("button",{name:"Property evidence",exact:true})).toHaveAttribute("aria-pressed","true");
    await expect(heading).toBeVisible();
    await expect(heading.locator("..").getByRole("link",{name:"Open source"})).toHaveAttribute("href",gmail.sourceUrl);
    await page.getByRole("button",{name:"First review",exact:true}).click();
    await expect(page.getByRole("heading",{name:"First-pass decision"})).toBeVisible();
    await expect(heading).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();

    await login("projectreviewer");
    await page.goto("/acquisition?section=evidence&site="+siteId);
    await expect(page.getByRole("heading",{name:"Source summary"})).toBeVisible();
    await expect(page.getByRole("button",{name:"Property evidence",exact:true})).toHaveCount(0);
    await expect(heading).toHaveCount(0);
    await expect(page.locator('a[href*="mail.google.com"]')).toHaveCount(0);
    await login("acqreader");
    await page.goto("/acquisition?site="+siteId);
    await expect(page.getByRole("heading",{name:"Source summary"})).toBeVisible();
    await expect(heading).toHaveCount(0);
    await expect(page.locator('a[href*="mail.google.com"]')).toHaveCount(0);
  });
}
