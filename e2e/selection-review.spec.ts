import { createHash } from "node:crypto";
import { amounts } from "../lib/charging/model";
import { marketSequence,meritVersion } from "../lib/charging/merit";
import { pipelineTrack } from "../lib/selection/pipelineTrack";
import type { SelectionRow } from "../lib/selection/screen";
import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";

test("selection review distinguishes an unanswered check from zero savings", async ({page},info) => {
  const row = {id:"PIPE-PHX-9999",name:"Example service center",city:"PHX",mapped:false,stage:"1 Desk screen",mirrorStage:"1 Desk screen",
    readiness:"Base case below 30% hurdle",priority:"Test conversion",instruction:"Measure the bay and confirm retained operations.",geometry:"0 stalls in the earlier screen",option:"Service building",
    research:{reviewedOn:"2026-01-01",priority:"Confirm aisle rights",check:"Check the exclusive yard.",scope:"Example property",note:"Example floor plan.",quote:100000,basis:"Illustrative price",source:null,cases:[{stalls:4,base:0,stress:-0.1}]},
    section:"Missing section",amount:0,financeVisible:true,assessed:true,evidenceDate:"",quickLube:false};
  await page.route("**/api/data/selection-review", r=>r.fulfill({json:{rows:[row,{...row,id:"PIPE-LAS-9999",city:"LAS",name:"Example wash",amount:null}],mismatches:0,hasInputs:true}}));
  await page.goto("/selection-review");
  await expect(page.getByText("Workbook base savings: Unmodeled")).toBeVisible();
  await page.getByLabel("Market",{exact:true}).selectOption("PHX");
  await expect(page.getByText("1 of 2 active sites")).toBeVisible();
  await expect(page.getByText("Workbook base savings: 0.0%")).toBeVisible();
  await expect(page.getByRole("link",{name:"Review layout evidence"})).toHaveAttribute("href",/space-review\?site=/);
  await page.getByText("Offering and downside",{exact:false}).click();
  await expect(page.getByRole("row",{name:"4 0.0% -10.0%"})).toBeVisible();
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-selection-review.png",animations:"disabled"});
  await page.route("**/api/data/space-options?view=portfolio", route=>route.fulfill({json:{rows:[{...row,cohort:"active",kinds:[],options:[],focus:"Test a conversion"}]}}));
  await page.getByRole("link",{name:"Review layout evidence"}).click();
  await page.getByRole("link",{name:/Back to selection review/}).click();
  await expect(page.getByLabel("Market",{exact:true})).toHaveValue("PHX");
  await expect(page.getByText("1 of 2 active sites")).toBeVisible();
  const originalRow=page.locator("li").filter({hasText:row.name});
  await expect(originalRow).toBeFocused();
  await originalRow.getByRole("link",{name:"Review layout evidence"}).click();
  await expect(page.getByRole("link",{name:/Back to selection review/})).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel("Market",{exact:true})).toHaveValue("PHX");
  await expect.poll(()=>originalRow.evaluate(row=>row.contains(document.activeElement))).toBe(true);
});

