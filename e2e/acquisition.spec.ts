import { randomUUID } from "node:crypto";
import "./acquisition-shared-research-flow";
import "./acquisition-handoff-flow";
import "./acquisition-survey-review-flow";
import "./acquisition-survey-revisions-flow";
import "./acquisition-property-evidence-flow";
import "./acquisition-parking-flow";
import "./acquisition-property-intake-flow";
import "./acquisition-property-photo-flow";
import "./acquisition-photo-reuse-flow";
import "./acquisition-site-ask-flow";
import "./acquisition-property-link-flow";
import "./acquisition-property-search-flow";
import "./acquisition-portfolio-map-flow";
import "./acquisition-enrollment-flow";
import "./depot-visual-journey";
import "./tracker-flow";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";
import { migrate } from "../lib/actions/migrate";

const database = "postgres://postgres:postgres@127.0.0.1:" + Number(process.env.E2E_DATABASE_PORT || 55433) + "/postgres";

test.beforeAll(async () => {
  await withConnectionString(database, sql => migrate(sql,{connectionString:database}));
});

async function signIn(request:APIRequestContext,username:string) {
  const result = await request.post("/api/login", {data:{username,password:process.env.E2E_PASSWORD || "e2e-pass-actions"}});
  expect(result.status()).toBe(200);
}

