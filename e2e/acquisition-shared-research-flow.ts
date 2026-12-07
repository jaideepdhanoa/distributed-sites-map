import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";

const origin = "http://127.0.0.1:" + Number(process.env.E2E_SERVER_PORT || 3456);
const database = "postgres://postgres:postgres@127.0.0.1:" + Number(process.env.E2E_DATABASE_PORT || 55433) + "/postgres";

function referral(sourceKey: string, siteName: string, uses: string[], facts: Record<string,string>) {
  return {
    sourceSystem: "asana", sourceKey, revision: "v1", recordKind: "lead", visibility: "workspace",
    sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey,
    address: "12 Example Workshop Road", market: "Example market", siteName, uses, facts,
    observedAt: "2030-06-03T10:00:00Z",
  };
}

async function importReferrals(request: APIRequestContext, ...records: ReturnType<typeof referral>[]) {
  const res = await request.post("/api/acquisition/import", {
    headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": randomUUID() },
    data: { records },
  });
  expect(res.status()).toBe(200);
  return (await res.json()).sites as string[];
}

async function signIn(request: APIRequestContext, username: string) {
  const res = await request.post("/api/login", {
    data: { username, password: process.env.E2E_PASSWORD || "e2e-pass-actions" },
  });
  expect(res.status()).toBe(200);
}

async function runWorker(request: APIRequestContext) {
  const res = await request.get("/api/cron/property-research", {
    headers: { Authorization: "Bearer e2e-snapshot-secret-not-for-production" },
  });
  expect(res.status()).toBe(200);
}

async function queueFor(ids: string[]) {
  return withConnectionString(database, async sql => (await sql.query<{
    site_id: string; version: string | number; processed_version: string | number; run_id: string | null;
  }>("SELECT site_id, version, processed_version, run_id FROM acq_property_research_inputs WHERE site_id=ANY($1::uuid[]) ORDER BY site_id", [ids])).rows);
}

async function complete(request: APIRequestContext, ids: string[]) {
  await expect.poll(async () => {
    await runWorker(request);
    const inputs = await queueFor(ids);
    return inputs.length === ids.length && inputs.every(row => row.run_id && row.version === row.processed_version);
  }, {timeout:30_000}).toBe(true);
  return queueFor(ids);
}

async function sharedRunCount(a: string, b: string) {
  return withConnectionString(database,async sql=>(await sql.query<{count:number}>(
    "SELECT count(*)::int AS count FROM acq_property_research_runs WHERE member_ids @> $1::uuid[]",[[a,b]])).rows[0].count);
}

const researchUrl = (siteId: string) => "/api/acquisition/property-research?" + new URLSearchParams({siteId});

