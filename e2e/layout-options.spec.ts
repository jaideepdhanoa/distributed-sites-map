import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { spaceMapColors } from "../lib/spaces/mapColors";
import { useLocalActionMap } from "./action-map";

test("compare operating layouts and model a four-stall boundary", async ({ page }, info) => {
  const sample = { summary:"Two working canopy rows border the circulation loop.",status:"reviewed",recorded:0,baseline:"recorded",segment:"Wash",cohort:"active",revision:"abcdef012345",
    zones:[{kind:"vacuum",label:"Canopy row",points:[[23,40],[63,40],[63,50],[23,50]]},{kind:"clear",label:"Exit lane",points:[[68,29],[76,29],[76,70],[68,70]]}],
    image:{id:"1234567890abcdef",src:"/layout-test-aerial",source:"Illustrative site plan",date:"",width:400,height:260}};
  const drawing='<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="400" height="260" fill="#586452"/><rect x="58" y="40" width="260" height="165" fill="#777771" stroke="#e0ca51" stroke-width="3"/><path d="M82 77h170v15H82zM85 104h174v22H85zM86 147h166v29H86z" fill="#cad2c6"/></svg>';
  await page.route("**/layout-test-aerial",r=>r.fulfill({contentType:"image/svg+xml",body:drawing}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row:sample,reviewedOn:"2026-11-01"}}}));
  await page.route("**/api/actions/status",route=>route.fulfill({json:{enabled:true,actionRole:"contributor",username:"reviewer"}}));
  await page.route("**/api/actions/notes?*",route=>route.fulfill({json:{notes:[]}}));
  const id = "PIPE-PHX-9999";
  const record = {id, mapped:false, city:"PHX", name:"Example wash", stage:"Assessment cohort", cohort:"active",
    focus:"Test a conversion", baseline:"0 stalls in the earlier screen", options:["outdoor"], kinds:["Vacuum row"], finding:"Canopy row", next:"Measure the operating aisle."};
  await page.route("**/api/data/space-options?view=portfolio",r=>r.fulfill({json:{rows:[record]}}));
  await page.goto("/space-review?" + new URLSearchParams({site:id,panel:"space-options"}));
  const panel = page.getByRole("main").getByTestId("space-options");
  await expect(panel.getByRole("button",{name:"All areas",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(panel).toContainText("0 stalls in the earlier screen");
  const markings = panel.getByTestId("layout-guide");
  await expect(markings.first()).toBeVisible();
  await expect(markings.first()).toHaveAttribute("data-mode","clean");
  await expect(markings.first().locator('[data-guide="clear"]')).toHaveCount(0);
  await panel.getByRole("button",{name:"Engineering",exact:true}).click();
  await expect(markings.first()).toContainText("Exit lane · keep clear");
  await expect(markings.first()).toContainText("Canopy row");
  await expect(panel.getByTestId("drawing-labels")).toContainText("Exit lane · keep clear");
  await expect(markings.locator("path")).toHaveCount(0);
  await panel.getByRole("button",{name:"Hide guide",exact:true}).click();
  await expect(markings).toHaveCount(0);
  await panel.getByRole("button",{name:"Show guide",exact:true}).click();
  await expect(markings.first()).toBeVisible();
  await panel.getByRole("button",{name:"Convert bays",exact:true}).click();
  await expect(panel).toContainText("No bay footprint established");
  await panel.getByRole("button",{name:"Convert outdoor space",exact:true}).click();
  await mkdir("review-shots",{recursive:true});
  await panel.screenshot({path:"review-shots/"+info.project.name+"-space-options.png",animations:"disabled"});
  await panel.getByRole("button",{name:"Adjust outline"}).click();
  await expect(markings).toHaveCount(0);
  const handle = panel.locator('svg circle[fill="transparent"]').first();
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2, y = box!.y + box!.height / 2;
  await page.mouse.move(x,y);
  await page.mouse.down();
  await page.mouse.move(x+12,y+6,{steps:3});
  await page.mouse.up();
  await expect(panel.getByLabel("Horizontal %")).not.toHaveValue("23");
  await expect(panel.getByRole("button",{name:"Save outline"})).toBeEnabled();
  await panel.screenshot({path:"review-shots/"+info.project.name+"-edit-outline.png",animations:"disabled"});
  await panel.getByRole("button",{name:"Cancel",exact:true}).click();
  await panel.getByRole("button",{name:"Comment",exact:true}).click();
  await expect(panel.getByPlaceholder("Comment or @mention…")).toBeVisible();
  await panel.getByRole("button",{name:"Comment",exact:true,expanded:true}).click();
  await panel.getByRole("button",{name:"Test fit and economics"}).click();
  await panel.getByLabel("Net row length (ft)",{exact:true}).fill("40");
  await panel.getByLabel("Net depth including aisle (ft)",{exact:true}).fill("44");
  await panel.getByLabel("Possible clearance loss per dimension (ft)",{exact:true}).fill("5");
  await expect(panel).toContainText("0–4 stalls");
  expect(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBeTruthy();
});

test("find a bay review in the portfolio, including a site without a map pin", async ({ page }) => {
  const sample = { id:"PIPE-PHX-9999", mapped:false, city:"PHX", name:"Example repair business", stage:"Assessment cohort", cohort:"active", focus:"Test a conversion", baseline:"No recorded stall count", options:["bays"], kinds:["Service or wash bay"], finding:"Service building", next:"Obtain an interior service plan." };
  await page.route("**/api/data/space-options?view=portfolio", r=>r.fulfill({ json:{ rows:[sample] } }));
  await page.route("**/api/data/space-options?site=*", r=>r.fulfill({ json:{ assessment:null } }));
  await page.goto("/space-review");
  await page.getByLabel("Layout with an outline").selectOption("outdoor");
  await expect(page.getByText("No sites match these filters.")).toBeVisible();
  await page.getByLabel("Layout with an outline").selectOption("bays");
  await page.getByRole("link",{name:"Example repair business"}).click();
  await expect(page.getByRole("heading",{name:"Example repair business"})).toBeVisible();
  await expect(page.getByTestId("space-options")).toContainText("No aerial assessment on file");
});

test("open a released outline and discussion without writing to the site", async ({ page }) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Requires the published assessments.");
  const response = await page.request.get("/api/data/space-options?view=portfolio");
  expect(response.ok()).toBeTruthy();
  const { rows } = await response.json();
  const candidates = rows.filter((r: { options: string[] }) => r.options.includes("outdoor"));
  const target = candidates.find((r: { mapped: boolean }) => !r.mapped) || candidates[0];
  expect(Boolean(target)).toBeTruthy();
  const status = await (await page.request.get("/api/actions/status")).json();
  let attemptedWrite = false;
  await page.route(/\/api\/(changes|actions\/notes)(\?|$)/, async route => {
    if (route.request().method() === "GET") return route.continue();
    attemptedWrite = true;
    return route.abort();
  });
  await page.goto("/space-review?"+new URLSearchParams({site:target.id,panel:"space-options"}));
  const panel = page.getByTestId("space-options");
  await panel.getByRole("button", {name:"Convert outdoor space",exact:true}).click();
  const thread = panel.getByRole("button", {name:"Comment",exact:true,expanded:false});
  await expect(thread).toBeVisible();
  if (status.enabled && ["contributor","reviewer"].includes(status.actionRole)) {
    await panel.getByRole("button",{name:"Adjust outline"}).click();
    await expect(panel.getByRole("button",{name:"Save outline"})).toBeDisabled();
    await panel.getByRole("button",{name:"Cancel",exact:true}).click();
  }
  await thread.click();
  await expect(panel.getByRole("button", {name:"Comment",exact:true,expanded:true})).toBeVisible();
  expect(attemptedWrite).toBe(false);
});

test("open an analyzed space on the main map and adjust a source-plan corner", async ({ page }, info) => {
  const id = "PIPE-PHX-9999";
  const frame = {id:"1234567890abcdef", source:"Example site plan", date:"", kind:"site-plan"};
  const zone = {kind:"parking", label:"East parking row", points:[[15,30],[68,30],[68,54],[15,54]],edited:false};
  const held = {...zone, label:"Segment to recheck", fitHold:"footprint", check:"Verify the surface on the operating plan."};
  const site = {id,name:"Example service site",market:"PHX",cohort:"active",revision:"abcdef012345",frame,center:null,assessed:{stalls:2,maximum:6,drawnMaximum:8,combinations:2},zones:[zone,held]};
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260"><rect width="400" height="260" fill="#bbc5ab"/><path d="M32 38h320v175H32z" fill="#787c75"/><path d="M60 75h214v72H60z" fill="none" stroke="#f6edbd"/><path d="M91 76v70m31-70v70m31-70v70m31-70v70m31-70v70m31-70v70" stroke="#f6edbd"/></svg>';
  await page.route("**/layout-example.svg",r=>r.fulfill({contentType:"image/svg+xml",body:svg}));
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{reviewsAvailable:true,sites:[site]}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row:{zones:site.zones,revision:site.revision,image:{...frame,src:"/layout-example.svg",width:400,height:260}}}}}));
  await page.route("**/api/actions/status",r=>r.fulfill({json:{enabled:true,actionRole:"contributor",username:"reviewer"}}));
  await page.goto("/?spaces=1");
  const work = page.getByTestId("map-spaces-workspace");
  const key = work.getByRole("button", { name: /^Spaces map key/ });
  await expect(key).toContainText("Mapped areas per site");
  const result = work.getByRole("button", {name:/Example service site/});
  await expect(result).toContainText("Up to 8 drawn stalls");
  const fit = work.getByLabel("Physical fit filter");
  await fit.selectOption("interior");
  await expect(result).toHaveCount(0);
  await fit.selectOption("footprint");
  await result.click();
  await expect(work.getByTestId("map-space-title")).toHaveText("Segment to recheck");
  await expect(work).toContainText("Verify the surface on the operating plan.");
  await expect(key).toBeInViewport({ ratio: 1 });
  await expect(key).toContainText("Outdoor area under review");
  await expect(key).toContainText("Modeled stall");
  await key.focus();
  await key.press("Enter");
  const symbols = work.getByRole("region", { name: "Map symbols" });
  await expect(symbols).toBeVisible();
  await expect(symbols).toContainText("zero stalls");
  await expect(symbols).toContainText("one modeled charging stall");
  await expect(symbols).toContainText("Hatched");
  await expect(symbols.getByRole("button",{name:"Hide guide",exact:true})).toBeVisible();
  await expect(symbols.getByText("Parcel boundary", { exact: true })).toHaveCount(0);
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-spaces-map-key.png",animations:"disabled"});
  await key.click();
  await expect(key).toHaveAttribute("aria-expanded","false");
  await work.getByRole("button",{name:"Browse spaces"}).click();
  await fit.selectOption("measure");
  await expect(result).toBeVisible();
  await expect(work).toContainText("1 space across 1 site");
  await result.click();
  await expect(work).toContainText("Analysis proposal");
  await expect(work).toContainText("Stall fit unresolved");
  await work.getByRole("button",{name:"Convert bays",exact:true}).click();
  await expect(work).toContainText("No bay footprint established");
  await work.getByRole("button",{name:"Convert outdoor space",exact:true}).click();
  await expect(work.getByTestId("map-space-title")).toHaveText("East parking row");
  await work.getByRole("button",{name:"Hide overlays"}).click();
  await expect(work.locator("svg polygon")).toHaveCount(0);
  await expect(key).toContainText("Overlays hidden");
  await work.getByRole("button",{name:"Show overlays"}).click();
  await work.getByRole("button",{name:"Edit outline"}).click();
  await work.getByText("Corner coordinates").click();
  await work.getByLabel("Horizontal %").fill("16");
  await expect(work.getByRole("button",{name:"Save outline"})).toBeEnabled();
  await work.getByText("Corner coordinates").click();
  const inspector = work.locator(".space-map-inspector");
  const inspectorUrl = page.url();
  if (info.project.name === "mobile") {
    await inspector.getByRole("button", {name:"Hide space details"}).click();
    await expect(work.getByRole("button", {name:"Save outline"})).toBeHidden();
    await mkdir("review-shots",{recursive:true});
    await page.screenshot({path:"review-shots/mobile-folded-spaces.png",animations:"disabled"});
    await inspector.getByRole("button", {name:"Show space details"}).click();
  } else {
    await inspector.getByRole("button", {name:"Move Spaces inspector"}).click();
    await inspector.getByRole("button", {name:"Bottom left"}).click();
    await expect(inspector).toHaveAttribute("data-placed", "true");
  }
  expect(page.url()).toBe(inspectorUrl);
  await expect(work.getByRole("button",{name:"Save outline"})).toBeEnabled();
  await mkdir("review-shots",{recursive:true});
  await page.screenshot({path:"review-shots/"+info.project.name+"-main-map-spaces.png",animations:"disabled"});
  await work.getByRole("button",{name:"Browse spaces"}).click();
  await expect(work.getByRole("alert")).toContainText("Discard your unsaved corners?");
  await work.getByRole("button",{name:"Discard edit"}).click();
  await expect(work.getByLabel("Find a site or space")).toBeVisible();
});