for (const width of [1360,390]) {
  test("reviewer records an intake, checks the source and decides at " + width + "px",async({page})=>{
    const label = "Example service lot " + randomUUID().slice(0,8);
    await page.setViewportSize({width,height:850});
    await signIn(page.request,"acqreviewer");
    await page.goto("/");
    if (width < 768) await page.getByRole("navigation",{name:"Acquisition workspace"}).getByRole("button",{name:"More",exact:true}).click();
    const candidates = page.getByRole("link",{name:"Depot candidates",exact:true}).or(page.getByRole("menuitem",{name:"Depot candidates",exact:true}));
    await expect(candidates).toBeVisible();
    await candidates.click();
    await expect(page).toHaveURL(url => url.pathname === "/acquisition");
    await expect(page.getByRole("heading",{name:"Site acquisition",exact:true})).toBeVisible();
    await expect(page.getByRole("combobox",{name:"Site program",exact:true})).toHaveValue("acquisition");
    await page.getByRole("link",{name:"Add referral"}).click();
    await page.getByLabel("Site name or identifying address").fill(label);
    await page.getByLabel("Market",{exact:true}).fill("Example market");
    await page.getByLabel("Possible uses").fill("Pit stop");
    await page.getByLabel("Evidence note").fill("Synthetic utility correspondence is pending.");
    await page.getByLabel("Fact name").fill("Charging stalls");
    await page.getByLabel("Observed value").fill("18");
    await page.getByRole("button",{name:"Save referral"}).click();
    await expect(page.getByRole("heading",{name:label,exact:true})).toBeVisible();
    const recordUrl = page.url();
    await page.getByRole("button",{name:"Source history",exact:true}).click();
    await expect(page.getByRole("heading",{name:"Related property records"})).toBeVisible();
    await expect(page.getByText("Synthetic utility correspondence is pending.",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"Add evidence"}).click();
    await page.getByLabel("Evidence note").fill("A second synthetic source gives a different layout.");
    await page.getByLabel("Fact name").fill("Charging stalls");
    await page.getByLabel("Observed value").fill("22");
    await page.getByRole("button",{name:"Save evidence"}).click();
    await expect(page.getByText("Evidence saved.",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"First review",exact:true}).click();
    await expect(page.getByText("Conflicting",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"Record decision",exact:true}).click();
    await page.getByLabel("Outcome").selectOption("hold");
    await page.getByLabel("Reason",{exact:true}).fill("Reconcile the two capacity estimates.");
    await page.getByLabel("Owner",{exact:true}).fill("Example reviewer");
    await page.getByLabel("Next step",{exact:true}).fill("Confirm the controlled spaces.");
    await page.getByLabel("Due date",{exact:true}).fill("2030-03-04");
    await page.getByRole("button",{name:"Save decision"}).click();
    await expect(page.getByText("Decision recorded.",{exact:true})).toBeVisible();
    await page.getByRole("button",{name:"Diligence & delivery"}).click();
    await page.getByLabel("Pursuit name").fill("Example operating site");
    await page.getByRole("button",{name:"Create pursuit"}).click();
    await page.getByLabel("Market requirement").fill("Support the example service shift");
    await page.getByLabel("Required by").fill("2030-04-01");
    await page.getByLabel("Quantity").fill("12");
    await page.getByLabel("Evidence date").fill("2026-12-01");
    await page.getByLabel("Source link (HTTPS)").fill("https://example.org/synthetic/plan");
    await page.getByLabel("Responsible person").fill("Example planner");
    await page.getByLabel("Next action").fill("Review shift coverage");
    await page.getByLabel("Evidence or conditions").fill("Synthetic shift demand confirmed.");
    await page.getByRole("button",{name:"Save evidence"}).click();
    await expect(page.getByText("Synthetic shift demand confirmed.",{exact:true})).toBeVisible();
    await page.goto(recordUrl);
    await expect(page.getByRole("heading",{name:"Decision history"})).toBeVisible();
    await page.getByRole("link",{name:"Intake results"}).click();
    await page.getByLabel("Find a site").fill(label);
    await page.getByRole("button",{name:"Search",exact:true}).click();
    await page.getByLabel("Status",{exact:true}).selectOption("conflicts");
    await expect(page.getByRole("link",{name:label,exact:true})).toBeVisible();
    await page.getByRole("link",{name:"Market overview"}).click();
    await expect(page.getByRole("link",{name:"Example market",exact:true})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  });
}

test("existing Distributed Sites and legacy acquisition accounts can switch between both programs",async({page})=>{
  await signIn(page.request,"reviewer");
  const directory = await page.request.get("/api/actions/accounts");
  expect(directory.status()).toBe(200);
  const {accounts} = await directory.json() as {accounts:{id:string}[]};
  expect(accounts.map(user=>user.id).sort()).toEqual(["acqreader","acqreviewer","acqsourceviewer","contributor","projectreviewer","reviewer","sharedreviewer","viewer"]);
  for (const user of ["reviewer","acqreader"]) {
    await signIn(page.request,user);
    expect((await page.request.get("/api/acquisition")).status()).toBe(200);
    expect((await page.request.get("/api/data/sites")).status()).toBe(200);
    await page.goto("/acquisition");
    await expect(page.getByRole("heading",{name:"Site acquisition",exact:true})).toBeVisible();
    const program = page.getByRole("combobox",{name:"Site program",exact:true});
    await program.selectOption("distributed");
    await expect(page).toHaveURL(url=>url.pathname==="/");
    await expect(program).toHaveValue("distributed");
    await program.selectOption("acquisition");
    await expect(page).toHaveURL(url=>url.pathname==="/acquisition");
    await expect(page.getByRole("region",{name:"Intake",exact:true})).toBeVisible();
    await expect(page.getByRole("link",{name:"Add referral"})).toHaveCount(0);
  }
});

test("project reviewer decides an enrolled Asana referral within source scope",async({page})=>{
  const sourceKey = String(Date.now());
  const label = "Example project referral " + sourceKey;
  const record = {sourceSystem:"asana",sourceKey,revision:sourceKey,visibility:"workspace",recordKind:"lead",
    sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+sourceKey,observedAt:new Date().toISOString(),
    siteName:label,market:"Example project market",sourceText:"Private-to-project access observation.",uses:["Service center"]};
  const seed = await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},data:{records:[record]}});
  expect(seed.status()).toBe(200);
  await signIn(page.request,"projectreviewer");
  await page.goto("/acquisition");
  await page.getByRole("link",{name:label,exact:true}).click();
  await page.getByRole("button",{name:"Source history",exact:true}).click();
  await expect(page.getByText("Private-to-project access observation.",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"View archived rows"})).toHaveCount(0);
  await expect(page.getByRole("heading",{name:"Related property records"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Add evidence"})).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Diligence & delivery"})).toHaveCount(0);
  await page.getByRole("button",{name:"First review",exact:true}).click();
  await page.getByRole("button",{name:"Record decision",exact:true}).click();
  await page.getByLabel("Outcome").selectOption("pass");
  await page.getByLabel("Reason",{exact:true}).fill("Project team recorded an unsuitable access road.");
  await page.getByRole("button",{name:"Save decision"}).click();
  await expect(page.getByText("Decision recorded.",{exact:true})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading",{name:"Decision history"})).toBeVisible();
  await expect(page.getByText("Project team recorded an unsuitable access road.",{exact:true}).first()).toBeVisible();
});

