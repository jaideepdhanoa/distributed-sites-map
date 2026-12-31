import { mkdir } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const site = "PIPE-PHX-9999";
const area = "Service apron";
const record = {id:site, city:"PHX", name:"Illustrative service site", mapped:false, stage:"Screening", cohort:"active",
  focus:"Test a conversion", baseline:"Unconfirmed", options:["outdoor"], kinds:["Working apron"], finding:area, next:"Walk the approach."};
const zone = {kind:"apron",label:area,points:[[10,20],[60,20],[60,60],[10,60]],approaches:[{edge:0,id:"Shared service entry"}]};
const row = {status:"reviewed", summary:"Parcel drawing", recorded:null, baseline:"unconfirmed", segment:"Service", cohort:"active", revision:"abcdef012345", zones:[zone],
  image:{id:"1234567890abcdef",src:"/test-ground-aerial",source:"Synthetic drawing",date:"2026-01-01",width:400,height:260,bounds:[-100,40,-99.998,39.998]},
  groundReview:{photos:[{src:"/api/data/photos/0123456789abcdef0102.jpg", role:"access_spare",source:"site_visit",date:"2026-01-02",permission:"team_owned"}],
    findings:[{area,observation:"Check the turning clearance behind the door.",effect:"candidate",photo:"/api/data/photos/0123456789abcdef0102.jpg"},
      {area:"Other side of building",observation:"Find the return lane on the plan.",effect:"unlocated",photo:"/api/data/photos/0123456789abcdef0102.jpg"}]}};