test("a reviewed property shares one research run and refreshes it after a source correction", async ({request, page, baseURL}) => {
  expect(baseURL).toBe(origin);
  const batch = String(Date.now());
  const first = referral(batch+"1","Example charging workshop",["Pit stop"],{"Parcel ID":"EXAMPLE-300","Lease term":"Synthetic short lease"});
  const power = "300 A at the workshop panel";
  const second = {
    ...referral(batch+"2","Example maintenance offer",["Service center"],{"Power availability":power,"Lease term":"Synthetic long lease"}),
    sourceSystem:"gmail",visibility:"restricted",sourceUrl:"https://mail.google.com/mail/u/0/#all/"+batch+"2",
  };
  const [a,b] = await importReferrals(request, first, second);
  expect(new Set([a,b]).size).toBe(2);
  await signIn(request,"acqreviewer");
  const bySite = async (id: string) => {
    const res = await request.get(researchUrl(id));
    expect(res.status()).toBe(200);
    return await res.json();
  };
  const initial = await complete(request,[a,b]);
  expect(initial[0].run_id).not.toBe(initial[1].run_id);
  expect(JSON.stringify(await bySite(a))).not.toContain(power);

  async function review(action: "set" | "reverse", expectedRevision: number) {
    const version = async (id: string) => {
      const detail = await request.get("/api/acquisition/detail?siteId="+id);
      expect(detail.ok()).toBeTruthy();
      return (await detail.json()).version;
    };
    const res = await request.post("/api/acquisition/identity",{
      headers: { Origin: origin, "Sec-Fetch-Site":"same-origin", "Idempotency-Key": randomUUID() },
      data: {
        action, siteId:a, otherId:b, siteVersion:await version(a), otherVersion:await version(b),
        expectedRevision, reason:"Fixture reviewer compared both offered footprints.",
        ...(action === "set" ? {relation:"same_place"} : {}),
      },
    });
    expect(res.status()).toBe(200);
    expect((await res.json()).revision).toBe(expectedRevision+1);
  }
  await review("set",0);
  const shared = await complete(request,[a,b]);
  expect(shared[0].run_id).toBe(shared[1].run_id);
  expect(JSON.stringify(await bySite(a))).toContain(power);
  const offers = (await bySite(a)).offerComparison;
  expect(offers.find((offer:{id:string})=>offer.id===a).terms[0].value).toBe("Synthetic short lease");
  expect(offers.find((offer:{id:string})=>offer.id===b).terms[0].value).toBe("Synthetic long lease");
  await signIn(page.request,"acqreviewer");
  await page.goto("/properties/"+a+"?section=evidence");
  for (const width of [1360,390]) {
    await page.setViewportSize({width,height:900});
    const comparison = page.getByRole("region",{name:"Offer comparison",exact:true});
    await expect(comparison.getByRole("rowheader",{name:"Quoted terms"})).toBeVisible();
    await expect(comparison.getByRole("row",{name:/Quoted terms/})).toContainText("Synthetic short lease");
    await expect(comparison.getByRole("row",{name:/Quoted terms/})).toContainText("Synthetic long lease");
    expect(await comparison.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth)).toBe(true);
    expect(await comparison.locator("td").evaluateAll(cells=>cells.every(cell=>cell.scrollWidth<=cell.clientWidth+1))).toBe(true);
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS==="1") {
      const dir="review-shots/property-research";
      await mkdir(dir,{recursive:true});
      await page.getByRole("region",{name:"Offers at this property",exact:true}).screenshot({path:join(dir,"flyer-review-offers-"+width+".png"),animations:"disabled"});
    }
  }
  await signIn(request,"projectreviewer");
  expect((await bySite(a)).offerComparison).toBeUndefined();
  expect(JSON.stringify(await bySite(a))).not.toContain(power);
  expect((await request.get(researchUrl(b))).status()).toBe(404);
  await signIn(request,"acqreviewer");
  await importReferrals(request,first,second);
  expect(await complete(request,[a,b])).toEqual(shared);

  const newPower = "225 A at the workshop panel";
  const correction = {...second, revision:"v2",observedAt:"2030-06-04T10:00:00Z",facts:{"Power availability":newPower}};
  const runCount = await sharedRunCount(a,b);
  // The Actions PostgreSQL service gives each simultaneous request a separate connection.
  if (process.env.E2E_POSTGRES_SERVICE === "1") {
    await Promise.all([importReferrals(request,correction),importReferrals(request,correction)]);
  } else await importReferrals(request,correction);
  expect(JSON.stringify(await bySite(a))).not.toContain(power);
  if (process.env.E2E_POSTGRES_SERVICE === "1") await Promise.all([runWorker(request),runWorker(request)]);
  const refreshed = await complete(request,[a,b]);
  expect(refreshed[0].run_id).toBe(refreshed[1].run_id);
  expect(refreshed[0].run_id).not.toBe(shared[0].run_id);
  expect(await sharedRunCount(a,b)).toBe(runCount+1);
  expect(JSON.stringify(await bySite(a))).toContain(newPower);

  await review("reverse",1);
  expect(JSON.stringify(await bySite(a))).not.toContain(newPower);
  expect((await bySite(a)).offerComparison).toBeUndefined();
  const separate = await complete(request,[a,b]);
  expect(separate[0].run_id).not.toBe(separate[1].run_id);
  expect(JSON.stringify(await bySite(a))).not.toContain(newPower);
  expect(JSON.stringify(await bySite(b))).toContain(newPower);
});

