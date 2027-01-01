import { expect, test } from "@playwright/test";

const SITE = "/?funnel=pipeline&city=MIA&site=PIPE-MIA-0080&sheet=full";

for (const width of [1440, 390]) {
  test(`preview walk 2 covers duplicate notes, tables, pipeline columns, and phone chrome at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(SITE, { waitUntil: "domcontentloaded" });
    const card = page.locator("aside.site-record");
    await expect(card.getByTestId("decision-summary")).toBeVisible({ timeout: 30_000 });
    await expect(card.getByText("Checking contact…")).toHaveCount(0);
    await expect(card.getByText("No phone or email on file")).toBeVisible();

    const summaryNotes = await card.locator(".working-acquisition-layout p").allTextContents();
    const repeated = summaryNotes.filter((text, index) => text.trim() && summaryNotes.indexOf(text) !== index);
    expect(repeated).toEqual([]);

    await card.getByRole("tab", { name: "Financials", exact: true }).click();
    await expect(card.getByRole("tab", { name: "Financials", exact: true })).toHaveAttribute("aria-selected", "true");
    const financeNotes = await card.locator(".working-acquisition-layout p").allTextContents();
    expect(financeNotes.filter((text, index) => text.trim() && financeNotes.indexOf(text) !== index)).toEqual([]);
    await expect(card.getByText("The saved working layout stays labeled below.")).toHaveCount(0);

    await card.getByRole("tab", { name: "Layout", exact: true }).click();
    const table = card.getByTestId("layout-compare-table");
    if (await table.count()) {
      const overlap = await table.evaluate((node) => {
        const cells = [...node.querySelectorAll("th, td")];
        for (let i = 0; i < cells.length; i++) {
          const a = cells[i].getBoundingClientRect();
          for (let j = i + 1; j < cells.length; j++) {
            if (cells[i].parentElement !== cells[j].parentElement) continue;
            const b = cells[j].getBoundingClientRect();
            const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const tall = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (wide > 1 && tall > 1) return true;
          }
        }
        const head = node.querySelector("thead");
        const row = node.querySelector("tbody tr");
        if (!head || !row) return false;
        return head.getBoundingClientRect().bottom > row.getBoundingClientRect().top + 1 && getComputedStyle(head).position !== "sticky";
      });
      expect(overlap).toBe(false);
      if (width === 390) {
        const scroller = card.locator(".table-scroll").first();
        await expect(scroller).toBeVisible();
        const canScroll = await scroller.evaluate((node) => node.scrollWidth > node.clientWidth - 1 || getComputedStyle(node).overflowX === "auto");
        expect(canScroll).toBe(true);
      }
    }

    await card.getByRole("tab", { name: "Activity", exact: true }).click();
    const activity = card.getByRole("tab", { name: "Activity", exact: true });
    await expect(activity).toBeVisible();
    const clipped = await activity.evaluate((node) => {
      const rail = node.parentElement;
      if (!rail) return true;
      const tab = node.getBoundingClientRect();
      const box = rail.getBoundingClientRect();
      return tab.right > box.right + 1 || tab.left < box.left - 1;
    });
    expect(clipped).toBe(false);

    if (width === 390) {
      const gap = await page.evaluate(() => {
        const sheet = document.querySelector("aside.site-record, aside.drawer");
        const nav = document.querySelector(".workspace-jobs");
        if (!sheet || !nav) return 999;
        return nav.getBoundingClientRect().top - sheet.getBoundingClientRect().bottom;
      });
      expect(gap).toBeLessThanOrEqual(8);
      await card.getByRole("button", { name: "Close", exact: true }).click();
      await expect(card).toBeHidden();
      const scope = page.locator(".phone-view-row .workspace-scope");
      const toggle = page.locator(".phone-view-row .map-switch");
      await expect(scope).toBeVisible();
      await expect(toggle).toBeVisible();
      const overlap = await page.evaluate(() => {
        const a = document.querySelector(".phone-view-row .workspace-scope")?.getBoundingClientRect();
        const b = document.querySelector(".phone-view-row .map-switch")?.getBoundingClientRect();
        if (!a || !b) return true;
        return a.right > b.left + 1;
      });
      expect(overlap).toBe(false);
    }

    await page.goto("/?view=list&funnel=pipeline&city=PHX&pstage=all", { waitUntil: "domcontentloaded" });
    const list = page.getByTestId("pipeline-list");
    await expect(list).toBeVisible({ timeout: 30_000 });
    if (width === 1440) {
      await expect(list.getByRole("columnheader", { name: /Top risk/ })).toBeVisible();
      await expect(list.getByRole("columnheader", { name: /Next action/ })).toBeVisible();
      const fill = await list.getByTestId("sheet-grid").evaluate((node) => {
        const table = node.querySelector("table");
        if (!table) return 999;
        return node.clientWidth - table.getBoundingClientRect().width;
      });
      expect(fill).toBeLessThanOrEqual(2);
    }
  });

  test(`a failed site record load shows Retry at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.route("**/api/data/sites/**", (route) => route.fulfill({ status: 500, body: "unavailable" }));
    await page.goto(SITE, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("site-retry").first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: "Retry site record" }).first()).toBeVisible();
  });
}