test("open a released outline in the main map on both source types", async ({page})=>{
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1","Requires the published inventory.");
  const response = await page.request.get("/api/data/space-options?view=map");
  expect(response.ok()).toBeTruthy();
  const catalog = await response.json() as import("../lib/spaces/mapCatalog").SpaceCatalog;
  expect(catalog.reviewsAvailable).toBe(true);
  const lotResponse=await page.request.get("/api/data/spaces");
  expect(lotResponse.ok()).toBe(true);
  const lots=await lotResponse.json() as {spaces:unknown[]};
  console.log("Saved team-drawn lots:",lots.spaces.length);
  const active=catalog.sites.filter(s=>s.cohort==="active");
  const count=(rows:typeof active)=>rows.reduce((n,s)=>n+s.zones.filter(z=>z.kind!=="clear").length,0);
  console.log("Active spaces:",count(active),"sites:",active.length,"aligned:",count(active.filter(s=>s.frame.bounds)),
    "team-adjusted outlines across inventory:",catalog.sites.reduce((n,s)=>n+s.zones.filter(z=>z.edited).length,0));
  let writes=0;
  await page.route(/\/api\/(changes|actions\/notes)(\?|$)/,r=>{
    if(r.request().method()==="GET") return r.continue();
    writes++; return r.abort();
  });
  const status=await (await page.request.get("/api/actions/status")).json();
  for(const aligned of [true,false]){
    const site=active.find(s=>Boolean(s.frame.bounds)===aligned && s.zones.some(zone=>zone.kind !== "clear"));
    expect(Boolean(site)).toBe(true);
    await page.goto("/?"+new URLSearchParams({spaces:"1",spaceSite:site!.id}));
    const work=page.getByTestId("map-spaces-workspace");
    await expect(work.getByTestId("map-space-title")).toBeVisible();
    if(aligned){
      await page.waitForFunction(()=>Boolean((window as unknown as {__sitesMap?:import("maplibre-gl").Map}).__sitesMap?.getSource("space-evidence-image")));
    }else await expect(work.locator("svg[role=img] image")).toBeVisible();
    const inspectedArea = work.getByLabel("Selected footprint", { exact: true });
    const key = work.getByRole("button", { name: /^Spaces map key/ });
    await expect(key).toBeInViewport({ ratio: 1 });
    await key.click();
    const symbols = work.getByRole("region", { name: "Map symbols" });
    await expect(symbols.getByText("Outdoor area under review", {exact:true})).toBeVisible();
    await expect(symbols.getByText("Modeled charging stall", {exact:true})).toBeVisible();
    await expect(symbols.getByText("Parcel boundary", {exact:true})).toHaveCount(aligned ? 1 : 0);
    await key.click();
    // A routed field study can open first. Edits and comments belong to the original site outlines.
    const back=work.getByRole("button",{name:/^Back to (site|shared) layout/});
    if (await back.isVisible()) await back.click();
    if (await inspectedArea.isVisible() && await inspectedArea.inputValue() === "") {
      const candidate = site!.zones.find(zone => zone.kind !== "clear")!;
      await inspectedArea.selectOption({ label: candidate.label });
    }
    if(status.enabled && ["contributor","reviewer"].includes(status.actionRole)){
      await work.getByRole("button",{name:"Edit outline"}).click();
      await expect(work.getByRole("button",{name:"Save outline"})).toBeDisabled();
      await work.getByRole("button",{name:"Cancel edit"}).click();
    }
    await work.getByRole("button",{name:"Comment",exact:true}).click();
    await expect(work.getByRole("button",{name:"Comment",exact:true,expanded:true})).toBeVisible();
  }
  expect(writes).toBe(0);
});