for (const width of [1360,390]) {
  test("a reviewer compares three uses of the same property at "+width+"px", async ({page,baseURL}) => {
    expect(baseURL).toBe(origin);
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({width,height:width===390?844:900});
    const key = String(Date.now())+width;
    const flyerUrl="https://example.org/test-workshop-floor-plan.pdf";
    const flyer=width===390 ? "Workshop floor plan.pdf" : flyerUrl;
    const documentRequests:string[]=[];
    page.on("request",req=>{if(req.url()===flyerUrl) documentRequests.push(req.url());});
    const property = referral(key,"Example Fleet Workshop",["Pit stop","Service center","Employee parking"],{
      "Parcel ID":"EXAMPLE-700", "Power availability":"Panel report lists 480 V; capacity study pending",
      "Service bays":"Four covered service bays", "Parking spaces":"16 spaces proposed", "Hours of access":"Weekdays","Flyer / Links":flyer,
    });
    const [siteId] = await importReferrals(page.request,property);
    await complete(page.request,[siteId]);
    await signIn(page.request,"acqreviewer");
    await page.goto("/acquisition?site="+siteId);
    await page.getByRole("link",{name:"Open property workspace"}).click();
    await expect(page).toHaveURL(url=>url.pathname==="/properties/"+siteId);
    const shared = page.getByRole("region",{name:"Shared property research",exact:true});
    const assessments = page.getByRole("region",{name:"Use assessments",exact:true});
    const physical = shared.getByRole("group",{name:"Physical evidence",exact:true});
    const uses = assessments.getByRole("group",{name:"Assessment use",exact:true});
    await expect(shared.getByRole("heading",{name:"Physical property",exact:true})).toBeVisible();
    const imagery=physical.getByRole("button",{name:"Imagery",exact:true});
    await imagery.click();
    const documents=shared.getByRole("region",{name:"Flyers and source documents",exact:true});
    await expect(documents).toContainText(flyer);
    await expect(documents.getByRole("link",{name:/Open original referral/})).toHaveAttribute("href",property.sourceUrl);
    await expect(documents.locator("img,iframe,object")).toHaveCount(0);
    await expect(documents.locator('a[href="'+flyerUrl+'"]')).toHaveCount(width===390 ? 0 : 1);
    await expect(imagery).toContainText("Open");
    expect(documentRequests).toEqual([]);
    await physical.getByRole("button",{name:"Parcel",exact:true}).click();
    await expect(shared).toContainText("EXAMPLE-700");
    const reported:Record<string,string>={Charging:"Pit stop","Service depot":"Service center",Parking:"Employee parking"};
    expect(await uses.evaluate(group=>{
      const bounds=group.getBoundingClientRect();
      return Array.from(group.querySelectorAll("button")).every(button=>{
        const child=button.getBoundingClientRect();
        return child.left>=bounds.left && child.right<=bounds.right;
      });
    })).toBe(true);
    for (const use of ["Charging","Service depot","Parking"]) {
      const choice = uses.getByRole("button",{name:use,exact:true});
      await choice.click();
      await expect(choice).toHaveAttribute("aria-pressed","true");
      await expect(assessments).toContainText("Reported use on this referral · "+reported[use]);
      await expect(assessments).toContainText(use === "Charging" ? /stall|layout/i : use === "Service depot" ? /bays|lifts/i : /spaces|hours/i);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS === "1") {
      const directory = "review-shots/property-research";
      await mkdir(directory,{recursive:true});
      await shared.screenshot({path:join(directory,"evidence-"+width+".png"),animations:"disabled"});
      await assessments.screenshot({path:join(directory,"uses-"+width+".png"),animations:"disabled"});
    }
    await signIn(page.request,"projectreviewer");
    await page.reload();
    await expect(shared).toBeVisible();
    await expect(uses.getByRole("button",{name:"Service depot",exact:true})).toBeVisible();
    await signIn(page.request,"acqreader");
    const restrictedReads: string[] = [];
    page.on("request",req=>{if (new URL(req.url()).pathname==="/api/acquisition/property-research") restrictedReads.push(req.url());});
    await page.goto("/acquisition?site="+siteId);
    await expect(page.getByRole("heading",{name:"Source summary",exact:true})).toBeVisible();
    await expect(shared).toHaveCount(0);
    expect(restrictedReads).toEqual([]);
    expect((await page.request.get(researchUrl(siteId))).status()).toBe(403);
  });
}