test("released selection review joins uniquely and serves active rows", async ({page},info) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1","Requires the released application.");
  test.setTimeout(27*60_000);
  // The signed-in app can deploy before the normal workbook publication.
  await expect.poll(async () => {
    const probe = await page.request.get("/api/data/selection-review");
    if (!probe.ok()) return false;
    return (await probe.json()).hasInputs === true;
  }, {timeout:25*60_000, intervals:[15_000,30_000,60_000]}).toBe(true);
  const response = await page.request.get("/api/data/selection-review");
  expect(response.status()).toBe(200);
  const result = await response.json();
  const rows: {id:string;stage:string}[] = result.rows;
  expect(rows.length).toBeGreaterThan(0);
  expect(new Set(rows.map(r=>r.id)).size).toBe(rows.length);
  expect(rows.every(r=>!(/dropped|off[ -]?market/i.test(r.stage)))).toBe(true);
  const dealsResponse = await page.request.get("/api/data/deals");
  expect(dealsResponse.ok()).toBe(true);
  const deals = await dealsResponse.json();
  const activeIds = new Set(rows.map(r=>r.id));
  const mappedActive = deals.features.filter((f: {properties: {kind:string;stage:string;stage_group:string}}) =>
    f.properties.kind === "pipeline" && Boolean(f.properties.stage) && f.properties.stage_group !== "dropped" &&
    !/dropped|off[ -]?market/i.test(f.properties.stage));
  expect(mappedActive.every((f: {properties:{deal_id:string}})=>activeIds.has(f.properties.deal_id))).toBe(true);
  console.info("Selection parity",info.project.name,JSON.stringify({active:rows.length,stageDifferences:result.mismatches,workbookInputs:result.hasInputs}));
  const financialRows=(result.rows as SelectionRow[]).filter(r=>r.charging);
  expect(financialRows.length).toBeGreaterThan(0);
  expect(financialRows.every(r=>r.charging?.merit.version===meritVersion)).toBe(true);
  const ranks=marketSequence(financialRows.map(r=>({id:r.id,city:r.city,merit:r.charging!.merit})));
  const digestRows=financialRows.map(row=>{
    const c=row.charging!,m=c.merit,rank=ranks.get(row.id);
    return [row.id,c.selected?.split(":").pop()??"",m.action,m.next,m.downsideGap,m.downsideCeiling,m.netValue,
      rank?.rank,rank?.value,rank?.peak,m.version].map(v=>typeof v==="number" ? v.toPrecision(12) : v??"");
  }).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const fingerprint=createHash("sha256").update(JSON.stringify(digestRows)).digest("hex");
  console.info("Charging decision readback",JSON.stringify({rows:financialRows.length,ranked:ranks.size,version:meritVersion,fingerprint}));
  const [pageData] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/data/selection-review"),
    page.goto("/selection-review"),
  ]);
  const pageRows:SelectionRow[] = (await pageData.json()).rows;
  const chargingCount = pageRows.filter(row => (row.pipelineTrack ?? pipelineTrack(row.review?.primary.disposition)) === "charging").length;
  await expect(page.getByText(new RegExp(`^\\d+ of ${chargingCount} active sites$`))).toBeVisible();
  const [shortlistData] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/data/selection-review"),
    page.goto("/selection-review?disposition=Shortlist"),
  ]);
  const shortlistRows:SelectionRow[] = (await shortlistData.json()).rows;
  const shortlisted=shortlistRows.filter(row=>
    (row.pipelineTrack ?? pipelineTrack(row.review?.primary.disposition))==="charging" && row.review?.primary.disposition==="Shortlist");
  // Keep production names, prices and IDs out of the public run log.
  expect(shortlisted.every(row=>{
    const offer=row.charging?.offerCase;
    if (!offer || offer.tier==="at-ask") return true;
    const point=offer.tier==="lower-utility"?offer.low:offer.central;
    return offer.stalls>=4 && offer.ask!=null && offer.ask>0 && offer.offer!=null &&
      !!point && offer.offer<=offer.ask && offer.offer/offer.ask>=0.65-1e-12 && offer.offer<=point.ceiling+1e-6;
  })).toBe(true);
  const cards=page.locator(".shortlist-results > li");
  await expect(page.getByText(new RegExp(`^${shortlisted.length} shortlisted`))).toBeVisible();
  await expect(cards.getByText("Conditional shortlist",{exact:true})).toHaveCount(shortlisted.filter(row=>row.review?.shortlistConcern).length);
  expect(shortlisted.every(row=>!row.pendingDrop || Boolean(row.review?.shortlistConcern))).toBe(true);
  const renderedIds=await cards.evaluateAll(elements=>elements.map(el=>el.id));
  expect(renderedIds.length===shortlisted.length && shortlisted.every(row=>renderedIds.includes(row.id))).toBe(true);
});

test("released shortlist links reproduce every offer and its evidence basis", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1","Requires the signed-in release.");
  test.setTimeout(10*60_000);
  const [data] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === "/api/data/selection-review"),
    page.goto("/selection-review?disposition=Shortlist"),
  ]);
  const rows: SelectionRow[] = (await data.json()).rows;
  await page.locator(".shortlist-results > li article").first().waitFor();
  const links = await page.locator(".shortlist-results > li").evaluateAll(items => items.map(item => ({
    id: item.id,
    href: item.querySelector<HTMLAnchorElement>('section[aria-label="Offer by utility cost"] a')?.href,
  })));
  expect(links.length > 0).toBe(true);
  for (const {id, href} of links) {
    const row = rows.find(item => item.id === id);
    const offer = row?.charging?.offerCase;
    if (!offer || !href) throw Error("A shortlist card has no reproducible offer.");
    const point = offer.tier === "lower-utility" ? offer.low : offer.central;
    if (!point) throw Error("A shortlisted utility budget is missing.");
    const targetCost = offer.ask != null && offer.offer != null && offer.offer < offer.ask ? offer.target : point.atAsk;
    const current = new URL(href);
    expect(current.pathname).toBe("/charging");
    expect(current.searchParams.get("site")).toBe(id);
    expect(current.searchParams.get("offer")).toBe("1");
    expect(current.searchParams.get("basis")).toBe(row?.charging?.utility ? "utility" : "screen");
    expect(current.searchParams.get("layoutKey")).toBe(offer.key);
    current.search = new URLSearchParams({site:id,basis:"offer",view:"explain"}).toString();
    for (const url of [href,current.href]) {
      await page.goto(url);
      const terms = page.getByRole("region",{name:"Purchase terms comparison"});
      await terms.waitFor();
      const heading = await terms.getByRole("heading").innerText();
      const costs = await terms.locator("dd").allTextContents();
      expect(heading.startsWith(offer.stalls+" stalls")).toBe(true);
      expect(costs[0]?.startsWith(amounts(point.atAsk,2)+"/charge")).toBe(true);
      expect(costs[1]?.startsWith(amounts(targetCost,2)+"/charge")).toBe(true);
      expect((await terms.innerText()).includes(amounts(point.upgrade)+" ")).toBe(true);
      if (row?.charging?.selected) {
        const detail = await page.getByRole("link",{name:/Open saved operating case/}).getAttribute("href");
        expect(!!detail && new URL(detail,page.url()).searchParams.get("case")===row.charging.selected).toBe(true);
      }
    }
  }
});