test("distributed reviewer saves and reopens an operating finding",async({page})=>{
  await signIn(page.request,"contributor");
  const {useLocalActionMap}=await import("./action-map");
  await useLocalActionMap(page);
  await page.goto("/?city=PHX&funnel=pipeline&sheet=full&site=PIPE-PHX-0008");
  const details=page.locator("details").filter({has:page.locator("summary",{hasText:"Operating checks · shadow review"})}).last();
  await details.locator("summary").click();
  await details.getByRole("button",{name:"Record a shadow finding"}).click();
  const observation="Synthetic circulation observation " + randomUUID().slice(0,8);
  await details.getByLabel("Observation, conditions or exception authority").fill(observation);
  await details.getByLabel("Evidence source").fill("Synthetic desk review");
  await details.getByLabel("Evidence date").fill("2026-12-01");
  await details.getByRole("button",{name:"Save shadow review"}).click();
  await expect(details.getByText("Review saved.",{exact:true})).toBeVisible();
  await page.reload();
  await details.locator("summary").click();
  await expect(details.getByText(observation,{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"More",exact:true}).click();
  await page.getByRole("menuitem",{name:"Site acquisition"}).click();
  await expect(page).toHaveURL(/\/acquisition(?:\?|$)/);
  await expect(page.getByRole("heading",{name:"Site acquisition",exact:true})).toBeVisible();
});

test("custodian previews, publishes and withdraws the workspace fields of one source",async({page,playwright,baseURL})=>{
  const sourceKey=String(Date.now());
  const market="Example summary market";
  const name="Example workspace property "+sourceKey;
  const privateText="Private synthetic commercial context "+sourceKey;
  const source={sourceSystem:"asana",sourceKey,revision:sourceKey,recordKind:"lead",visibility:"restricted",
    sourceUrl:"https://app.asana.com/1/10001/project/20002/task/"+sourceKey,observedAt:new Date().toISOString(),
    siteName:"Example private referral "+sourceKey,market,sourceText:privateText,uses:["Service center"]};
  const imported=await page.request.post("/api/acquisition/import",{
    headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},data:{records:[source]}});
  expect(imported.status()).toBe(200);
  const [siteId]=(await imported.json()).sites as string[];
  await signIn(page.request,"acqreviewer");
  await page.goto("/acquisition?site="+siteId);
  await page.getByRole("button",{name:"Source history",exact:true}).click();
  const panel=page.getByRole("region",{name:"Workspace summary publication"});
  await panel.getByRole("button",{name:"Manage workspace summaries"}).click();
  await panel.getByRole("combobox",{name:"Private source record"}).selectOption({index:1});
  await panel.getByLabel("Property name to share").fill(name);
  await panel.getByRole("button",{name:"Preview workspace summary"}).click();
  const preview=panel.getByRole("region",{name:"Review publication change"});
  await expect(preview.getByText(name,{exact:true})).toBeVisible();
  await expect(preview).not.toContainText(privateText);
  await preview.getByRole("button",{name:"Publish reviewed fields"}).click();
  await expect(panel.getByText("Workspace summary published and verified.")).toBeVisible();
  const reader=await playwright.request.newContext({baseURL});
  try {
    await signIn(reader,"acqreader");
    const results=async()=>{
      const res=await reader.get("/api/acquisition");
      expect(res.status()).toBe(200);
      return (await res.json()).sites as {id:string;name:string;sources:unknown[]}[];
    };
    const visible=(await results()).find(row=>row.id===siteId);
    expect(visible?.name).toEqual(name);
    expect(visible?.sources).toEqual([]);
    await panel.getByRole("button",{name:"Withdraw summary"}).click();
    await panel.getByRole("button",{name:"Confirm withdrawal"}).click();
    await expect(panel.getByText("Workspace summary withdrawn and verified.")).toBeVisible();
    expect((await results()).find(row=>row.id===siteId)).toBeUndefined();
  } finally {await reader.dispose();}
});