test("review a whole parcel, switch parking geometry and inspect its aisles", async ({page},info)=>{
  const id="PIPE-PHX-9999";
  const frame={id:"abcd1234567890ef",source:"Illustrative parcel plan",kind:"site-plan",date:"",width:100,height:100,metersPerPixel:.3048};
  const lot={kind:"parking",label:"North court",points:[[4,4],[76,4],[76,49],[4,49]],edited:false};
  const site={id,name:"Example parcel",market:"PHX",cohort:"active",revision:"abcdef123456",frame,center:null,zones:[lot]};
  const row={area:lot.label,edge:0,angle:90,count:6};
  const parcelCases=[{name:"North row",condition:"Check the approach and peak use.",rows:[row]}];
  const source='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="silver"/></svg>';
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{sites:[site],reviewsAvailable:true}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row:{...site,status:"reviewed",image:{...frame,src:source},parcelCases}}}}));
  await page.goto("/?spaces=1&spaceSite="+id);
  const workspace=page.getByTestId("map-spaces-workspace");
  await expect(workspace.getByRole("button",{name:"All areas",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(workspace.getByText("6 stalls sketched")).toBeVisible();
  await expect(workspace.getByText("6 pending use-rights validation")).toBeVisible();
  const guide=workspace.getByTestId("layout-guide").first();
  await expect(guide).toHaveAttribute("data-mode","clean");
  await expect(guide).toContainText("North court · 6");
  await expect(guide.locator('[data-guide="aisle"]')).toHaveCount(0);
  const key=workspace.getByRole("button",{name:"Spaces map key"});
  await key.click();
  const detail=workspace.getByRole("group",{name:"Drawing detail"});
  for (const mode of ["Annotated","Engineering","Clean"]) {
    const control=detail.getByRole("button",{name:mode});
    await control.click();
    await expect(control).toHaveAttribute("aria-pressed","true");
    await expect(guide).toHaveAttribute("data-mode",mode.toLowerCase());
    if (mode==="Engineering") await expect(guide).toContainText("24 ft");
  }
  await key.click();
  const layouts=workspace.getByRole("combobox",{name:"Charging layout",exact:true});
  const trial=layouts.locator('optgroup[label="Geometry tests"] option').first();
  const alternative=await trial.getAttribute("value");
  expect(alternative).toMatch(/^trial:/);
  await layouts.selectOption(alternative!);
  await expect(workspace.getByTestId("layout-comparison")).toContainText("Geometry only");
  expect(new URL(page.url()).searchParams.has("mix")).toBe(false);
  await workspace.getByRole("button",{name:/^Back to site layout/}).click();
  await expect(workspace.getByText("6 stalls sketched")).toBeVisible();
  const ledgerLink = new URL((await workspace.getByRole("link", { name:"See cost per charge" }).getAttribute("href"))!, page.url());
  expect(ledgerLink.searchParams.get("basis")).toBe("screen");
  const mix=ledgerLink.searchParams.get("layout");
  expect(mix).toMatch(/^mix-[a-z0-9]+-[a-z0-9]+$/);
  await page.goto("/?spaces=1&spaceSite="+id+"&mix="+encodeURIComponent("Existing parking and pads"));
  await expect(workspace.getByText("6 stalls sketched")).toBeVisible();
  const legacy=new URL((await workspace.getByRole("link",{name:"See cost per charge"}).getAttribute("href"))!,page.url());
  expect(legacy.searchParams.get("layout")).toBe(mix);
  await workspace.getByRole("checkbox",{name:/North court/}).uncheck();
  await expect(workspace.getByText("0 stalls selected")).toBeVisible();
  await page.reload();
  await expect(workspace.getByText("0 stalls selected")).toBeVisible();
  await workspace.getByRole("button",{name:"Restore full combination"}).click();
  await expect(workspace.getByText("6 stalls sketched")).toBeVisible();
  await workspace.getByText("Whole-parcel review",{exact:true}).click();
  await expect(workspace.getByText("Undeveloped ground",{exact:true})).toBeVisible();
  await workspace.getByText("Whole-parcel review",{exact:true}).click();
  await page.screenshot({path:"review-shots/"+info.project.name+"-whole-parcel.png",animations:"disabled"});
  await workspace.getByLabel("Selected footprint",{exact:true}).selectOption({label:lot.label});
  await workspace.getByLabel("Charging layout",{exact:true}).selectOption("row");
  await workspace.getByLabel("Stall angle").selectOption("45");
  await expect(workspace.getByText(/Verify one-way entry/)).toBeVisible();
});

async function areaFixture(page:Page) {
  const id = "PIPE-PHX-9999";
  const frame = {id:"1234567890abcdef", source:"Example survey", kind:"site-plan", date:"2026-11-01",
    width:180, height:100, metersPerPixel:0.3048};
  const west = {kind:"parking", label:"West court", points:[[5,5],[41,5],[41,51],[5,51]], edited:false};
  const east = {kind:"parking", label:"East court", points:[[51,5],[87,5],[87,51],[51,51]], edited:false};
  const garden = {kind:"ground", label:"Garden", points:[[5,55],[41,55],[41,95],[5,95]], edited:false,
    fitHold:"footprint", check:"Measure the tree setback."};
  const turn = {kind:"clear", label:"Exit lane", points:[[90,55],[95,55],[95,98],[90,98]], edited:false};
  const site = {id, name:"Example service court", market:"PHX", cohort:"active", revision:"abcdef012345",
    frame, center:null, zones:[west,east,garden,turn]};
  const westRow = {area:west.label, edge:0, angle:90, count:3};
  const eastRow = {area:east.label, edge:0, angle:90, count:2};
  const cases = [
    {name:"Single court", condition:"Confirm access to the west court.", rows:[westRow]},
    {name:"Two courts", condition:"Confirm access to both courts.", rows:[westRow, eastRow]},
  ];
  const src = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="180" height="100"><rect width="180" height="100" fill="silver"/></svg>';
  let aligned = false;
  const catalogSite = () => aligned ? {...site, center:[-112.005,33.405],
    frame:{...frame,bounds:[-112.0055,33.4054,-112.0044,33.4046]}} : site;
  await useLocalActionMap(page);
  await page.route("**/api/data/space-options?view=map", route => route.fulfill({json:{sites:[catalogSite()], reviewsAvailable:true}}));
  await page.route("**/api/data/space-options?site=*", route => route.fulfill({json:{assessment:{row:{
    ...site, status:"reviewed", image:{...catalogSite().frame,src}, parcelCases:cases,
  }}}}));
  const start = (mix:string, omit?:string) => {
    const query = new URLSearchParams({spaces:"1", spaceSite:id, mix});
    if (omit) query.set("omit",omit);
    return "/?"+query;
  };
  return {id, west, east, garden, turn, start, align:() => { aligned = true; }};
}

test("inspecting an area preserves the drawing and shows its place in compatible alternatives", async ({page}) => {
  const {id, west, east, garden, turn, start, align} = await areaFixture(page);
  const work = page.getByTestId("map-spaces-workspace");
  const footprint = work.getByLabel("Selected footprint", {exact:true});
  const explanation = work.getByRole("region", {name:"Selected area and charging layouts"});

  await page.goto(start("Single court"));
  const sourceImage = work.getByRole("img", {name:/Site plan showing/});
  const highlighted = sourceImage.locator(`polygon[fill="${spaceMapColors.focused}"]`);
  await expect(sourceImage.locator(`polygon[fill="${spaceMapColors.stalls}"]`)).toHaveCount(3);
  await expect(footprint).toHaveValue("");
  await expect(highlighted).toHaveCount(0);
  await footprint.selectOption({label:east.label});
  await expect(highlighted).toHaveCount(1);
  await expect(explanation).toContainText("0 of 3 modeled stalls");
  await expect(page).toHaveURL(url => url.searchParams.get("mix") === "Single court");
  await explanation.getByRole("button", {name:/^Show layout (Two courts|Existing parking and pads)/}).first().click();
  await expect(explanation).toContainText("2 of 5 modeled stalls");
  await footprint.selectOption({label:garden.label});
  await expect(explanation).toContainText("0 of 5 modeled stalls");
  await expect(explanation).toContainText(garden.check);
  await expect(explanation.getByRole("button", {name:/^Show layout /})).toHaveCount(0);

  await footprint.selectOption({label:turn.label});
  await expect(explanation).toContainText("0 of 5 modeled stalls");
  await expect(explanation).toContainText("Reserved for vehicle access or operations");
  await explanation.getByRole("button", {name:"View whole layout"}).click();
  await expect(work.getByText("5 stalls sketched")).toBeVisible();
  await expect(footprint).toHaveValue("");
  await expect(highlighted).toHaveCount(0);

  await page.goto(start("Two courts",east.label));
  await footprint.selectOption({label:east.label});
  await expect(explanation).toContainText("0 of 3 modeled stalls");
  await expect(page).toHaveURL(url => url.searchParams.get("omit") === east.label);
  await page.reload();
  await expect(explanation).toContainText("0 of 3 modeled stalls");

  await page.goto(start("Unavailable revision"));
  await footprint.selectOption({label:east.label});
  await expect(explanation).toContainText("No current site drawing");
  await expect(explanation).not.toContainText(/0 of \d+ modeled stalls/);

  align();
  await page.goto(start("Single court"));
  await expect(work.getByText("3 stalls sketched")).toBeVisible();
  const geographicFocus = () => page.evaluate(async siteId => {
    const map = (window as Window & {__sitesMap?:import("maplibre-gl").Map}).__sitesMap;
    const source = map?.getSource<import("maplibre-gl").GeoJSONSource>("analyzed-spaces");
    type AreaFeature = {properties?:{site?:string; area?:string; focused?:boolean}};
    const data = await source?.getData() as {type:string; features?:AreaFeature[]} | undefined;
    const areas = data?.type === "FeatureCollection" && data.features
      ? data.features.filter(feature => feature.properties?.site === siteId && feature.properties.area)
      : [];
    return areas.length ? areas.filter(feature => feature.properties?.focused).map(feature => feature.properties?.area) : null;
  },id);
  await expect.poll(geographicFocus).toEqual([]);
  await footprint.selectOption({label:west.label});
  await expect(explanation).toContainText("3 of 3 modeled stalls");
  await expect.poll(geographicFocus).toEqual(["outline:outdoor:" + west.label]);
});

test("building a personal combination preserves the chosen areas on reload and enforces holds", async ({page}) => {
  const {west, east, garden, turn, start} = await areaFixture(page);
  const work = page.getByTestId("map-spaces-workspace");
  const builder = work.getByRole("region", {name:"Personal area combination"});
  const action = (name:string) => builder.getByRole("button", {name,exact:true});
  const total = builder.locator("[aria-live=polite] strong");
  await page.goto(start("Single court"));
  await work.getByRole("button", {name:"Build a combination",exact:true}).click();
  await expect(total).toHaveText("3 modeled stalls");
  await expect(builder).toContainText(garden.check);
  await expect(builder.getByRole("button", {name:"Add Garden"})).toHaveCount(0);
  await expect(builder.getByRole("button", {name:"Add Exit lane"})).toHaveCount(0);
  await action("Inspect " + turn.label).click();
  await expect(builder).toBeVisible();
  await expect(action("Remove " + west.label)).toBeVisible();
  await action("Add " + east.label).click();
  await expect(action("Remove " + east.label)).toBeVisible();
  await expect(action("Remove " + west.label)).toBeVisible();
  await expect(page).toHaveURL(url => url.searchParams.get("combine") === "1" && url.searchParams.getAll("part").length === 2);
  const chosenTotal = await total.textContent();
  const chosenUrl = page.url();
  expect(Number.parseInt(chosenTotal || "0")).toBeGreaterThan(3);
  await expect(builder).toContainText("Cost per charge needs a cost case for this exact combination.");
  await page.reload();
  await expect(total).toHaveText(chosenTotal!);
  await action("Remove " + west.label).click();
  await expect(action("Add " + west.label)).toBeVisible();
  await expect(action("Remove " + east.label)).toBeVisible();
  await action("Undo").click();
  await expect(total).toHaveText(chosenTotal!);
  await action("Clear selection").click();
  await expect(total).toHaveText("0 modeled stalls");
  await action("Restore starting selection").click();
  await expect(total).toHaveText("3 modeled stalls");
  await expect(action("Add " + east.label)).toBeVisible();
  await page.goto(chosenUrl + "&part=obsolete-component");
  await expect(builder).toContainText("Drawing unavailable");
  await expect(builder).not.toContainText("0 modeled stalls");
});

test("inspect an approach and switch layouts without mixing paths",async({page},info)=>{
  const id="PIPE-PHX-9999";
  const frame={id:"abcd1234567890ef",source:"Illustrative parcel plan",kind:"site-plan",date:"",width:100,height:100,metersPerPixel:.3048};
  const lot={kind:"parking",label:"North court",points:[[4,4],[76,4],[76,49],[4,49]],edited:false};
  const site={id,name:"Example parcel",market:"PHX",cohort:"active",revision:"abcdef123456",frame,center:null,zones:[lot]};
  const row={area:lot.label,edge:0,angle:90,count:6};
  const one={name:"North row",condition:"Check the approach and peak use.",rows:[row]};
  const two={...one,name:"Short row",rows:[{...row,count:4}]};
  const source='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="silver"/></svg>';
  const route={status:"partial",note:"Entry only",approach:[[92,36],[70,36],[28,36]],
    checks:[{p:[82,36],title:"East gate",text:"Verify the return."}],labels:[{p:[71,60],text:"Queue"}]};
  const cases=[one,two].map((drawing,i)=>({id:"option"+i,title:drawing.name,test:drawing.condition,
    drawing,route:i?undefined:route,links:{},rights:0,supported:null,checks:[]}));
  const views=["North sidewalk","Inner drive"].map((area,i)=>({area,key:"view"+i,angle:"front",
    viewpoint:"Approach",captureDate:"2020",historical:true,visibility:"clear",sourceUrl:"https://example.org/view",
    observation:"The walking strip crosses the entrance.",nextCheck:"Check vehicle clearance."}));
  const inspection={areas:[{id:"test",label:"Sidewalk crossing",kind:"Access",keys:["view0","view1"]}],
    references:{},withoutDrawing:["view0","view1"],referenceOnly:[],unassigned:[]};
  const visitAnalysis={cases,native:[lot],frameId:frame.id,revision:site.revision,views,inspection,
    unlinked:inspection.withoutDrawing,warnings:[],canPrice:false};
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{sites:[site],reviewsAvailable:true}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row:{...site,status:"reviewed",image:{...frame,src:source},parcelCases:[one]}},visitAnalysis}}));
  await page.route("**/api/actions/status",r=>r.fulfill({json:{enabled:true,actionRole:"contributor",username:"reviewer"}}));
  await page.route("**/api/actions/notes?*",r=>r.fulfill({json:{notes:[]}}));
  const record={id,mapped:false,city:"PHX",name:"Example parcel",stage:"Assessment cohort",cohort:"active",
    focus:"Inspect parking",baseline:"Prior screen",options:["outdoor"],kinds:["Parking"],finding:lot.label,next:"Check the gate"};
  await page.route("**/api/data/space-options?view=portfolio",r=>r.fulfill({json:{rows:[record]}}));
  await page.goto("/space-review?"+new URLSearchParams({site:id,panel:"space-options"}));
  const review=page.getByRole("main").getByTestId("space-options").getByTestId("area-review");
  await review.getByRole("button",{name:"Full annotated view"}).click();
  const modal=review.getByRole("dialog",{name:"Annotated site study"});
  await expect(modal).toBeVisible();
  await expect(modal.getByText("Partial route",{exact:true})).toBeVisible();
  const art=modal.locator("svg[role=group]");
  await expect(art.locator("polyline")).toHaveCount(2);
  await modal.getByRole("button",{name:/A · East gate/}).click();
  await modal.getByRole("button",{name:"Whole site"}).click();
  expect(await modal.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeLessThanOrEqual(2);
  await modal.screenshot({path:"review-shots/"+info.project.name+"-annotated-study.png",animations:"disabled"});
  await modal.getByRole("button",{name:"Current use"}).click();
  await expect(art.locator("polyline")).toHaveCount(0);
  await modal.getByLabel("Inspect layout").selectOption({label:"4 stalls · Short row"});
  await expect(modal.getByText("Path needed",{exact:true})).toBeVisible();
  await expect(art.locator("polyline")).toHaveCount(0);
  await modal.getByRole("button",{name:"Close",exact:true}).click();
  await expect(review).toContainText("4 drawn");
  const areas=review.getByTestId("inspection-areas");
  await areas.locator("summary").first().click();
  await areas.getByLabel("Filter inspection areas").fill("crossing");
  await areas.getByText("Sidewalk crossing · 2 views",{exact:true}).click();
  await expect(areas.getByText(/historical.*area only/)).toHaveCount(2);
  await areas.getByText(/North sidewalk/).click();
  await expect(areas.getByText("The walking strip crosses the entrance.").first()).toBeVisible();
  await areas.getByLabel("Filter inspection areas").fill("outside the test site");
  await expect(areas.getByText("Sidewalk crossing · 2 views",{exact:true})).toHaveCount(0);
  await expect(review).toContainText("4 drawn");
  await expect(review).toContainText("Operating count unknown");
});

