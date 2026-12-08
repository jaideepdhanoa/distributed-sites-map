import { spaceMapColors } from "../lib/spaces/mapColors";
import { expect, test } from "@playwright/test";
import { amounts } from "../lib/charging/model";
import type { SelectionRow } from "../lib/selection/screen";
import { sharedAcquisitionCsv, sharedAcquisitionRows } from "../lib/selection/sharedAcquisition";

test("released shared acquisition review reconciles each published drawing and its cost", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Requires signed-in production records.");
  // The two viewports check each filed site in sequence.
  const verificationWindow = 12 * 60_000;
  const loadTimeout = 60_000;
  test.setTimeout(verificationWindow);
  const {rows, expected} = await test.step("Load published acquisition rows", async () => {
    const readRows = async () => {
      const response = await page.request.get("/api/data/selection-review", {timeout: loadTimeout, headers: {"Cache-Control": "no-cache"}});
      expect(response.ok()).toBe(true);
      return (await response.json() as {rows: SelectionRow[]}).rows;
    };
    let rows = await readRows();
    let expected = sharedAcquisitionRows(rows, new URLSearchParams());
    if (expected.length === 0) {
      // Deployment can finish while the first private workbook publication is still running.
      const publicationWindow = 15 * 60_000;
      const startedWaiting = Date.now();
      test.setTimeout(verificationWindow + publicationWindow);
      await expect.poll(async () => {
        rows = await readRows();
        expected = sharedAcquisitionRows(rows, new URLSearchParams());
        return expected.length;
      }, {timeout: publicationWindow, intervals: [15_000, 30_000, 45_000]}).toBeGreaterThan(0);
      test.setTimeout(verificationWindow + Date.now() - startedWaiting);
    }
    return {rows, expected};
  });

  const cards = page.locator(".shortlist-results > li");
  await test.step("Check published acquisition order", async () => {
    await page.goto("/selection-review?view=shared", {waitUntil: "domcontentloaded", timeout: loadTimeout});
    await expect(page.locator('meta[name="build-sha"]')).toHaveAttribute("content", process.env.E2E_EXPECTED_SHA!);
    await expect(page.getByRole("heading", {name:"Shared acquisition review", exact:true})).toBeVisible();
    await expect(cards).toHaveCount(expected.length, {timeout: loadTimeout});
    expect(await cards.evaluateAll(items => items.map(item => item.id))).toEqual(expected.map(item => item.row.id));
  });
  await test.step("Compare exported acquisition rows", async () => {
    const csvLink = await page.getByRole("link", {name:"Download review (CSV)"}).getAttribute("href");
    expect(csvLink).toBeTruthy();
    const csvUrl = new URL(csvLink!, page.url());
    const download = await page.request.get(csvUrl.href, {timeout: loadTimeout});
    expect(download.ok()).toBe(true);
    expect(download.headers()["content-type"]).toContain("text/csv");
    expect((await download.text()).replace(/^\uFEFF/, "")).toBe(sharedAcquisitionCsv(rows, csvUrl).replace(/^\uFEFF/, ""));
  });

  const links = [];
  for (const [index, item] of expected.entries()) {
    const card = cards.nth(index);
    const {filed, working} = item;
    const ledgerUrl = await test.step("Check acquisition card costs and links", async () => {
      await expect(card.locator(".shortlist-metrics dd")).toHaveText([
        String(filed.stalls), amounts(working?.baseCost ?? null, 2), amounts(working?.higherCost ?? null, 2),
      ]);
      const ledgerHref = await card.getByRole("link", {name:"View cost assumptions"}).getAttribute("href");
      const ledgerUrl = new URL(ledgerHref!, page.url());
      expect(ledgerUrl.searchParams.get("site")).toBe(item.row.id);
      expect(ledgerUrl.searchParams.get("basis")).toBe("working");
      expect(ledgerUrl.searchParams.get("layout")).toBe(filed.mixId);

      const mapLink = card.getByRole("link", {name:"Open parcel drawing"});
      if (working?.drawingAvailable) {
        const mapUrl = new URL((await mapLink.getAttribute("href"))!, page.url());
        expect(mapUrl.searchParams.get("spaceSite")).toBe(item.row.id);
        expect(mapUrl.searchParams.get("mix")).toBe(filed.mixId);
        const matches = item.row.chargingSpace?.layouts?.filter(layout => layout.mixId === filed.mixId) ?? [];
        expect(matches).toHaveLength(1);
        expect(matches[0].stalls).toBe(filed.stalls);
        expect(working.parts.reduce((sum, part) => sum + part.stalls, 0)).toBe(filed.stalls);
      } else {
        await expect(mapLink).toHaveCount(0);
      }
      return ledgerUrl;
    });
    links.push({item, ledgerUrl});
  }

  let checkedMap = false;
  for (const {item, ledgerUrl} of links) {
    const {filed, working} = item;
    if (!working) continue;
    const ledger = page.getByRole("region", {name:"Shared acquisition layout"});
    await test.step("Check filed ledger costs", async () => {
      await page.goto(ledgerUrl.href, {waitUntil: "domcontentloaded", timeout: loadTimeout});
      await expect(ledger).toBeVisible({timeout: loadTimeout});
      if (working.status === "priced") {
        await expect(ledger.locator(".short-case-costs dd")).toHaveText([
          amounts(working.baseCost, 2) + " / charge",
          working.higherCost == null ? "Unverified" : amounts(working.higherCost, 2) + " / charge",
        ]);
      } else {
        await expect(ledger.getByRole("status").filter({hasText:working.reason})).toBeVisible();
      }
    });
    if (!working.drawingAvailable) continue;
    const drawing = ledger.locator('[aria-label="' + filed.stalls + '-stall parcel drawing"] svg');
    await test.step("Open filed parcel preview", async () => {
      await expect(drawing).toBeVisible({timeout: loadTimeout});
    });
    await test.step("Count rendered parcel stalls", async () => {
      await expect(drawing.locator(`polygon[fill="${spaceMapColors.stalls}"]`)).toHaveCount(filed.stalls);
    });
    if (checkedMap) continue;
    const map = page.getByTestId("map-spaces-workspace");
    await test.step("Open shared parcel on the map", async () => {
      await ledger.getByRole("link", {name:"Open the " + filed.stalls + "-stall drawing"}).click();
      await expect(map.locator(".assessed-mix strong")).toHaveText("Shared acquisition layout", {timeout: loadTimeout});
      await expect(map.getByText(filed.stalls + " stalls sketched", {exact:true})).toBeVisible();
    });
    await test.step("Return from parcel to its filed ledger", async () => {
      const returnLink = map.getByRole("link", {name:"See shared cost assumptions", exact:true});
      const url = new URL((await returnLink.getAttribute("href"))!, page.url());
      expect(url.searchParams.get("site")).toBe(item.row.id);
      expect(url.searchParams.get("layout")).toBe(filed.mixId);
      await returnLink.click();
      await expect(ledger).toBeVisible({timeout: loadTimeout});
      expect(new URL(page.url()).searchParams.get("layout")).toBe(filed.mixId);
    });
    checkedMap = true;
  }
  expect(checkedMap).toBe(true);
});