test("a custodian links evidenced pursuit capacity to a market requirement and exports the protected portfolio", async({page})=>{
  page.setDefaultTimeout(20_000);
  const unique = randomUUID().slice(0,8);
  const name = "Synthetic depot "+unique, market = "Capacity market "+unique;
  const now = new Date(), date = now.toISOString().slice(0,10);
  const needBy = new Date(now.valueOf()+28*86400000).toISOString().slice(0,10);
  const source = {sourceSystem:"asana",sourceKey:unique,revision:"1",recordKind:"lead",visibility:"restricted",
    sourceUrl:"https://example.org/source",observedAt:now.toISOString(),market,siteName:name,uses:["Service center"]};
  const imported = await page.request.post("/api/acquisition/import",{headers:{Authorization:"Bearer e2e-acquisition-import","Idempotency-Key":randomUUID()},data:{records:[source]}});
  expect(imported.status()).toBe(200);
  const [siteId] = (await imported.json()).sites as string[];
  await signIn(page.request,"acqreviewer");
  await page.goto("/acquisition?site="+siteId);
  await page.getByRole("button",{name:"Diligence & delivery"}).click();
  await page.getByLabel("Pursuit name").fill("Service option "+unique);
  await page.getByLabel("Proposed use").selectOption("Service center");
  await page.getByRole("combobox",{name:/^Transaction/}).selectOption("Lease");
  const [created] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/acquisition/cases"
      && response.request().method() === "POST"),
    page.getByRole("button",{name:"Create pursuit",exact:true}).click(),
  ]);
  expect(created.status()).toBe(200);
  const pursuitId = (await created.json()).id as string;
  await page.goto("/acquisition");
  await page.getByRole("link",{name:"Capacity plan",exact:true}).click();
  await page.getByRole("button",{name:"Add market requirement"}).click();
  let form = page.getByRole("form",{name:"Market requirement"});
  await form.getByLabel("Market",{exact:true}).fill(market);
  await form.getByLabel("Operating use").selectOption("Service center");
  await form.getByLabel("Capacity unit").selectOption("service bays");
  await form.getByLabel("Required by").fill(needBy);
  await form.getByLabel("Required quantity").fill("10");
  async function fillEvidence(scope:ReturnType<typeof page.getByRole>) {
    await scope.getByLabel("Evidence date").fill(date);
    await scope.getByLabel("Evidence owner").fill("Synthetic reviewer");
    await scope.getByLabel("Source link").fill("https://example.org/authorized-capacity");
    await scope.getByLabel("Evidence and conditions").fill("Synthetic operating plan for the selected date.");
  }
  await fillEvidence(form);
  await form.getByRole("button",{name:"Save requirement"}).click();
  const targetRow = page.getByRole("table",{name:"Dated market requirements"}).getByRole("row").filter({hasText:market});
  await expect(targetRow).toContainText("10 service bays");
  await targetRow.getByRole("button",{name:/Revise/}).click();
  form = page.getByRole("form",{name:"Market requirement"});
  await form.getByLabel("Required quantity").fill("12");
  await form.getByRole("button",{name:"Save requirement"}).click();
  await expect(targetRow).toContainText("12 service bays");
  await page.goto("/acquisition?site="+siteId);
  await page.getByRole("button",{name:"Diligence & delivery"}).click();
  await page.getByRole("region",{name:"Diligence and delivery"}).getByRole("combobox",{name:/^Pursuit/}).selectOption(pursuitId);
  await page.getByRole("link",{name:"Review this pursuit’s capacity"}).click();
  const allocation = page.getByRole("region",{name:"Pursuit capacity evidence"});
  await expect(allocation.getByRole("combobox",{name:/^Pursuit/})).toHaveValue(pursuitId);
  await allocation.getByLabel("Portfolio role").selectOption("lead");
  await allocation.getByLabel("Evidence status").selectOption("confirmed");
  await allocation.getByLabel("Available quantity").fill("8");
  await allocation.getByLabel("Ready for use on").fill(needBy);
  await fillEvidence(allocation);
  await allocation.getByRole("button",{name:"Save capacity evidence"}).click();
  await expect(targetRow).toContainText("8 service bays");
  await expect(targetRow).toContainText("4 service bays");
  const path = await page.getByRole("link",{name:"Export portfolio CSV"}).getAttribute("href");
  const csv = await page.request.get(path!);
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain(market);
  await signIn(page.request,"acqreader");
  await page.goto("/acquisition?view=capacity");
  await expect(page.getByText("This view requires acquisition reviewer access.")).toBeVisible();
  await expect(page.getByRole("link",{name:"Capacity plan",exact:true})).toHaveCount(0);
  expect((await page.request.get(path!)).status()).toBe(403);
});

