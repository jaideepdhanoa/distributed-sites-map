import { expect, test } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import type { FieldVisit, FieldVisitCase } from "../lib/selection/fieldVisit";
import type { OpportunitySite } from "../lib/selection/opportunity";
import type { SelectionRow } from "../lib/selection/screen";

const sheet = "https://docs.google.com/spreadsheets/d/example/edit#gid=9";
const sampleAsk = 800_000;
const scenario:FieldVisitCase = {
  sourceUrl:sheet+"&range=A12", caseKey:"e".repeat(20), kind:"Rear parking", stalls:6, area:"Rear apron", base:17, higher:19,
  askingPrice:sampleAsk, price:750000, priceScope:"Whole property", baseUtility:100000, higherUtility:200000, power:250,
  retainedCash:50000, displacedIncome:"Unquoted", conversionWorks:"Unquoted", baseCeiling:810000, higherCeiling:null,
  utilityCeiling:null, baseGap:0, higherGap:11000, worksHeadroom:null, chargesPerYear:18000, condition:"Secure access rights",
  question:"Measure the drive aisle",trigger:"Obtain a utility quote",sourceLabels:{higherCeiling:"None"}};
const field:FieldVisit={sourceUrl:sheet+"&range=A3",sourceRow:3,name:"Example wash", market:"Phoenix",priority:"Inside service area",decision:"Visit",
  preferredDate:"2026-12-10",confirmedDate:null,bookingStatus:"Ready to arrange",bookingCondition:"Operator has offered access",note:null,
  askingPrice:sampleAsk,stalls:6,base:17,higher:19,economics:null,layout:"Six planned stalls",question:"Measure the drive aisle",
  askingBasis:null,assumptions:null,area:null,cases:[scenario]};
const review:OpportunitySite={name:"Example wash",primary:{route:"Offered acquisition",disposition:"Investigate",rank:null,rationale:"Fit unresolved",
  next:"Request a usable plan", reviewedOn:"2026-12-01",owner:"Field coordinator",revisitOn:null,evidence:sheet,offering:null},alternatives:[],
  visitPlan:{decision:"Request input before travel",reason:"Check the access path",commercial:"Confirm operating income",power:"Request the utility quote",
    beforeVisit:"Confirm ingress",fieldwork:"Walk the parcel",scenario:"Rear parking remains available",beforeLoi:"Document site control",basis:"Site register"}};
const row:SelectionRow={id:"PIPE-TST-9931",city:"PHX",name:review.name,mapped:true,stage:"Review",mirrorStage:"Review",geometry:"Unmeasured",
  section:"Diligence",amount:null,financeVisible:true,priority:"Test conversion",instruction:"Assess ingress",readiness:"Review",option:"Conversion",assessed:true,
  evidenceDate:"",quickLube:false,review,fieldVisit:field,visitHold:"The offering was withdrawn",visitContact:"Example broker"};

test("separate visit decisions and worksheet cases survive filtering and site navigation",async({page},info)=>{
  await page.route("**/api/data/selection-review",r=>r.fulfill({json:{
    rows:[row,{...row,id:"PIPE-TWO-9932",city:"LAS",name:"Example yard",review:{...review,name:"Example yard"},fieldVisit:undefined,visitHold:undefined}],
    mismatches:0,hasInputs:true,fieldVisitSource:{url:sheet,revision:"a".repeat(64),modifiedAt:"2026-12-04T21:00:00Z"},
  }}));
  await page.goto("/selection-review?disposition=Shortlist");
  await expect(page.getByRole("heading",{name:"Acquisition shortlist"})).toBeVisible();
  await page.getByRole("link",{name:"Visit shortlist",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Visit shortlist"})).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(1);
  const card=page.getByRole("article",{name:"Example wash"});
  await expect(card.getByText("On hold",{exact:true})).toBeVisible();
  await expect(card.getByText(/The offering was withdrawn/)).toBeVisible();
  await expect(card.getByText(/The app applies the booking check above/)).toBeVisible();
  await expect(card.getByText("2026-12-10",{exact:true})).toBeVisible();
  await expect(card.getByText("Unconfirmed",{exact:true})).toBeVisible();
  await expect(card.getByRole("link",{name:"Site record and contacts"})).toHaveAttribute("href",/site=PIPE-TST-9931/);
  await card.getByText("Worksheet assumptions and layouts (1)").click();
  await expect(card.getByText("$810,000 / None",{exact:true})).toBeVisible();
  await expect(card.getByText("$0 / $11,000",{exact:true})).toBeVisible();
  await expect(card.getByRole("link",{name:"Open worksheet case"})).toHaveAttribute("href",scenario.sourceUrl);
  expect(await page.locator("main").evaluate(el=>el.scrollWidth<=el.clientWidth)).toBeTruthy();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-visit-shortlist.png",animations:"disabled"});
  await page.getByLabel("Visit list").selectOption("plans");
  await page.getByLabel("Booking readiness").selectOption("Evidence needed first");
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("heading",{name:"Example yard"})).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Booking readiness")).toHaveValue("Evidence needed first");
  await page.getByRole("link",{name:"Acquisition shortlist",exact:true}).click();
  await expect(page.getByRole("heading",{name:"Acquisition shortlist"})).toBeVisible();
  await expect(page.getByRole("heading",{name:"Example wash"})).toHaveCount(0);
});

test("released shared visit cards show the published source and matching case links", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Requires the released application.");
  test.setTimeout(27 * 60_000);
  await expect.poll(async () => {
    const response = await page.request.get("/api/data/selection-review");
    return response.ok() && Boolean((await response.json()).fieldVisitSource?.revision);
  }, {timeout:25 * 60_000, intervals:[15_000, 30_000, 60_000]}).toBe(true);
  const pending = page.waitForResponse(response => new URL(response.url()).pathname === "/api/data/selection-review");
  await page.goto("/selection-review?view=visits");
  const result = await (await pending).json();
  const visits = new Map<string, FieldVisit>(Object.entries(result.unmatchedFieldVisits ?? {}));
  for (const row of [...result.rows, ...(result.filed ?? [])]) {
    const visit = row.fieldVisit ?? row.review?.fieldVisit;
    if (visit) visits.set(row.id, visit);
  }
  await expect(page.getByRole("heading", {name:"Visit shortlist",exact:true})).toBeVisible();
  await expect(page.getByRole("link", {name:"Open shared field sheet"})).toHaveAttribute("href", result.fieldVisitSource.url);
  await expect(page.getByRole("article")).toHaveCount(visits.size);
  for (const [id, visit] of visits) {
    const card = page.locator("li").filter({has:page.locator('[id="name-'+id+'"]')});
    await expect(card.getByRole("link", {name:"Open worksheet row"})).toHaveAttribute("href", visit.sourceUrl);
    await card.getByText("Worksheet assumptions and layouts ("+visit.cases.length+")", {exact:true}).click();
    const links = card.getByRole("link", {name:"Open worksheet case"});
    expect(await links.evaluateAll(items => items.map(item => item.getAttribute("href")))).toEqual(visit.cases.map(item => item.sourceUrl));
  }
});
