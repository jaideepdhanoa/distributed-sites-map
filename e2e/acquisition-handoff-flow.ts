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

test("a reviewer records an obligation and reconciles the market's source and decision counts",async({page})=>{
  const auth=await page.request.post("/api/login",{data:{username:"acqreviewer",password:process.env.E2E_PASSWORD||"e2e-pass-actions"}});
  expect(auth.status()).toBe(200);
  const id=randomUUID(),market="Fixture market "+id.slice(0,8);
  const headers=()=>({"Idempotency-Key":randomUUID(),"Sec-Fetch-Site":"same-origin"});
  const ref=await page.request.post("/api/acquisition/evidence",{headers:headers(),data:{record:{
    sourceSystem:"manual",sourceKey:id,revision:id,observedAt:new Date().toISOString(),market,siteName:"Synthetic option "+id.slice(0,6),sourceText:"Synthetic source for a lease review."
  }}});
  expect(ref.status()).toBe(200);
  const {siteId}=await ref.json();
  const made=await page.request.post("/api/acquisition/cases",{headers:headers(),data:{action:"create",siteId,name:"Lease option",use:"Service center",route:"Lease"}});
  expect(made.status()).toBe(200);
  const pursuit=await made.json();
  await page.goto("/acquisition?site="+siteId);
  await page.getByRole("button",{name:"Diligence & delivery"}).click();
  await page.getByRole("combobox",{name:/^Pursuit/}).selectOption(pursuit.id);
  const panel=page.getByRole("region",{name:"Contract obligations"});
  await panel.getByRole("button",{name:"Add obligation"}).click();
  await panel.getByLabel("Obligation name").fill("Deliver written renewal notice");
  await panel.getByLabel("Accountable owner").fill("Example legal operations");
  await panel.getByLabel("Trigger or notice condition").fill("Upon written receipt");
  await panel.getByLabel("Agreement or amendment version").fill("Example executed schedule");
  await panel.getByLabel("Clause or schedule").fill("Clause 6");
  await panel.getByLabel("Agreement link").fill("https://example.org/lease");
  await panel.getByLabel("Evidence link for this status").fill("https://example.org/source");
  await panel.getByLabel("What the evidence establishes").fill("The cited clause names the duty.");
  await panel.getByLabel("Next action").fill("Monitor notice");
  await panel.getByRole("button",{name:"Record obligation"}).click();
  const table=panel.getByRole("table",{name:"Latest clause and accountable owner"});
  await expect(table).toContainText("Deliver written renewal notice");
  await expect(table).toContainText("Condition-based");
  await page.goto("/acquisition?view=reports");
  await page.getByLabel("Report market").selectOption(market);
  const report=page.getByRole("region",{name:"Market review pack"});
  await report.getByRole("button",{name:"Build market pack"}).click();
  await expect(report.getByRole("table",{name:"Reported status by original source at cutoff"})).toContainText("Team entry");
  await expect(report.getByText("No platform requirement had been recorded for this market by the cutoff.")).toBeVisible();
  const pending=page.waitForEvent("download");
  await report.getByRole("button",{name:"Download market pack"}).click();
  expect((await pending).suggestedFilename()).toMatch(/market-review-.*\.csv$/);
});