test("released expansion trial reconciles the ledger and the personal drawing", async ({page}) => {
  test.skip(process.env.MAP_PRODUCTION_CHECK !== "1", "Requires signed-in production records.");
  test.setTimeout(10 * 60_000);
  const timeout = 80_000;
  const portfolio = page.getByRole("region", {name:"Pipeline expansion results"});
  await page.goto("/selection-review?view=expansion", {waitUntil:"domcontentloaded", timeout});
  await expect(page.locator('meta[name="build-sha"]')).toHaveAttribute("content", process.env.E2E_EXPECTED_SHA!);
  await expect(portfolio).toBeVisible({timeout});
  // Use whatever is currently on file. Some portfolios legitimately have no expansion.
  const first = portfolio.getByRole("link", {name:"Open this trial on the map", includeHidden:true}).first();
  await expect.poll(async () => (await first.count()) > 0 || (await portfolio.getByRole("status").innerText()).includes("Complete"),
    {timeout:5 * 60_000}).toBe(true);
  if (!(await first.count())) {
    await expect(portfolio.getByRole("status")).toContainText("Complete");
    await expect(portfolio.getByRole("alert")).toHaveCount(0);
    return;
  }
  const mapUrl = new URL((await first.getAttribute("href"))!, page.url());
  const site = mapUrl.searchParams.get("spaceSite");
  expect(site).toBeTruthy();
  const source = await page.request.get("/api/data/space-options?" + new URLSearchParams({view:"expansion",site:site!}), {timeout});
  expect(source.ok()).toBe(true);
  const {rows} = await source.json() as {rows: import("../lib/spaces/pipelineExpansion").PipelineExpansionReview[]};
  const branch = rows[0]?.branches.find(item => item.snapshot === mapUrl.searchParams.get("expansion"));
  expect(branch).toBeDefined();
  const cost = branch!.cost;
  const expectedCost = cost.status === "priced" ?
    amounts(cost.base,2) + " base / " + (cost.high == null ? "Not priced" : amounts(cost.high,2)) + " higher" :
    cost.reason;
  expect(expectedCost).toBeTruthy();
  const target = page.locator(".expansion-trial").filter({has:page.locator('a[href="' + branch!.href + '"]')});
  await page.goto("/charging?" + new URLSearchParams({site:site!,expansion:"1"}), {waitUntil:"domcontentloaded",timeout});
  await expect(target).toBeVisible({timeout});
  await expect(target).toContainText(expectedCost!);
  await target.getByRole("link",{name:"Open this trial on the map"}).click();
  const personal = page.getByRole("region",{name:"Personal area combination"});
  await expect(personal).toContainText(branch!.stalls + " modeled stall", {timeout});
  const selected = page.getByTestId("map-spaces-workspace").locator(".expansion-trial");
  await expect(selected).toHaveCount(1, {timeout});
  await expect(selected).toContainText(expectedCost!);
});