test("rank eligible sites by market and allocate a shared peak once", async ({page},info) => {
  const load={sessions:1200,peak:8,annualFixed:8400,variable:2};
  const network={pool:"weekday west",annualNeed:1200,peakNeed:8,avoided:12,years:4,rate:0,depot:12,base:load,downside:load,yearOne:25000};
  const merit={version:"site-merit/1",action:"Advance diligence",next:"Review the funded operating plan.",order:0,checkCost:null,checkDays:null,
    downsideGap:-3,downsideCeiling:50000,netValue:14400,servedPeak:8,network};
  const row={id:"PIPE-LAS-9997",city:"LAS",name:"West dispatch site",priority:"Verify a condition",instruction:"Verify the plan.",stage:"2 Financial screen",
    amount:null,section:"Ranked",mapped:true,financeVisible:true,readiness:"Local case",charging:{name:"Paid shifts",selected:"demo:1",merit,
      comparator:"local",screen:[],result:{siteCost:9,depot:12,earlyMin:20}}};
  const peer={...row,id:"PIPE-LAS-9998",name:"West alternative"};
  const incomplete={...row,id:"PIPE-LAS-9999",name:"Unmeasured bay",charging:{...row.charging,merit:{...merit,action:"Verify a condition",order:1,netValue:null,network:null,next:"Measure bay circulation."}}};
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{hasInputs:true,mismatches:0,rows:[peer,incomplete,row]}}));
  await page.goto("/selection-review?market=LAS");
  await expect(page.getByText("Measure bay circulation.")).toBeVisible();
  await page.getByLabel("Order",{exact:true}).selectOption("investment");
  await expect(page.getByText("1 of 3 active sites")).toBeVisible();
  await expect(page.getByRole("heading",{name:"West dispatch site"})).toBeVisible();
  await expect(page.getByText(/LAS #1.*14,400.*8 residual peak charges/)).toBeVisible();
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-investment-sequence.png",animations:"disabled"});
});

test("commercial diligence order, alternate routes and archived reviews", async ({page}, info) => {
  const primary = {route:"Operating acquisition", disposition:"Shortlist", rank:1, rationale:"The seller offered the operating premises.",
    next:"Measure the north aisle during peak use.", reviewedOn:"2026-01-01", owner:null, revisitOn:null, evidence:"https://example.org/record", offering:null};
  const review = {name:"Example operating site",primary,alternatives:[]};
  const hold = {...primary,route:"Offered acquisition",disposition:"Dropped",dropReason:"Tenant lease",rank:null,next:"Reopen on written parking rights."};
  const closed = {name:"Example leased site",primary:hold,alternatives:[{...hold,route:"Host agreement",disposition:"Conditional"}]};
  const row = {city:"LAS",mapped:false,stage:"Desk screen",priority:"Check space",section:"Operating",option:"Layout pending",geometry:"Walk the aisle",financeVisible:true};
  await page.route("**/api/data/selection-review",route=>route.fulfill({json:{mismatches:0,hasInputs:true,
    rows:[{...row,id:"PIPE-LAS-9002",name:closed.name,review:closed},{...row,id:"PIPE-LAS-9001",name:review.name,review}],
    filed:[{id:"PIPE-LAS-9003",city:"LAS",stage:"Dropped",review:{...closed,name:"Archived example"}}]}}));
  await page.goto("/selection-review?scope=PIPE-LAS-9002%7CPIPE-LAS-9001");
  await expect(page.locator(".space-review-results > li").first()).toContainText("Example operating site");
  await expect(page.getByText("Measure the north aisle during peak use.")).toBeVisible();
  await page.getByRole("button",{name:"Show all active sites"}).click();
  await page.getByLabel("Commercial decision").selectOption("Dropped");
  await expect(page.getByText("2 sites with a dropped opportunity")).toBeVisible();
  await page.getByLabel("Drop reason",{exact:true}).selectOption("No longer for sale");
  await expect(page.getByText("0 sites with a dropped opportunity")).toBeVisible();
  await page.getByLabel("Drop reason",{exact:true}).selectOption("Tenant lease");
  await expect(page.getByText("Drop reason · Tenant lease").first()).toBeVisible();
  await page.getByText("Decision evidence and alternative routes").first().click();
  await expect(page.getByRole("heading",{name:"Host agreement · Conditional"}).first()).toBeVisible();
  await expect(page.getByText("Outside the active pipeline (1)")).toBeVisible();
  await expect(page.getByRole("heading",{name:"Archived example"})).toBeVisible();
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await page.screenshot({path:"review-shots/"+info.project.name+"-dropped.png",animations:"disabled"});
  await page.getByLabel("Commercial decision").selectOption("Conditional");
  await expect(page.getByRole("heading",{name:"Conditional",exact:true}).first()).toBeVisible();
  await page.getByText("Route, charging and screening filters").click();
  await page.getByLabel("Transaction route").selectOption("Host agreement");
  await expect(page.getByText("1 of 2 active sites")).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-opportunities.png",animations:"disabled"});
});

