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
  await test.step("Open published acquisition review", async () => {
    await page.goto("/selection-review?view=shared", {waitUntil: "domcontentloaded", timeout: loadTimeout});
  });
  await test.step("Check published acquisition revision", async () => {
    await expect(page.locator('meta[name="build-sha"]')).toHaveAttribute("content", process.env.E2E_EXPECTED_SHA!);
  });
  await test.step("Check published acquisition count", async () => {
    await expect(page.getByRole("heading", {name:"Shared acquisition review", exact:true})).toBeVisible();
    await expect(cards).toHaveCount(expected.length, {timeout: loadTimeout});
  });
  await test.step("Check published acquisition order", async () => {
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
      expect(ledgerUrl.searchParams.get("layoutRevision")).toBe(working?.layoutRevision ?? null);
      expect(ledgerUrl.hash).toBe("#cost");
      if (working?.status === "priced") await expect(card.locator(".shortlist-metrics dd a").first()).toHaveAttribute("href", ledgerHref!);

      const mapLink = card.getByRole("link", {name:"Open parcel drawing"});
      if (working?.drawingAvailable) {
        const mapUrl = new URL((await mapLink.getAttribute("href"))!, page.url());
        expect(mapUrl.searchParams.get("spaceSite")).toBe(item.row.id);
        expect(mapUrl.searchParams.get("mix")).toBe(filed.mixId);
        expect(mapUrl.searchParams.get("spaceRevision")).toBe(working.layoutRevision ?? null);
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
        // The cost ledger is open at #cost and starts at the same headline as the shared summary.
        await expect(page.locator("#cost details")).toHaveJSProperty("open", true, {timeout: loadTimeout});
        await expect(page.locator("#cost .screen-result strong")).toContainText(amounts(working.baseCost, 2));
        await expect(ledger.locator(".short-case-costs dd")).toHaveText([
          amounts(working.baseCost, 2) + " / charge",
          working.higherCost == null ? "Unpriced" : amounts(working.higherCost, 2) + " / charge",
        ]);
        // The operating assumptions and the labeled higher estimate sit on the same page, and there is no separate detailed case.
        await expect(page.getByRole("region", {name:"Operating assumptions"})).toContainText("Assumed (workbook calibration)");
        if (working.higherUtility == null) await expect(page.locator("#cost")).toContainText("+50% estimate");
        await expect(page.getByRole("link", {name:"Open detailed operating case"})).toHaveCount(0);
      } else {
        const cost = page.locator("#cost");
        await expect(cost.getByRole("status").filter({hasText:working.reason})).toBeVisible();
        await expect(cost.locator(".short-case-costs dd")).toHaveText([amounts(null,2),amounts(null,2)]);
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
      await ledger.getByRole("link", {name:"Open the " + filed.stalls + "-stall drawing"}).first().click();
      await expect(map.locator(".assessed-mix strong")).toHaveText("Shared acquisition layout", {timeout: loadTimeout});
      await expect(map.getByText(filed.stalls + " stalls sketched", {exact:true})).toBeVisible();
    });
    await test.step("Return from parcel to its filed ledger", async () => {
      const returnLink = map.getByRole("link", {name:"See shared cost assumptions", exact:true});
      const href = (await returnLink.getAttribute("href"))!;
      const url = new URL(href, page.url());
      expect(url.searchParams.get("site")).toBe(item.row.id);
      expect(url.searchParams.get("basis")).toBe("working");
      expect(url.searchParams.get("layout")).toBe(filed.mixId);
      expect(url.searchParams.get("layoutRevision")).toBe(working.layoutRevision ?? null);
      expect(url.hash).toBe("#cost");
      expect(new URL(url.searchParams.get("returnTo")!, page.url()).searchParams.get("mix")).toBe(filed.mixId);
      if (working.status === "priced") await expect(map.locator(".mix-price a")).toHaveAttribute("href", href);
      await returnLink.click();
      await expect(ledger).toBeVisible({timeout: loadTimeout});
      if (working.baseCost != null) await expect(page.locator("#cost")).toContainText(amounts(working.baseCost, 2));
    });
    checkedMap = true;
  }
  expect(checkedMap).toBe(true);
});