test("switch field layouts on the map and restore the parcel without borrowing its route", async ({page},info) => {
  await useLocalActionMap(page);
  const id="PIPE-PHX-9999";
  const frame={id:"abcd1234567890ef",source:"Illustrative plan",date:"",width:100,height:100,
    bounds:[-112.0004,33.0004,-111.9996,32.9996]};
  const src='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="silver"/></svg>';
  const studyImage={...frame,id:"1234abcdef567890",src,bounds:[-112.0005,33.0005,-111.9995,32.9995]};
  const court=(label:string,x:number,y:number)=>({label,kind:"parking",edited:false,
    points:[[x,y],[x+24,y],[x+24,y+24],[x,y+24]]});
  const plan=(area:string,count:number)=>({name:area,condition:"Check the entrance.",rows:[{area,edge:0,angle:90,count}]});
  const site={id,name:"Example parcel",market:"PHX",cohort:"active",revision:"abcdef123456",
    center:[-112,33],frame,zones:[court("Original row",40,30)]};
  const row={...site,status:"reviewed",image:{...frame,src},parcelCases:[plan("Original row",3)]};
  const cases=[
    {id:"study:alpha",zone:court("North row",20,10),status:"partial",approach:[[92,18],[45,18],[25,18]]},
    {id:"study:beta",zone:court("South row",62,52),status:"conflict",approach:[[8,52],[46,52],[68,52]]},
  ].map(({id,zone,status,approach})=>({
    id,title:zone.label,test:"Verify access.",zones:[zone],drawing:plan(zone.label,4),links:{},rights:0,supported:null,checks:[],
    route:{mixId:id,revision:"bcdefa123456",frameId:studyImage.id,status,approach,note:"Check the gate.",source:"Illustrative plan",
      checks:[{p:approach[0],title:"Entry",text:"Measure gate width."}]},
  }));
  const visitAnalysis={cases,initial:cases[0].id,native:site.zones,frameId:frame.id,revision:site.revision,
    studyImage,studyOutline:[[0,0],[100,0],[100,100],[0,100]],views:[],unlinked:[],warnings:[],canPrice:false};
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{sites:[site],reviewsAvailable:true}}));
  await page.route("**/api/data/space-options?site=*",r=>r.fulfill({json:{assessment:{row},visitAnalysis}}));
  const work=page.getByTestId("map-spaces-workspace");
  const choice=work.getByRole("combobox",{name:"Charging layout",exact:true});
  const panel=work.locator(".space-map-inspector");
  // Read the actual geographic layer. Equal counts must still move both the stalls and the approach.
  const drawing=(bounds:number[])=>page.evaluate(async ([west,north,east,south])=>{
    const map=(window as Window & {__sitesMap?:import("maplibre-gl").Map}).__sitesMap;
    type Shape={properties?:{kind?:string};geometry:{type:"Polygon";coordinates:number[][][]}|{type:"LineString";coordinates:number[][]}|{type:"Point";coordinates:number[]}};
    const data=await map?.getSource<import("maplibre-gl").GeoJSONSource>("analyzed-spaces")?.getData() as {type:string;features:Shape[]}|undefined;
    if (data?.type!=="FeatureCollection") return null;
    const pct=([x,y]:number[])=>[Math.round(100*(x-west)/(east-west)),Math.round(100*(y-north)/(south-north))];
    const stalls=data.features.flatMap(f=>f.properties?.kind==="stalls" && f.geometry.type==="Polygon" ? [pct(f.geometry.coordinates[0][0])] : []);
    const paths=data.features.flatMap(f=>f.properties?.kind==="approach" && f.geometry.type==="LineString" ? [f.geometry.coordinates.map(pct)] : []);
    return {count:stalls.length,start:stalls[0] ?? null,paths};
  },bounds);
  await page.goto("/?spaces=1&spaceSite="+id);
  const alpha={count:4,start:[20,10],paths:[cases[0].route.approach]};
  const beta={count:4,start:[62,52],paths:[cases[1].route.approach]};
  const arrows=page.getByTestId("vehicle-approach").first();
  await expect(choice).toHaveValue("study:alpha");
  await expect(panel).toContainText("Partial route");
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(alpha);
  await expect(arrows).toBeVisible();
  await expect(arrows).toHaveAttribute("data-status","partial");
  const pin=page.locator('[data-approach-pin="0"]').first();
  await expect(pin).toBeHidden();
  await panel.getByRole("button",{name:/Show route checks/}).click();
  await expect(pin).toBeVisible();
  await pin.press("Enter");
  await expect(panel.getByText("Measure gate width.")).toBeVisible();
  await panel.getByRole("button",{name:/Hide route checks/}).click();
  await expect(pin).toBeHidden();
  await work.getByRole("button",{name:"Next layout",exact:true}).click();
  await expect(choice).toHaveValue("study:beta");
  await expect(panel).toContainText("Access conflict");
  await expect(arrows).toHaveAttribute("data-status","conflict");
  await expect.poll(()=>new URL(page.url()).searchParams.get("spacePreview")).toBe("study:beta");
  await expect(panel.locator(".mix-price")).toHaveCount(0);
  await page.reload();
  await expect(choice).toHaveValue("study:beta");
  await expect(panel).toContainText("Access conflict");
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(beta);
  await work.getByRole("button",{name:"Previous layout",exact:true}).click();
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(alpha);
  await work.getByRole("button",{name:"Hide overlays"}).click();
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual({count:0,start:null,paths:[]});
  await work.getByRole("button",{name:"Show overlays"}).click();
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(alpha);
  if (info.project.name==="desktop") {
    const card=work.getByRole("group",{name:"Compare scenarios"}).getByRole("button",{name:/South row/});
    await card.click();
    await expect(card).toHaveAttribute("aria-pressed","true");
    await expect(choice).toHaveValue("study:beta");
    await expect.poll(()=>drawing(studyImage.bounds)).toEqual(beta);
  }
  await choice.selectOption("0");
  await expect(panel).toContainText("No approach drawn");
  const original={count:3,start:[40,30],paths:[]};
  await expect.poll(()=>drawing(frame.bounds)).toEqual(original);
  await page.goto("/?"+new URLSearchParams({spaces:"1",spaceSite:id,mix:"Original row"}));
  await expect(panel.getByText("3 stalls sketched",{exact:true})).toBeVisible();
  await expect.poll(()=>drawing(frame.bounds)).toEqual(original);
  await page.goto("/?"+new URLSearchParams({spaces:"1",spaceSite:id,spacePreview:cases[0].id,spaceRevision:"expired"}));
  await expect(panel.getByRole("alert")).toContainText("has changed");
  await expect(arrows).toBeHidden();
  await choice.selectOption("study:alpha");
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(alpha);
  await page.route("**/api/data/space-options?view=map",r=>r.fulfill({json:{reviewsAvailable:true,
    sites:[{...site,zones:[],frame:studyImage,studyOnly:true,studyBaseImage:frame.id}]}}));
  await page.goto("/?spaces=1&spaceSite="+id);
  await expect(panel).toContainText("Field study only");
  await expect(panel.getByRole("button",{name:"Build a combination"})).toHaveCount(0);
  await expect(choice).toHaveValue("study:alpha");
  await expect.poll(()=>drawing(studyImage.bounds)).toEqual(alpha);
});