test("shortlisted visit shows the charging decision and its parallel diligence work", async ({page}, info) => {
  const primary = {route:"Operating acquisition", disposition:"Shortlist", rank:1, rationale:"A bay might be freed.",
    next:"Measure the aisle.", reviewedOn:"2026-01-01", owner:"Reviewer (proposed)", revisitOn:"2026-01-12",
    evidence:"https://example.org/record", offering:null};
  const visitPlan = {decision:"Confirm access", reason:"Measure the service bay while the queue is active.",
    commercial:"Reconcile the operating receipts.", power:"Scope a utility discovery request.",
    beforeVisit:"Confirm access to the yard.", fieldwork:"Measure the turn with a queue present.",
    scenario:"Compare both footprints.", basis:"Illustrative network reference.", beforeLoi:"Verify rights and retained income."};
  const coverage = {reviewedOn:"2026-01-01", countyStatus:"Address matched", county:"The example parcel matches the street address.",
    countySource:"https://example.org/parcel", spaceStatus:"Candidate outline", space:"The marked yard needs a measured aisle.",
    layoutSource:"/space-review",financeStatus:"Price or rights needed",finance:"The sale scope is open.",next:"Confirm the demised area.",
    source:"https://example.org/record",cases:[{stalls:4,kind:"Illustrative threshold only",price:null,cash:0,base:null,downside:null,ceiling:-1,replicas:10}]};
  const row = {id:"PIPE-LAS-9001",city:"LAS",name:"Example service yard",stage:"Desk screen",mapped:false,
    priority:"Check space",section:"Operating",financeVisible:true,asking:"$120,000 · Example offer",pendingDrop:true,
    chargingSpace:{value:"0 spaces",basis:"Up to three with the shared aisle",count:0},
    review:{name:"Example service yard",shortlistConcern:"Check the shared aisle.",primary,alternatives:[],visitPlan,coverage},
    charging:{merit:{action:"Review for closure",next:"Review the original outdoor layout.",netValue:null},
      name:"Screen",result:{siteCost:null},screen:[],selected:null}};
  await page.route("**/api/data/selection-review",route=>route.fulfill({json:{rows:[row],hasInputs:true,mismatches:0}}));
  await page.goto("/selection-review?disposition=Shortlist");
  await expect(page.getByRole("heading",{name:"Acquisition shortlist"})).toBeVisible();
  await expect(page.getByRole("link",{name:/needing my approval/})).toHaveAttribute("href",/qapprove=1/);
  const detailsToggle = page.getByText("Site details",{exact:true});
  await expect(page.getByText("Site evidence and economics")).toBeHidden();
  await detailsToggle.click();
  await expect(page.getByText("Site evidence and economics")).toBeVisible();
  const overview = page.locator(".shortlist-figures");
  await expect(overview).toContainText("$120,000");
  await expect(overview).toContainText("Up to three with the shared aisle");
  await expect(page.getByText("Drop proposal awaiting approval.")).toBeVisible();
  const costLink = overview.getByRole("link");
  const dest = new URL(await costLink.getAttribute("href") || "", page.url());
  expect(dest.searchParams.get("returnTo")).toBe("/selection-review?disposition=Shortlist#PIPE-LAS-9001");
  await costLink.click();
  await page.getByRole("link",{name:"← Selection review"}).click();
  await expect(page).toHaveURL(/disposition=Shortlist#PIPE-LAS-9001$/);
  await expect(detailsToggle).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-acquisition-shortlist.png",animations:"disabled"});
  await page.getByRole("button",{name:"Filter shortlist"}).click();
  await expect(page.getByLabel("Commercial decision")).toBeVisible();
  await page.getByRole("button",{name:"Hide filters"}).click();
  if (!await page.locator(".shortlist-figures").isVisible()) await detailsToggle.click();
  await page.getByText("Parcel, space and charging evidence").click();
  await expect(page.getByText(coverage.county)).toBeVisible();
  await expect(page.getByText("No positive price")).toBeVisible();
  expect(await page.locator(".site-coverage").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await page.locator(".site-coverage").screenshot({path:"review-shots/"+info.project.name+"-site-evidence.png",animations:"disabled"});
  await page.getByText("Parcel, space and charging evidence").click();
  const card = page.locator(".visit-decision");
  await expect(card.getByText(visitPlan.reason)).toBeVisible();
  const evidence = page.getByText("Site evidence and economics");
  await evidence.click();
  const details = page.locator(".shortlist-evidence");
  await expect(details.getByRole("heading", {name:"Charging case · Screen"})).toBeVisible();
  await expect(details.getByText("Review for closure")).toBeVisible();
  await evidence.click();
  await expect(card.getByText(/Reviewer.*2026-01-12/)).toBeVisible();
  await card.getByText("Actions and offer conditions").click();
  await expect(card.getByText(visitPlan.power,{exact:false})).toBeVisible();
  await expect(card.getByText(visitPlan.beforeLoi,{exact:false})).toBeVisible();
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await card.screenshot({path:"review-shots/"+info.project.name+"-visit-decision.png",animations:"disabled"});
  await card.getByText("Test cash needed while waiting for power").click();
  await expect(card.getByRole("table")).toHaveCount(0);
  await card.getByLabel("Months from closing to power").fill("3");
  await card.getByLabel("Cash required at closing ($)",{exact:true}).fill("100");
  await card.getByLabel(/Monthly operating cash/).fill("-10");
  await card.getByLabel(/Monthly financing/).fill("10");
  await expect(card.getByRole("row",{name:/month 9/})).toContainText("$280");
  await card.getByLabel(/Monthly operating cash/).fill("20");
  await expect(card.getByRole("row",{name:/month 15/})).toContainText("$100");
});

test("scan acquisition costs in base order and open the qualifying layout", async ({page},info) => {
  const names=["Example West Garage","Example North Yard","Example Corner Wash","Example Auto Plaza","Example Lake Repair","Example Orchard Bays"];
  const rows=names.map((name,index)=>{
    const id="PIPE-LAS-"+(9200+index);
    const primary={route:"Site lead",disposition:"Shortlist",rank:null,next:"Validate access to the yard.",rationale:"The lowest drawn layout reaches depot parity."};
    const layout={stalls:25-index,mixId:"example-yard-"+index,condition:"Parking and converted yard",system:true,
      base:{perCharge:11+index,upgrade:1000000,sessions:10000},downside:{perCharge:12+index,upgrade:1500000},
      ledger:{terms:"purchase",proxy:18,validation:index===1?"Confirm the offered legal parcel.":undefined}};
    return {id,city:"LAS",stage:"Financial screen",name,hasRecord:true,financeVisible:true,pipelineTrack:"charging",
      review:{name,primary,alternatives:[]},chargingSpace:{count:layout.stalls,value:layout.stalls+" spaces",basis:layout.condition},
      charging:{preliminary:{layouts:[layout]},merit:{},result:{},screen:[]}};
  });
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{hasInputs:true,mismatches:0,rows:[...rows].reverse()}}));
  await page.goto("/selection-review?disposition=Shortlist");
  const cards=page.locator(".shortlist-card");
  await expect(cards).toHaveCount(names.length);
  await expect(cards.getByRole("heading",{level:2})).toHaveText(names);
  const first=cards.first();
  await expect(first).toContainText("Base · $1M utility");
  await expect(first).toContainText("Higher utility · $1.5M");
  await expect(first.getByRole("link",{name:"$11.00"})).toHaveAttribute("href",/layout=example-yard-0/);
  await expect(first.getByText("Validate access to the yard.",{exact:false})).toBeHidden();
  expect((await first.boundingBox())!.height).toBeLessThan(info.project.name==="mobile"?150:100);
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-acquisition-scan.png",animations:"disabled"});
});