for (const width of [1360,390]) {
  test("a reviewer cites a protected flyer page in a use assessment at "+width+"px",async({page})=>{
    await page.setViewportSize({width,height:width===390?844:900});
    const property=referral(String(Date.now())+width,"Example layout review",["Pit stop"],{
      "Flyer / Links":"https://example.test/synthetic-yard-plan.pdf",
    });
    const [siteId]=await importReferrals(page.request,property);
    const resultId=randomUUID();
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320" viewBox="0 0 480 320"><rect width="480" height="320" fill="white"/><path d="M40 70H200M240 70H440V280H40V70M80 220H400" stroke="black" fill="none" stroke-width="4"/><text x="175" y="50" font-size="15">SYNTHETIC GATE</text></svg>';
    const jpeg=await sharp(Buffer.from(svg)).jpeg().toBuffer();
    const docId=await withConnectionString(database,async sql=>{
      const {rows:[doc]}=await sql.query<{id:string}>("SELECT id FROM acq_depot_documents WHERE site_id=$1",[siteId]);
      const sourcePage={page:1,width:480,height:320,source:"text",match:"matched",hasImage:true,
        regions:[{kind:"access",text:"Synthetic gate and vehicle aisle",box:[0.25,0.05,0.7,0.3]},
          {kind:"plan",text:"Reviewer located the synthetic loading door.",box:[0.71,0.31,0.94,0.5],basis:"reviewed"},
          {kind:"parking",text:"Parking for 24 vehicles inside and outside.",box:[0.15,0.75,0.85,0.85]},
          {kind:"plan",text:"Example site plan",box:[0.08,0.89,0.34,0.94]},
          {kind:"plan",text:"Drawing scale 1:200",box:[0.42,0.89,0.72,0.94]}]};
      const schedule={page:3,width:480,height:320,source:"text",match:"matched",hasImage:false,
        regions:["Parking schedule","18 regular spaces","2 accessible spaces","3 loading spaces"].map((text,i)=>({kind:"parking",text,box:[0.1,0.1+i*0.2,0.8,0.2+i*0.2]}))};
      await sql.query("INSERT INTO acq_depot_document_results(id,document_id,result_hash,input_hash,pages) VALUES($1,$2,$3,$3,$4::jsonb)",
        [resultId,doc.id,"a".repeat(64),JSON.stringify([sourcePage,{...sourcePage,page:2,match:"unresolved",hasImage:false},schedule])]);
      await sql.query("INSERT INTO acq_depot_document_images(result_id,page,jpeg) VALUES($1,1,$2)",[resultId,jpeg]);
      await sql.query("UPDATE acq_depot_documents SET registered=true,status='extracted',title='Example yard plan',active_result=$1,rights_basis='Synthetic page grant',allow_page_images=false,due_at=now()+interval '1 day' WHERE id=$2",[resultId,doc.id]);
      return doc.id;
    });
    await signIn(page.request,"acqreviewer");
    await page.goto("/properties/"+siteId+"?section=evidence");
    const panel=page.getByRole("region",{name:"Depot flyer evidence",exact:true});
    await expect(panel.getByRole("heading",{name:"Example yard plan"})).toBeVisible();
    const readiness=panel.getByRole("region",{name:"Layout evidence"});
    await expect(readiness).toContainText("Drawing to check for scale");
    await expect(readiness).toContainText("Still to locate on this page");
    await expect(readiness.getByText(/Page 2/)).toHaveCount(0);
    const scalePassage=readiness.getByRole("link",{name:"Passage 5"});
    await expect(scalePassage).toHaveAttribute("href","/properties/"+siteId+"?section=evidence&doc="+docId+"&result="+resultId+"&docPage=1&passage=4#depot-documents");
    expect(await readiness.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    if(process.env.PROPERTY_RESEARCH_SCREENSHOTS==="1") {
      const directory="review-shots/property-research";
      await mkdir(directory,{recursive:true});
      await readiness.screenshot({path:join(directory,"layout-source-readiness-"+width+".png"),animations:"disabled"});
    }
    await scalePassage.click();
    await expect(panel.locator(".depot-position.selected")).toHaveText("5");
    const gateReading=page.locator(".assessment-readings > li").filter({has:page.getByRole("heading",{name:"Gates and entrances"})});
    await expect(gateReading.getByText("Synthetic gate and vehicle aisle",{exact:true})).toBeVisible();
    await expect(gateReading.getByText("Open question",{exact:true})).toBeVisible();
    const passageLink=gateReading.getByRole("link",{name:"Example yard plan · Page 1 · Passage 1"});
    await expect(passageLink).toHaveAttribute("href","/properties/"+siteId+"?section=evidence&doc="+docId+"&result="+resultId+"&docPage=1&passage=0#depot-documents");
    await expect(gateReading.getByRole("link",{name:/Page 2/})).toHaveCount(0);
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS==="1") {
      const dir="review-shots/property-research";
      await mkdir(dir,{recursive:true});
      await gateReading.screenshot({path:join(dir,"flyer-review-assessment-"+width+".png"),animations:"disabled"});
    }
    const locator=panel.locator(".depot-position-locator");
    await expect(locator).toContainText("Evidence positions on page 1");
    await expect(panel.locator("img")).toHaveCount(0);
    await expect(panel.locator(".depot-passages button").first()).toContainText("Reviewer annotation");
    await panel.locator(".depot-passages").getByRole("button",{name:/Passage 2/}).click();
    await expect(locator.locator(".depot-position.selected")).toHaveText("2");
    const size=await locator.getByRole("img").boundingBox();
    expect(size!.width/size!.height).toBeCloseTo(480/320,1);
    await expect(panel.getByRole("link",{name:"Open original document ↗"})).toHaveAttribute("href",/synthetic-yard-plan\.pdf#page=1$/);
    const consistency=panel.getByRole("region",{name:"Document consistency checks"});
    await expect(consistency).toContainText("20 labeled parking spaces");
    await consistency.getByRole("button",{name:"Show page 3, passage 3",exact:true}).first().click();
    await expect(panel.getByLabel("Source page",{exact:true})).toHaveValue("3");
    await expect(panel.locator(".depot-passages button[aria-pressed=true]")).toContainText("2 accessible spaces");
    await expect(panel.locator(".depot-position.selected")).toHaveText("3");
    await panel.getByLabel("Source page",{exact:true}).selectOption("2");
    await expect(panel.getByRole("img")).toHaveCount(0);
    await panel.locator(".depot-passages").getByRole("button",{name:/Passage 1/}).click();
    await expect(panel.getByRole("button",{name:/for a use/})).toHaveCount(0);
    await panel.getByLabel("Source page",{exact:true}).selectOption("1");
    if (width===390) {
      await panel.locator(".depot-passages").getByRole("button",{name:/Passage 1/}).click();
    } else {
      await withConnectionString(database,sql=>sql.query("UPDATE acq_depot_documents SET allow_page_images=true WHERE id=$1",[docId]));
      await page.reload();
      await expect(panel.getByRole("img",{name:"Page 1 of Example yard plan"})).toBeVisible();
      await panel.getByRole("button",{name:"Mark an area",exact:true}).click();
      const image=panel.getByRole("img");
      await image.scrollIntoViewIfNeeded();
      const bounds=await image.boundingBox();
      expect(bounds).toBeTruthy();
      await page.mouse.move(bounds!.x+bounds!.width*0.25,bounds!.y+bounds!.height*0.1);
      await page.mouse.down();
      await page.mouse.move(bounds!.x+bounds!.width*0.7,bounds!.y+bounds!.height*0.3,{steps:8});
      await page.mouse.up();
    }
    await expect(panel.locator(width===390?".depot-position.selected":".depot-page-area")).toBeVisible();
    await panel.getByRole("button",{name:width===390?"Review selected passage for a use":"Review marked area for a use"}).click();
    const checks=page.getByRole("region",{name:"Verification checklist"});
    await checks.getByLabel("Property check").selectOption("access");
    await checks.getByLabel("Assessment outcome").selectOption(width===390?"conditional":"measured");
    if(width===390) await checks.getByLabel("Condition for this use").fill("Operator must keep the marked entrance clear.");
    else {
      await checks.getByLabel("Measurement",{exact:true}).fill("24");
      await checks.getByLabel("Unit",{exact:true}).fill("ft");
    }
    await checks.getByLabel("Finding status").selectOption("reported");
    await checks.getByLabel("What the evidence establishes").fill("Synthetic review of the allocated gate.");
    await checks.getByLabel("Next validation").fill("Survey the gate during operations.");
    await checks.getByRole("button",{name:"Save finding"}).click();
    await expect(page.getByText("Page-based finding saved.",{exact:true})).toBeVisible();
    const useCard=page.locator(".assessment-readings > li").filter({has:page.getByRole("heading",{name:"Gates and entrances"})});
    await expect(useCard).toContainText(width===390 ? "Conditional" : "Measured · 24 ft");
    await expect(useCard).toContainText("Survey the gate during operations.");
    const citation=useCard.getByRole("link",{name:width===390?"Page 1 · Passage 1":"Page 1 · Marked area",exact:true});
    const href=await citation.getAttribute("href");
    expect(href).toContain("result="+resultId);
    await citation.click();
    await expect(panel.locator(width===390?".depot-position.selected":".depot-page-area")).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS==="1") {
      const dir="review-shots/property-research";
      await mkdir(dir,{recursive:true});
      await panel.screenshot({path:join(dir,"flyer-review-"+width+".png"),animations:"disabled"});
    }
    await withConnectionString(database,sql=>sql.query("UPDATE acq_depot_documents SET status='revoked' WHERE id=$1",[docId]));
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await expect(readiness).toHaveCount(0);
    await expect(panel).toContainText("The cited page or area is unavailable");
    await expect(useCard).not.toContainText("Synthetic review of the allocated gate.");
    await expect(useCard).not.toContainText("Synthetic gate and vehicle aisle");
    await page.reload();
    await expect(readiness).toHaveCount(0);
    await expect(panel).toContainText("The cited page or area is unavailable");
    await expect(panel.getByRole("img")).toHaveCount(0);
    await expect(useCard).not.toContainText("Synthetic review of the allocated gate.");
    await expect(useCard).not.toContainText("Synthetic gate and vehicle aisle");
  });
}
