import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("a reviewer records employee parking evidence and sees the shared shift shortfall",async({page})=>{
  const login=await page.request.post("/api/login",{data:{username:"acqreviewer",password:process.env.E2E_PASSWORD||"e2e-pass-actions"}});
  expect(login.status()).toBe(200);
  const key=randomUUID(),headers={"Idempotency-Key":key,"Sec-Fetch-Site":"same-origin"};
  const seed=await page.request.post("/api/acquisition/evidence",{headers,data:{record:{
    sourceSystem:"manual",sourceKey:key,revision:key,observedAt:"2026-03-02T10:00:00Z",market:"Synthetic parking market",
    siteName:"Synthetic parking "+key.slice(0,8),uses:["Employee parking"],sourceText:"Test operator evidence"}}});
  expect(seed.status()).toBe(200);
  const {siteId}=await seed.json();
  const result=await page.request.post("/api/acquisition/cases",{headers:{...headers,"Idempotency-Key":randomUUID()},
    data:{action:"create",siteId,name:"Synthetic staff lot",use:"Employee parking",route:"Lease"}});
  expect(result.status()).toBe(200);const {id}=await result.json();
  await page.goto("/acquisition?site="+encodeURIComponent(siteId));
  await page.getByRole("button",{name:"Diligence & delivery"}).click();
  await page.getByRole("combobox",{name:/^Pursuit/}).selectOption(id);
  const panel=page.getByRole("region",{name:"Employee parking assessment"});
  await expect(panel).toBeVisible();
  await panel.locator("summary").click();
  const save=async()=>{
    await panel.getByLabel("Depot served").fill("Example depot");
    await panel.getByLabel("Shift begins").fill("08:00");
    await panel.getByLabel("Shift ends").fill("16:00");
    await panel.getByLabel("Monday",{exact:true}).check();
    await panel.getByLabel("Evidence date").fill("2026-03-02");
    await panel.getByLabel("Source link").fill("https://example.test/parking");
    await panel.getByLabel("Accountable owner").fill("Example team");
    await panel.getByLabel("Next verification").fill("Confirm continued access");
    await panel.getByLabel("What the source confirms").fill("Synthetic dated planning evidence");
    const saved=page.waitForResponse(r=>r.url().endsWith("/api/acquisition/cases")&&r.request().method()==="POST");
    await panel.getByRole("button",{name:"Save parking evidence"}).click();
    expect((await saved).status()).toBe(200);
  };
  await panel.getByLabel("Evidence type").selectOption("offer");
  await panel.getByLabel("Stalls physically observed").fill("75");
  await panel.getByLabel("Stalls confirmed available to employees").fill("12");
  await panel.getByLabel("Access starts").fill("2026-03-02");
  await save();
  await expect(panel.getByText(/confirmed for employee use 12/)).toBeVisible();
  await panel.getByLabel("Evidence type").selectOption("demand");
  await panel.getByLabel("Demand reference").fill("Spring weekday shift");
  await panel.getByLabel("Demand starts").fill("2026-03-02");
  await panel.getByLabel("Minimum stalls needed").fill("15");
  await panel.getByLabel("Maximum stalls needed").fill("18");
  await panel.getByLabel("Stalls already allocated").fill("10");
  await save();
  await panel.getByLabel("From",{exact:true}).fill("2026-03-02");
  await panel.getByLabel("Through",{exact:true}).fill("2026-03-02");
  await expect(panel.getByText(/Peak shortfall against confirmed availability 6/)).toBeVisible();
  await expect(panel.getByText(/Largest uncovered shift/)).toContainText("Spring weekday shift");
  await expect(page.getByRole("link",{name:"Review this pursuit’s capacity"})).toBeVisible();
  await expect(page.getByText("Approval versions and delivery packages",{exact:true})).toBeVisible();
});
