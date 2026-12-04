import { randomUUID } from "node:crypto";
import { expect,test } from "@playwright/test";

test("a custodian reviews a revised basis, prepares a dated package and reopens its receipt",async({page})=>{
  const login=await page.request.post("/api/login",{data:{username:"acqreviewer",password:process.env.E2E_PASSWORD||"e2e-pass-actions"}});
  expect(login.status()).toBe(200);
  const key=randomUUID();
  const seed=await page.request.post("/api/acquisition/evidence",{headers:{"Idempotency-Key":key,"Sec-Fetch-Site":"same-origin"},data:{
    record:{sourceSystem:"manual",sourceKey:key,revision:key,observedAt:new Date().toISOString(),market:"Example handoff market",
      siteName:"Example handoff site "+key.slice(0,8),uses:["Service center"],sourceText:"Synthetic supporting evidence."}}});
  expect(seed.status()).toBe(200);
  const {siteId}=await seed.json();
  async function caseWrite(body:object) {
    const res=await page.request.post("/api/acquisition/cases",{headers:{"Idempotency-Key":randomUUID(),"Sec-Fetch-Site":"same-origin"},data:{siteId,...body}});
    expect(res.status()).toBe(200);return res.json();
  }
  const c=await caseWrite({action:"create",name:"Example handoff case",use:"Service center",route:"Lease"});
  const evidence={date:"2026-10-01",source:"https://example.test/synthetic-case",owner:"Example manager",nextCheck:"Confirm access",evidence:"Dated documentary evidence"};
  await caseWrite({action:"record",caseId:c.id,version:0,event:{...evidence,kind:"review",route:"Finance review",outcome:"Approved in source",authority:"Example committee",
    versioned:{documentVersion:"Initial scenario",previousRevision:null,basis:{economics:{source:evidence.source,asOf:evidence.date,amount:1000,currency:"USD",unit:"per property/month"},power:null,zoning:null},localRule:null}}});
  await caseWrite({action:"record",caseId:c.id,version:1,event:{...evidence,kind:"delivery",status:"Agreement executed",receiver:"Example receiving team"}});
  await page.goto("/acquisition?site="+siteId);
  await page.getByRole("button",{name:"Diligence & delivery"}).click();
  const area=page.getByRole("region",{name:"Diligence and delivery"});
  await area.getByRole("combobox",{name:/^Pursuit/}).selectOption(c.id);
  const drawer=area.locator("details").filter({has:page.getByText("Approval versions and delivery packages",{exact:true})});
  await drawer.locator("summary").first().click();
  await drawer.getByRole("button",{name:"Copy the previous basis and citations"}).click();
  await drawer.getByLabel("External outcome or request").selectOption("Basis revised");
  await drawer.getByLabel("Authority named in the source").fill("Example finance committee");
  await drawer.getByLabel("Source document version or reference").fill("Updated monthly case");
  await drawer.getByLabel("Amount",{exact:true}).fill("1300");
  async function common(note:string) {
    await drawer.getByLabel("Record evidence date").fill("2026-10-02");
    await drawer.getByLabel("Review or receipt source").fill("https://example.test/revised");
    await drawer.getByLabel("Accountable owner").fill("Example manager");
    await drawer.getByLabel("Next action for this evidence").fill("Confirm the opening conditions");
    await drawer.getByLabel("Evidence and conditions").fill(note);
    await drawer.getByRole("button",{name:"Preview case evidence"}).click();
  }
  await common("A new cost schedule was filed.");
  await expect(drawer.getByRole("region",{name:"Case evidence preview"})).toContainText("1000 → 1300 USD per property/month");
  await drawer.getByRole("button",{name:"Record reviewed evidence"}).click();
  await expect(drawer.getByText(/r3 · Finance review · Basis revised/)).toBeVisible();
  await drawer.getByRole("combobox",{name:"Evidence to record"}).selectOption("package");
  await drawer.getByLabel("Actual receiving team or signatory").fill("Example receiving team");
  await drawer.getByLabel("Conditions and outstanding items").fill("Utility access remains conditional");
  await common("Reviewed package based on approved source evidence and revised terms.");
  await drawer.getByRole("button",{name:"Record reviewed evidence"}).click();
  const downloadWait=page.waitForEvent("download");
  await drawer.getByRole("button",{name:/Export .* package r4/}).click();
  const download=await downloadWait;
  expect(download.suggestedFilename()).toContain("2026-10-02-r4.txt");
  await drawer.getByRole("combobox",{name:"Evidence to record"}).selectOption("receipt");
  await drawer.getByLabel("Actual receiving team or signatory").fill("Example receiving team");
  await drawer.getByLabel("Receiving reference or acknowledgement ID").fill("Example receiving ref 32");
  await common("Package transmission documented by receiving team.");
  await drawer.getByRole("button",{name:"Record reviewed evidence"}).click();
  await expect(area.getByText("Package transmission documented by receiving team.",{exact:true})).toBeVisible();
});
