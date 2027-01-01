import { expect, test } from "@playwright/test";

for (const width of [1440, 390]) {
  test(`Map and List switch both ways at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/?funnel=pipeline&city=MIA", { waitUntil: "domcontentloaded" });
    const toggle = page.getByRole("group", { name: "Map or list" }).filter({ visible: true });
    await expect(toggle.getByRole("button", { name: "Map", exact: true })).toBeVisible({ timeout: 30_000 });
    await toggle.getByRole("button", { name: "List", exact: true }).click();
    await expect(page).toHaveURL(/view=list/);
    await expect(page.getByTestId("pipeline-list")).toBeVisible();
    await toggle.getByRole("button", { name: "Map", exact: true }).click();
    await expect(page).not.toHaveURL(/view=list/);
    await expect(page.locator(".maplibregl-canvas")).toBeVisible();
  });
}

test("desktop More closes on Pipeline and on an outside click", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "The header More menu is desktop only.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?funnel=pipeline&city=MIA", { waitUntil: "domcontentloaded" });
  const more = page.locator(".more-wrap.only-desktop").getByRole("button", { name: "More", exact: true });
  await expect(more).toBeVisible({ timeout: 30_000 });
  await more.click();
  await expect(page.locator(".more-wrap.only-desktop").getByRole("menu")).toBeVisible();
  await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "Pipeline", exact: true }).click();
  await expect(page.locator(".more-wrap.only-desktop").getByRole("menu")).toHaveCount(0);
  await more.click();
  await expect(page.locator(".more-wrap.only-desktop").getByRole("menu")).toBeVisible();
  await page.getByRole("button", { name: "Close menu" }).click();
  await expect(page.locator(".more-wrap.only-desktop").getByRole("menu")).toHaveCount(0);
});

test("phone Back closes More and the market selector without leaving the list", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "Phone overlay Back is a phone behavior.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=list&funnel=pipeline&city=MIA&pstage=all", { waitUntil: "domcontentloaded" });
  const list = page.getByTestId("pipeline-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  const listUrl = page.url();

  await page.evaluate(() => { (window as Window & { __phoneStay?: number }).__phoneStay = 1; });
  await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true }).click();
  await expect(page.locator(".workspace-more-menu")).toBeVisible();
  await page.goBack();
  await expect(page.locator(".workspace-more-menu")).toHaveCount(0);
  await expect(list).toBeVisible();
  expect(page.url()).toBe(listUrl);
  expect(await page.evaluate(() => (window as Window & { __phoneStay?: number }).__phoneStay)).toBe(1);

  await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true }).click();
  await expect(page.locator(".workspace-more-menu")).toBeVisible();
  await page.getByRole("button", { name: "Pipeline", exact: true }).click();
  await expect(page.locator(".workspace-more-menu")).toHaveCount(0);
  expect(page.url()).toContain("city=MIA");
  await page.goto("/?view=list&funnel=pipeline&city=MIA&pstage=all", { waitUntil: "domcontentloaded" });
  await expect(list).toBeVisible({ timeout: 30_000 });

  await page.evaluate(() => { (window as Window & { __phoneStay?: number }).__phoneStay = 1; });
  await page.locator(".phone-view-row .workspace-scope").click();
  await expect(page.locator("#workspace-scope")).toBeVisible();
  await page.goBack();
  await expect(page.locator(".shell")).not.toHaveClass(/steps-open/);
  await expect(list).toBeVisible();
  expect(page.url()).toContain("city=MIA");
  expect(await page.evaluate(() => (window as Window & { __phoneStay?: number }).__phoneStay)).toBe(1);

  await page.locator(".phone-view-row .workspace-scope").click();
  await page.getByTestId("market-PHX").click();
  await page.waitForURL(/city=PHX/);
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "PHX");
  await page.locator(".phone-view-row .workspace-scope").click();
  await page.getByTestId("market-MIA").click();
  await page.waitForURL(/city=MIA/);
  await expect(list).toBeVisible();
  const card = page.getByTestId("phone-cards").locator("button.list-row").first();
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator("aside.site-record")).toBeVisible({ timeout: 30_000 });
  await page.waitForURL(/city=MIA.*[?&]site=|[?&]site=.*city=MIA/);
  expect(page.url()).not.toMatch(/menu=|overlay=/);
  await page.goBack();
  await expect(page.locator("aside.site-record")).toBeHidden();
  await expect(list).toBeVisible();
  expect(page.url()).toContain("city=MIA");
  expect(page.url()).not.toMatch(/[?&]site=/);
});

test("phone market switch then site then Back returns to that market", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "Phone overlay Back is a phone behavior.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=list&funnel=pipeline&city=PHX&pstage=all", { waitUntil: "domcontentloaded" });
  const list = page.getByTestId("pipeline-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => { (window as Window & { __phoneStay?: number }).__phoneStay = 1; });
  await page.locator(".phone-view-row .workspace-scope").click();
  await page.getByTestId("market-MIA").click();
  await page.waitForURL(/city=MIA/);
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "MIA");
  const card = page.getByTestId("phone-cards").locator("button.list-row").first();
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.locator("aside.site-record")).toBeVisible({ timeout: 30_000 });
  await page.waitForURL(/city=MIA.*[?&]site=|[?&]site=.*city=MIA/);
  expect(page.url()).not.toContain("city=PHX");
  await page.goBack();
  await expect(page.locator("aside.site-record")).toBeHidden();
  await expect(list).toBeVisible();
  expect(page.url()).toContain("city=MIA");
  expect(page.url()).not.toMatch(/[?&]site=/);
  expect(await page.evaluate(() => (window as Window & { __phoneStay?: number }).__phoneStay)).toBe(1);
  await page.goBack();
  await page.waitForURL(/city=PHX/);
  expect(page.url()).not.toMatch(/[?&]site=/);
});

test("phone More then Compare then Back returns to the current market", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "Phone overlay Back is a phone behavior.");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?view=list&funnel=pipeline&city=MIA&pstage=all", { waitUntil: "domcontentloaded" });
  const list = page.getByTestId("pipeline-list");
  await expect(list).toBeVisible({ timeout: 30_000 });
  await page.locator(".phone-view-row .workspace-scope").click();
  await page.getByTestId("market-PHX").click();
  await page.waitForURL(/city=PHX/);
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "PHX");
  await page.evaluate(() => { (window as Window & { __phoneStay?: number }).__phoneStay = 1; });
  await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Compare" }).click();
  await page.waitForURL(/selectCompare=1/);
  expect(page.url()).toContain("city=PHX");
  expect(page.url()).not.toContain("city=MIA");
  await page.goBack();
  await expect(list).toBeVisible();
  expect(page.url()).toContain("city=PHX");
  expect(page.url()).not.toMatch(/selectCompare=/);
  expect(await page.evaluate(() => (window as Window & { __phoneStay?: number }).__phoneStay)).toBe(1);

  await page.goto("/?view=list&funnel=pipeline&city=PHX&pstage=all", { waitUntil: "domcontentloaded" });
  await expect(list).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => { (window as Window & { __phoneStay?: number }).__phoneStay = 1; });
  await page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Compare" }).click();
  await page.waitForURL(/selectCompare=1/);
  expect(page.url()).toContain("city=PHX");
  await page.goBack();
  await expect(list).toBeVisible();
  expect(page.url()).toContain("city=PHX");
  expect(page.url()).not.toMatch(/selectCompare=/);
  expect(await page.evaluate(() => (window as Window & { __phoneStay?: number }).__phoneStay)).toBe(1);
});