async function setup(page: Page, assessed: boolean, contributor: boolean, automatedGroundReview?: unknown, browserGroundReview?: unknown) {
  const notes: {id: string; targetId: string; body: string; deleted: boolean}[] = [];
  await page.route("**/test-ground-aerial", route => route.fulfill({contentType:"image/svg+xml", body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="400" height="260" fill="gray"/></svg>'}));
  await page.route("**/api/data/space-options?*", route => {
    const view = new URL(route.request().url()).searchParams.get("view");
    if (view === "portfolio") return route.fulfill({json:{rows:[record]}});
    if (view === "frontage") return route.fulfill({json:assessed
      ? {status:"available",url:"https://www.google.com/maps/@?api=1&map_action=pano&pano=example&viewpoint=39.997,-100",captured:"2026-01",label:"Provider panorama"}
      : {status:"lookup",url:"https://www.google.com/maps/search/?api=1&query=39,-100",captured:null,label:"Parcel coordinates"}});
    return route.fulfill({json:{assessment: assessed ? {row,reviewedOn:"2026-01-04"} : null, automatedGroundReview, browserGroundReview,
      screenCoverage:{basis:assessed ? "parcel-aerial" : "pending",areas:assessed ? 1 : 0,areasWithEvidence:0,
        questions:[{area:"Side and rear ground",check:"Walk the land behind the building."}]}}});
  });
  await page.route("**/api/actions/status",r=>r.fulfill({json:{enabled:true,actionRole:contributor ? "contributor" : "viewer",username:"test"}}));
  await page.route("**/api/actions/notes*", r => {
    if (r.request().method() === "POST") {
      const {targetId,body} = r.request().postDataJSON();
      const note = {id:"test-note-" + notes.length,targetId,body,deleted:false};
      notes.push(note);
      return r.fulfill({json:{note}});
    }
    const view = new URL(r.request().url()).searchParams.get("view");
    if (view === "ground-observations") return r.fulfill({json:{observations:notes.map(n => JSON.parse(n.body.slice(n.body.indexOf("\n")+1)))}});
    return r.fulfill({json:{notes}});
  });
  await page.goto("/space-review?" + new URLSearchParams({site,panel:"space-options"}));
  return {panel:page.getByRole("region",{name:"Ground review",exact:true}), notes};
}

test("area and shared approach stay traceable from aerial to frontage and source photo", async ({page}, info) => {
  const {panel} = await setup(page,true,false);
  await expect(panel).toContainText("Capture date · 2026-01");
  await panel.getByLabel("Area or approach").selectOption("0");
  await expect(panel.locator("svg text").filter({hasText:"Edge 1"})).toBeVisible();
  await expect(panel.getByRole("link",{name:"Open Street View"})).toHaveAttribute("href", /pano=example.*heading=\d+/);
  await expect(panel).toContainText("Photo candidate · Service apron");
  await expect(panel.getByRole("heading",{name:"Ground review · Service apron"})).toBeVisible();
  await expect(panel).not.toContainText("Verified ·");
  await expect(panel).toContainText("Ground evidence covers 0 of 1 drawn area");
  await panel.getByText("Other areas and approaches to check",{exact:true}).click();
  await expect(panel).toContainText("Walk the land behind the building.");
  await mkdir("review-shots",{recursive:true});
  await panel.screenshot({path:"review-shots/" + info.project.name + "-ground-review.png",animations:"disabled"});
  await panel.getByText("Photo leads to locate (1)",{exact:true}).click();
  await expect(panel).toContainText("Find the return lane on the plan.");
  await expect(panel.getByRole("button",{name:"Record ground observation"})).toHaveCount(0);
});

test("looked-up frontage cannot promote a prospect; an overlooked area survives a reload", async ({page}) => {
  const {panel,notes} = await setup(page,false,true);
  await expect(panel).toContainText("Location lookup only");
  await expect(panel.getByRole("link",{name:"Open Street View"})).toHaveCount(0);
  await panel.getByRole("button",{name:"Record an overlooked area"}).click();
  await panel.getByLabel("Area or landmark").fill("West apron");
  await panel.getByLabel("Source date").fill("2026-01-04");
  await panel.getByLabel("Source reference").fill("Field visit log A");
  await panel.getByLabel("What did the source establish?").fill("Trace the apron behind the service door.");
  await panel.getByRole("button",{name:"Save observation"}).click();
  await expect(panel).toContainText("Observation saved.");
  expect(notes).toHaveLength(1);
  expect(notes[0].body).toContain('"revision":"unassessed"');
  await page.reload();
  await panel.getByText("Areas to locate on the parcel (1)",{exact:true}).click();
  await expect(panel).toContainText("West apron");
  await expect(panel).toContainText("Field visit log A");
});

test("a permitted operator source ties a shared drive to the selected edge", async ({page}) => {
  const {panel,notes} = await setup(page,true,true);
  await panel.getByLabel("Area or approach").selectOption("0");
  await panel.getByRole("button",{name:"Record ground observation"}).click();
  await panel.getByLabel("Source type").selectOption("operator");
  await panel.getByLabel("Evidence permission").selectOption("permitted");
  await panel.getByLabel("Source date").fill("2026-01-04");
  await panel.getByLabel("Source reference").fill("Operator interview A");
  await panel.getByLabel("Finding",{exact:true}).selectOption("supports");
  await panel.getByLabel("What did the source establish?").fill("The same driveway serves both areas.");
  await panel.getByText("Stalls, access and operating conditions",{exact:true}).click();
  await panel.getByLabel("Access and turning").selectOption("confirmed");
  await panel.getByLabel("Access finding applies to edge 1").check();
  await panel.getByLabel("Vehicle approach").fill("North service drive");
  await panel.getByLabel("Hours covered by the source").fill("weekdays 08:00–17:00");
  await panel.getByRole("button",{name:"Save observation"}).click();
  await expect(panel).toContainText("Observation saved.");
  const submitted = JSON.parse(notes[0].body.slice(notes[0].body.indexOf("\n")+1));
  expect(submitted).toMatchObject({area,edge:0,approach:"North service drive",access:"confirmed",period:"weekdays 08:00–17:00"});
  expect(submitted.footprint).toBeTruthy();
});

test("the signed-in portfolio discloses the coverage of all records", async ({page}) => {
  await page.route("**/api/data/space-options?view=photo-screening",route=>route.fulfill({json:{automaticScreening:{records:1,reviewed:1,waiting:0,noSource:0,unconfigured:0,unavailable:0,sampleReviewedId:site}}}));
  await page.route("**/api/data/space-options?view=portfolio",route=>route.fulfill({json:{
    rows:[record],observationsAvailable:true,draftsAvailable:true,coverage:{eligibleSource:1,withEligibleGroundImages:1},
    groundInventory:{records:{pipeline:1,universe:0,supported:0,conditional:1,held:0,awaitingEvidence:0},
      screening:{drawnAreas:3,areasWithEvidence:2,parcelAerialOnly:0,planOnly:0,awaitingPlanOrSource:0}}
  }}));
  await page.goto("/space-review");
  await page.getByText("Evidence coverage across all records",{exact:true}).click();
  await expect(page.getByRole("link",{name:"Open a completed review"})).toHaveAttribute("href",new RegExp(site));
  await expect(page.getByText("2 of 3 drawn areas have ground evidence.",{exact:true})).toBeVisible();
});

test("an automatic photo review is readable before any aerial is filed", async ({page}) => {
  await setup(page, false, false, {status:"reviewed", model:"OpenAI", reviewedAt:"2026-01-06", findings:[{
    area:"Side apron", observation:"The image shows a driveway in front of the service doors.", effect:"constraint",
    nextCheck:"Measure the entrance width before placing a row.", sourceUrl:"https://example.org/photo",
    date:"2026-01-02", attribution:"Illustrative field photo"
  }]});
  const review = page.getByRole("region", {name:"Photo review"});
  await expect(review).toContainText("Operating constraint");
  await expect(review).toContainText("The image shows a driveway");
  await expect(review).toContainText("2026-01-02");
  await expect(review.getByRole("link", {name:"Source photo"})).toHaveAttribute("href", "https://example.org/photo");
  await expect(page.getByText("No aerial assessment on file.", {exact:false})).toBeVisible();
});

test("shortlist and portfolio show what the photos change and what still needs checking", async ({page}) => {
  const source = {date:"2026-02-03", attribution:"Example contributor", sourceUrl:"https://example.org/frame",
    licenseUrl:"https://creativecommons.org/licenses/by-sa/4.0/"};
  const candidate = {...source, area:"Side apron", observation:"Striping continues past the building.",
    effect:"candidate", nextCheck:"Measure usable depth and confirm control of the apron.", anchored:false};
  const constraint = {...source, area:"Service entrance", observation:"Vehicles queue across the proposed entrance.",
    effect:"constraint", nextCheck:"Check turning clearance with the queue occupied.", anchored:true, landmark:"The same twin bay doors face the driveway on the parcel aerial."};
  const photoChecks = [candidate, constraint];
  const groundFit = {status:"conditional", low:4, high:5, checks:["Keep the access aisle clear."]};
  const option = {route:"Operating acquisition", disposition:"Shortlist", rationale:"Examine operating fit.",
    next:"Confirm operating hours.", rank:1, owner:null, offering:null, evidence:"https://example.org/offer", reviewedOn:"2026-02-04"};
  await page.route("**/api/data/selection-review", r=>r.fulfill({json:{rows:[{...record,
    chargingSpace:{value:"4 stalls", count:4, basis:"Measured layout", groundFit, photoChecks},
    financeVisible:false, review:{name:record.name, primary:option, alternatives:[]}}], mismatches:0, hasInputs:false}}));
  await page.route("**/api/data/space-options?view=portfolio", r=>r.fulfill({json:{rows:[{...record,groundFit,photoChecks}]}}));

  for (const path of ["/selection-review?disposition=Shortlist", "/space-review"]) {
    await page.goto(path);
    const siteRow = page.locator("li").filter({has:page.getByRole("heading",{name:record.name})});
    await expect(siteRow.getByText("4 supported · up to 5 conditional", {exact:true})).toBeVisible();
    const findings = siteRow.getByRole("group", {name:"Photo findings on spare space"});
    await expect(findings.getByText("Operating constraint · Service entrance")).toBeVisible();
    await expect(findings.getByText(constraint.nextCheck, {exact:false})).toBeVisible();
    await expect(findings.getByText(constraint.landmark, {exact:false})).toBeVisible();
    await expect(findings.getByRole("link",{name:"Source photo"})).toHaveAttribute("href", source.sourceUrl);
    await expect(findings.getByText(source.date, {exact:true}).first()).toBeVisible();
    await findings.getByText("1 more photo finding", {exact:true}).click();
    await expect(findings.getByText("Possible spare area · Side apron")).toBeVisible();
    await expect(findings.getByText(candidate.nextCheck, {exact:false})).toBeVisible();
    await expect(findings.getByText("Map location unconfirmed", {exact:false})).toBeVisible();
    expect(await findings.evaluate(el=>el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }
});

test("review dates, historical views and missing angles survive an unavailable aerial", async ({page}) => {
  const sourceUrl = "https://www.google.com/maps/@?api=1&map_action=pano&pano=example";
  const views = [
    {angle:"entrance",label:"Entrance and gate",status:"historical",newestCapture:"2018-07",sourceUrl,nextCheck:"Recheck the gate today."},
    {angle:"tow-loading",label:"Tow and loading access",status:"missing",newestCapture:null,sourceUrl:null,nextCheck:"Trace the rear turn."},
  ];
  await setup(page,false,false,{
    status:"waiting",findings:[],viewerUrl:sourceUrl,
    tracking:{available:true,record:{status:"queued",overdue:true,queuedAt:"2026-11-01",reviewedAt:"2026-09-12"}},
    angles:{views,nextView:views[0],frames:1},
    browserAngleChecks:[
      {angle:"entrance",label:"Entrance and gate",state:"searched",attempt:{angle:"entrance",checkedAt:"2026-09-12T12:34:00Z",
        outcome:"no-newer-imagery",searchedFrom:"North entry and west corner.",nextCheck:"Request a newer gate photo."}},
      {angle:"tow-loading",label:"Tow and loading access",state:"untried",attempt:null},
    ],
  },{
    status:"inspected",reviewedAt:"2026-09-12",note:"The camera sees the front gate.",
    followUpAttempts:[{checkedAt:"2026-11-02T12:34:00Z",status:"viewer-unavailable",note:"The rear camera failed to render."}],
    views:[{area:"Front gate",observation:"The gate faces the street.",nextCheck:"Recheck the gate today.",
      viewpoint:"From the public street",heading:55,captureDate:"2018-07",sourceUrl}],
  });
  const review = page.getByRole("region",{name:"Photo review"});
  await expect(review).toContainText("Queued · Overdue");
  await expect(review).toContainText("Queued 2026-11-01");
  await expect(review).toContainText("Last reviewed 2026-09-12");
  await expect(review.getByRole("link",{name:"Explore Google Street View"})).toHaveAttribute("href",sourceUrl);
  await expect(review).toContainText("0 of 2 relevant views have recent imagery.");
  await review.getByText("Views to check",{exact:true}).click();
  await expect(review.getByRole("row",{name:/Entrance and gate/})).toContainText("Historical view");
  await expect(review.getByRole("row",{name:/Tow and loading access/})).toContainText("No verified view");
  await review.getByText("Follow-up attempts (1)",{exact:true}).click();
  await expect(review).toContainText("Viewer unavailable · 2026-11-02");
  await expect(review).toContainText("The rear camera failed to render.");
  await review.getByText("Browser observations (1)",{exact:true}).click();
  await expect(review).toContainText("Alternate viewpoints still to search · Tow and loading access");
  await review.getByText("Alternate viewpoints searched",{exact:true}).click();
  await expect(review).toContainText("Entrance and gate · No newer imagery found");
  await expect(review).toContainText("North entry and west corner. · Searched 2026-09-12");
  await expect(review).toContainText("Captured 2018-07");
  await expect(review.getByRole("link",{name:"Source view"})).toHaveAttribute("href",sourceUrl);
});

test("the released site card shows the intake history and evidence for its own record", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1","Requires the signed-in release.");
  const id = "PIPE-MIA-0080";
  await checkCardEvidence(page,id,"MIA");
});

async function checkCardEvidence(page:Page,id:string,city:string) {
  // Use the response that populated this card. A separate request can race intake or another publication.
  const {automatedGroundReview: review,browserGroundReview: browser} = await test.step("Load card evidence",async()=>{
    const [response] = await Promise.all([
      page.waitForResponse(r=>{
        const url = new URL(r.url());
        return r.request().method()==="GET" && url.pathname==="/api/data/space-options" &&
          url.searchParams.get("site")===id && !url.searchParams.has("view");
      }),
      page.goto("/?"+new URLSearchParams({city,funnel:"pipeline",site:id,sheet:"full"})),
    ]);
    expect(response.ok()).toBe(true);
    return response.json();
  });
  await test.step("Verify intake storage",async()=>{
    expect(review.tracking.available).toBe(true);
  });
  await test.step("Verify view coverage",async()=>{
    expect(review.angles.views.length).toBeGreaterThan(0);
  });
  const card = page.locator("aside.site-record");
  const panel = card.getByTestId("space-options").getByRole("region",{name:"Photo review",exact:true});
  await test.step("Open site fit on the requested record",async()=>{
    await expect(card).toHaveAttribute("data-record",id);
    const tab = card.getByRole("tab",{name:"Site fit",exact:true});
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected","true");
    await expect(panel).toBeVisible();
  });
  await test.step("Match card history and viewer",async()=>{
    if (review.tracking.record) await expect(panel).toContainText("Queued "+review.tracking.record.queuedAt.slice(0,10));
    else await expect(panel).toContainText("Awaiting the first intake check.");
    if (review.viewerUrl) await expect(panel.getByRole("link",{name:"Explore Google Street View"})).toHaveAttribute("href",review.viewerUrl);
    if (browser) await expect(panel).toContainText("Google Street View browser review");
  });
  await test.step("Match card view rows",async()=>{
    await panel.getByText("Views to check",{exact:true}).click();
    const table = panel.getByRole("table",{name:"Evidence by area and approach",exact:true});
    await expect(table).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(review.angles.views.length+1);
    await expect(table.getByRole("rowheader")).toHaveText(review.angles.views.map((view:{label:string})=>view.label));
  });
  return card;
}

test("the all-sites photo filter distinguishes an overdue request from first intake", async ({page}) => {
  const overdue = {...record,kind:"pipeline",mapped:true,reviewTracking:{overdue:true,status:"blocked",reason:"Address withheld."}};
  const intake = {...record,id:"PHX-U0003",name:"New prospect",kind:"universe",cohort:"off-market",reviewTracking:null};
  await page.route("**/api/data/space-options?view=portfolio", r=>r.fulfill({json:{rows:[overdue,intake],reviewTrackingAvailable:true}}));
  await page.goto("/space-review?cohort=all&photo=overdue");
  await expect(page.getByRole("link",{name:overdue.name})).toHaveAttribute("href",/funnel=pipeline/);
  await expect(page.getByText("Photo review · Blocked · Overdue · Address withheld.")).toBeVisible();
  await expect(page.getByRole("link",{name:intake.name})).toHaveCount(0);
  await page.getByLabel("Photo review").selectOption("unregistered");
  await expect(page).toHaveURL(/photo=unregistered/);
  await expect(page.getByRole("link",{name:intake.name})).toBeVisible();
  await expect(page.getByRole("link",{name:overdue.name})).toHaveCount(0);
});

test("normal site card ties a Google finding to its layout or next measurement", async ({page}, info)=>{
  const id="PIPE-PHX-0001";
  const sourceUrl="https://www.google.com/maps/@?api=1&map_action=pano&pano=fixture";
  const check={area:"Service apron",observedArea:"Gate corner",effect:"constraint",observation:"Synthetic gate crosses the traced service lane.",
    nextCheck:"Measure turning clearance beside the gate.",attribution:"Google Street View",date:"2026-08",
    sourceUrl,browserViewKey:"a".repeat(64),anchored:true,landmark:"Gate pillar and service door"};
  const automatedGroundReview={status:"waiting",findings:[],viewerUrl:sourceUrl,
    tracking:{available:true,record:{status:"reviewed",queuedAt:"2026-11-01",reviewedAt:"2026-11-02"}},
    angles:{views:[
      {angle:"entrance",label:"Entrance and gate",status:"recent",newestCapture:check.date,sourceUrl},
      {angle:"turning",label:"Vehicle turning path",status:"missing",newestCapture:null,sourceUrl:null},
    ]}};
  const browserGroundReview={status:"inspected",reviewedAt:"2026-11-02",views:[{
    area:check.observedArea,observation:check.observation,viewpoint:"Public road",captureDate:check.date,sourceUrl}]};
  await page.route("**/api/data/space-options?site="+id,r=>r.fulfill({json:{assessment:{row:{...row,photoChecks:[check]},reviewedOn:"2026-11-20"},
    automatedGroundReview,browserGroundReview,photoChecks:[check],browserFit:{value:"Up to 4 conditional",count:null},
    canDraft:false,linkedSiteIds:[],observationsAvailable:true}}));
  const card=await checkCardEvidence(page,id,"PHX");
  await expect(card.getByText("Parcel fit · Up to 4 conditional")).toBeVisible();
  const panel=card.getByRole("group",{name:"Photo findings on spare space"});
  await expect(panel.getByText(check.observation)).toBeVisible();
  await expect(panel).toContainText(check.nextCheck);
  await expect(panel).toContainText(check.landmark);
  await expect(panel.getByRole("link",{name:"Open panorama"})).toHaveAttribute("href",sourceUrl);
  expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await mkdir("review-shots",{recursive:true});
  await panel.screenshot({path:"review-shots/"+info.project.name+"-browser-layout-finding.png",animations:"disabled"});
});