test("compare asking prices and offers across utility budgets", async ({page}, info) => {
  const ask = 2_000_000;
  const sites = [
    {name:"Parkside Service Center", tier:"at-ask", central:18, offer:ask},
    {name:"Juniper Motor Works", tier:"negotiated", central:22.4, offer:1_400_000},
    {name:"Alder Street Garage", tier:"lower-utility", central:21, offer:ask},
    {name:"Spruce Auto Repair", tier:"lower-utility", central:23.6, offer:1_600_000},
  ] as const;
  const rows = sites.map(({name,tier,central,offer},index)=>{
    const point=(upgrade:number,atAsk:number)=>({upgrade,atAsk,ceiling:Math.round(ask+(20-atAsk)*250_000)});
    const offerCase:import("../lib/charging/acquisitionOffer").AcquisitionOfferCase = {
      tier, key:"1", stalls:8, condition:"Eight bays along the service drive", ask,
      modeledPrice:ask, priceBasis:"Current property asking price", offer, discount:(ask-offer)/ask,
      target:20, utilityBasis:"Small-service estimate", central:point(1_000_000,central),
      low:point(500_000,central-2), high:point(1_500_000,central+2),
    };
    return {id:"PIPE-PHX-"+(9400+index), city:"PHX", stage:"Financial screen", name,
      hasRecord:true,financeVisible:true,pipelineTrack:"charging",
      pendingDrop:index===1,
      review:{name,shortlistConcern:index===1 ? "Confirm the service drive is wide enough." : undefined,primary:{route:"Operating acquisition",disposition:"Shortlist",rank:null,
        next:"Check the service entrance.",rationale:"Confirm the available parking row."},alternatives:[]},
      charging:{offerCase,sourceRevision:"synthetic-shortlist",screen:[],result:{},merit:{},
        utility:{key:"0",stalls:4,qualifying:tier==="at-ask"?4:0,price:central+6,central:1_000_000,high:1_500_000,highPrice:central+8}},
    };
  });
  await page.route("**/api/data/selection-review",route=>route.fulfill({json:{hasInputs:true,mismatches:0,rows:[...rows].reverse()}}));
  await page.goto("/selection-review?disposition=Shortlist");
  const cards=page.locator("article.shortlist-card");
  await expect(cards).toHaveCount(4);
  const calculation=page.getByText("How we calculate the offer",{exact:true});
  await calculation.click();
  await expect(page.getByText(/Each utility estimate uses the same layout, stall count and operating assumptions/)).toBeVisible();
  await expect(page.getByText(/both exclude electricity and utility demand charges/)).toBeVisible();
  await calculation.click();
  await expect(cards.first()).toHaveAccessibleName(sites[0].name);
  await expect(cards.nth(1)).toHaveAccessibleName(sites[1].name);
  const negotiated=page.getByRole("article",{name:sites[1].name});
  await expect(page.getByText("4 shortlisted (1 conditional) · 4 active pipeline sites")).toBeVisible();
  await expect(negotiated.getByText("Conditional shortlist",{exact:true})).toBeVisible();
  await expect(negotiated.getByText(/Confirm the service drive is wide enough/).first()).toBeVisible();
  await expect(negotiated.getByRole("link",{name:"Review concern"})).toHaveAttribute("href",/panel=discussion/);
  const summary=negotiated.locator("header");
  await expect(summary).toContainText("Needs a price cut");
  await expect(summary).toContainText("30% below ask");
  await expect(summary).toContainText("$1.4M");
  await expect(summary).toContainText("$2M");
  await expect(summary.getByText("$22.40",{exact:true})).toBeVisible();
  const lower=page.getByRole("article",{name:sites[3].name});
  await expect(lower.locator("header")).toContainText("Needs a lower upgrade cost");
  await expect(lower.locator("header")).toContainText("20% below ask");
  await expect(lower.locator("header")).toContainText("$1.6M");
  await expect(lower.locator("header")).toContainText("Low · $500K upgrade");
  await expect(lower.locator("header").getByText("$21.60",{exact:true})).toBeVisible();
  const utilityOnly=page.getByRole("article",{name:sites[2].name}).locator("header");
  await expect(utilityOnly).toContainText("Needs a lower upgrade cost");
  await expect(utilityOnly).not.toContainText("below ask");
  expect(await cards.evaluateAll(nodes=>nodes.every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await page.addStyleTag({content:"nextjs-portal { display:none !important; }"});
  await page.locator("main").screenshot({path:"review-shots/"+info.project.name+"-asking-and-offers.png",animations:"disabled"});
  await lower.getByText("Site details",{exact:true}).click();
  const comparison=lower.getByRole("region",{name:"Offer by utility cost"});
  await expect(comparison.getByRole("row",{name:/Low/})).toContainText("$1,600,000");
  await expect(comparison.getByRole("row",{name:/Central/})).toContainText("$1,100,000");
  await expect(comparison.getByRole("row",{name:/High/})).toContainText("$600,000");
  const href=await comparison.getByRole("link",{name:"Test price and upgrade cost"}).getAttribute("href");
  const params=new URL(href!,page.url()).searchParams;
  expect(params.get("basis")).toBe("utility");
  expect(params.get("layoutKey")).toBe("1");
  expect(params.get("offer")).toBe("1");
  expect(params.get("offerSource")).toBe("synthetic-shortlist");
  expect(params.get("utilityRates")).toBe("utility-planning/1");
  // The four-stall default and the eight-stall offer must open different layouts.
  const selected=rows[3];
  const layouts=[{stalls:4,condition:"Four spaces at the entrance",cost:27},
    {stalls:8,condition:selected.charging.offerCase.condition,cost:sites[3].central}].map(({stalls,condition,cost},i)=>({
    stalls,condition,mixId:"parking-"+i,base:{perCharge:cost,upgrade:1_000_000,annualCost:cost*25_000,sessions:25_000},
    ledger:{terms:"purchase",proxy:20,priceBasis:"Current property asking price",inputs:{price:ask,years:10,rate:0,tax:0,closing:0}},
  }));
  const site={deal_id:selected.id,name:selected.name,kind:"pipeline",asking_price:ask,
    charging:{...selected.charging,preliminary:{layouts},grid:{power:{street:[],service:[],load:[],distances:[]},
      spare:null,frontage:null,nearby:null,conflict:false}}};
  await page.route("**/api/actions/charging?site="+selected.id,r=>r.fulfill({
    json:{site,source:"synthetic-shortlist",utilitySource:"a".repeat(24),history:[],screens:[],canWrite:false},
  }));
  await comparison.getByRole("link",{name:"Test price and upgrade cost"}).click();
  const panel=page.getByRole("region",{name:"Charging layout comparison"});
  const comparedTerms=panel.getByRole("region",{name:"Purchase terms comparison"});
  await expect(comparedTerms).toContainText("At asking price$21.60/charge");
  await expect(comparedTerms).toContainText("At modeled offer$20.00/charge");
  await expect(comparedTerms).toContainText("$500,000 lower utility budget");
  await expect(panel).not.toContainText("No drawn layout meets depot cost");
  await page.addStyleTag({content:"nextjs-portal { display:none !important; }"});
  await page.screenshot({path:"review-shots/"+info.project.name+"-shortlist-calculation.png",animations:"disabled"});
  const trial=panel.locator(".utility-offer-trial");
  await expect(trial).toContainText("8 stalls");
  const price=trial.getByLabel("Trial purchase price ($)",{exact:true});
  const upgrade=trial.getByLabel("Trial utility upgrade ($)",{exact:true});
  await expect(price).toBeVisible();
  await expect(price).toHaveValue("1600000");
  await expect(trial.locator(".utility-ledger > div").filter({hasText:"Highest utility spend"})).toContainText("$500,000");
  await expect(upgrade).toHaveValue("500000");
  const trialCost=trial.locator(".utility-ledger > div").filter({hasText:"Cost per charge at these terms"});
  await expect(trialCost).toContainText("$20.00");
  await price.fill("1500000");
  await expect(trialCost).toContainText("$19.60");
  await expect(trial.locator(".utility-ledger > div").filter({hasText:"Highest utility spend"})).toContainText("$600,000");
  await upgrade.fill("600000");
  await expect(trialCost).toContainText("$20.00");
  await trial.screenshot({path:"review-shots/"+info.project.name+"-offer-utility-trial.png",animations:"disabled"});
  await page.goto("/charging?site="+selected.id+"&basis=offer");
  await expect(comparedTerms).toContainText("At modeled offer$20.00/charge");
  await expect(comparedTerms).toContainText("$500,000 lower utility budget");
  await page.route("**/api/actions/charging?site="+selected.id,r=>r.fulfill({json:{
    site:{...site,charging:{...site.charging,offerCase:undefined}},source:"updated",history:[],canWrite:false,
  }}));
  await page.reload();
  await expect(page.getByRole("status")).toContainText("no qualifying acquisition offer");
});

test("selection and shortlist carry the reviewed count, priced alternatives and area check", async ({page})=>{
  const id = "PIPE-PHX-9907";
  const check = "Confirm peak-hour access to the shared aisle.";
  const fit = {count:12,value:"12 spaces",basis:"Earlier layout",
    groundFit:{status:"conditional",low:4,high:7,checks:[check]}};
  const row = {id,city:"PHX",name:"Example wash court",stage:"Desk screen",mapped:true,section:"Operating",
    readiness:"Screened",priority:"Review space",financeVisible:true,assessed:true,option:"Earlier outline",
    geometry:"Earlier envelope",chargingSpace:fit,review:{name:"Example wash court",alternatives:[],
      primary:{route:"Operating acquisition",disposition:"Shortlist",rank:1,next:"Measure the access.",rationale:"Unused side court."}},
    charging:{name:"Example case",merit:{action:"Investigate",next:"Measure the access."},result:{siteCost:null},screen:[],
      groundPrices:{supported:{stalls:4,central:18,higher:20,condition:"Side court"},
        conditional:{stalls:7,central:12,higher:14,condition:"Shared aisle"}}}};
  await page.route("**/api/data/selection-review",route=>route.fulfill({json:{rows:[row],mismatches:0,hasInputs:true}}));
  await page.goto("/selection-review");
  const tile=page.locator("li").filter({has:page.getByRole("heading",{name:row.name})});
  await expect(tile.getByRole("link",{name:"4 supported · up to 7 conditional"})).toHaveAttribute("href",/space-review\?site=PIPE-PHX-9907/);
  await expect(tile.getByText(check,{exact:true})).toBeVisible();
  await expect(tile.getByLabel("Cost per charge by space evidence")).toContainText("Conditional · 7 stalls $12.00/charge");
  await page.goto("/selection-review?disposition=Shortlist");
  const card = page.getByRole("article",{name:row.name});
  await expect(card.getByRole("link",{name:"4 supported · up to 7 conditional"})).toBeVisible();
  await card.getByText("Site details",{exact:true}).click();
  await expect(card.getByLabel("Cost per charge by space evidence")).toContainText("Supported · 4 stalls $18.00/charge");
  expect(await page.locator("main").evaluate(el=>el.scrollWidth <= el.clientWidth+1)).toBe(true);
});

test("Pipeline expansion review paginates the active pool and shows why a cost is withheld",async ({page})=>{
  const first="PIPE-LAS-9999", second="PIPE-PHX-9998";
  const baseline={status:"reviewed",reference:{basis:"Current screening drawing",name:"Example court",mix:"example-mix",stalls:4},
    tested:12,limited:false,checks:[],branches:[],filedAlternatives:[]};
  const changed={scope:"Bay conversion",baseMix:"example-mix",baseName:"Example court",baseStalls:4,stalls:6,delta:2,
    ids:["test-row"],changes:[{area:"Test service bay",from:0,to:2}],condition:"Confirm release of the bay.",
    rights:"Right to release the bay is pending.",cost:{status:"withheld",base:null,high:null,requiredKw:1020,referenceKw:680,
      assumptions:[],reason:"Price the operator's displaced income."},snapshot:"example-snapshot",href:"/?spaceSite="+first+"&spaces=1"};
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{rows:[],hasInputs:true,mismatches:0}}));
  const larger={mix:"filed-example",name:"Example long parking row",scope:"Retained operations",stalls:8,delta:4,
    parts:[{area:"North row",stalls:8}],condition:"Confirm customer access.",rights:"Access unconfirmed.",
    cost:{base:null,high:null,reason:"Review the purchase and utility terms."},href:"/?spaces=1&spaceSite="+second+"&mix=filed-example"};
  const cursors:string[]=[];
  await page.route("**/api/data/space-options?*view=expansion*",r=>{
    const cursor=new URL(r.request().url()).searchParams.get("after")||"";
    cursors.push(cursor);
    return r.fulfill({json:{rows:cursor
      ? [{...baseline,site:second,market:"PHX",name:"Example parking court",filedAlternatives:[larger]}]
      : [{...baseline,site:first,market:"LAS",name:"Example bay",branches:[changed]}],total:2,next:cursor?null:first}});
  });
  await page.goto("/selection-review?view=expansion");
  const region=page.getByRole("region",{name:"Pipeline expansion results"});
  await expect(region).toContainText("2 of 2 sites");
  expect([...new Set(cursors)]).toEqual(["",first]);
  await region.getByText("Example parking court",{exact:true}).click();
  const existing=region.getByRole("region",{name:"Larger existing drawings"});
  await expect(existing.getByRole("heading",{name:/8 conditional stalls.*\+4 vs current drawing/})).toBeVisible();
  await expect(existing.getByRole("link",{name:"Open existing drawing"})).toHaveAttribute("href",larger.href);
  await region.getByText("Example bay",{exact:true}).click();
  await expect(region).toContainText(changed.cost.reason);
  await expect(region.getByRole("heading",{name:/6 conditional stalls/})).toBeVisible();
  expect(await region.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
});