test("historical RAG register restricts source cells and supports paging at desktop and phone sizes", async ({page}) => {
  const endpoint = "/api/acquisition/rag-history";
  expect((await page.request.get(endpoint)).status()).toBe(401);
  for (const name of ["acqreader","projectreviewer","reviewer"]) {
    await signIn(page.request, name);
    const res = await page.request.get(endpoint);
    expect(res.status()).toBe(403);
    expect(await res.json()).not.toHaveProperty("changes");
  }
  await signIn(page.request,"acqreader");
  await page.goto("/acquisition?view=reports");
  await expect(page.getByRole("heading",{name:"Market overview"})).toBeVisible();
  await expect(page.getByRole("link",{name:"Historical RAG changes"})).toHaveCount(0);

  const {importRag} = await import("../lib/acquisition/ragIngest");
  const {createHash} = await import("node:crypto");
  const rows = Array.from({length: 26}, (_, i) => {
    const fields = {"Changed At (PT)":"2025-03-01 09:45",Site:"Fixture row " + (i+2),Column:"Example field",
      "Old Value":null,"New Value":"Fixture update"};
    return {eventType:"reported-field-change",sourceUrl:"https://docs.google.com/spreadsheets/d/fixture-book/edit#gid=9&range=A"+(i+2),
      fields,revision:createHash("sha256").update(JSON.stringify(Object.values(fields))).digest("hex")};
  });
  await withConnectionString(database,async sql => {
    await importRag(sql,"fixture-history-a",rows.slice(0,25));
    await importRag(sql,"fixture-history-b",rows.slice(25));
  });
  await signIn(page.request,"acqreviewer");
  expect((await page.request.get(endpoint+"?pageSize=51")).status()).toBe(400);
  const res = await page.request.get(endpoint+"?pageSize=2");
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toContain("no-store");
  const payload = await res.json();
  expect(payload.changes).toHaveLength(2);
  expect(payload.nextCursor).toBe(26);
  for (const width of [1360,390]) {
    await page.setViewportSize({width,height:850});
    await page.goto("/acquisition?view=reports");
    await page.getByRole("link",{name:"Historical RAG changes"}).click();
    await expect(page.getByRole("rowheader",{name:"Fixture row 27"})).toBeVisible();
    expect(await page.getByRole("link",{name:"Row 27 ↗"}).getAttribute("href")).toBe(rows[25].sourceUrl);
    await page.getByRole("button",{name:"Next",exact:true}).click();
    await expect(page.getByRole("rowheader",{name:"Fixture row 2",exact:true})).toBeVisible();
    await expect(page.getByRole("button",{name:"Next",exact:true})).toHaveCount(0);
    await page.getByRole("button",{name:"Previous",exact:true}).click();
    await expect(page.getByRole("rowheader",{name:"Fixture row 27"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  }
});
