import { expect, test } from "@playwright/test";
import { EXCLUDED_SITE_ID } from "../lib/alerts/excluded";
import { useLocalActionMap } from "./action-map";

test("opening Ask from a property waits for the matching site and sends only the submitted question", async ({ page }) => {
  const target = "PIPE-PHX-0004";
  const password = process.env.E2E_PASSWORD || "e2e-pass-actions";
  expect((await page.request.post("/api/login", { data: {username: "viewer", password} })).status()).toBe(200);
  await useLocalActionMap(page);
  await page.route("**/api/ask/status", route => route.fulfill({ json: { ready: true } }));
  const submissions: unknown[] = [];
  await page.route("**/api/ask", route => {
    submissions.push(route.request().postDataJSON());
    return route.fulfill({ contentType: "text/event-stream", body: 'data: {"done":true,"text":"Synthetic answer.","sources":[]}\n\n' });
  });
  await page.goto("/properties/" + target);
  const launch = page.getByRole("link", { name: "Ask about this site", exact: true });
  await expect(launch).toBeVisible();
  const link = await launch.getAttribute("href");
  expect(link).toBeTruthy();
  const intent = new URL(link!, page.url());
  expect([...intent.searchParams.entries()].sort()).toEqual([["askSite", target], ["city", "PHX"], ["site", target]]);
  await launch.click();
  const panel = page.getByTestId("ask-panel");
  await expect(panel).toBeVisible();
  await expect(page).toHaveURL(url => url.searchParams.get("site") === target && !url.searchParams.has("askSite"));
  await expect(panel.getByTestId("ask-chip")).toContainText(/Example .*PHX 4/i);
  const composer = panel.getByTestId("ask-composer");
  await expect(composer).toHaveAttribute("placeholder", "Ask about this site");
  const question = "What observations are recorded for this example site?";
  await composer.fill(question);
  expect(submissions).toEqual([]);
  await panel.getByRole("button", { name: "Ask", exact: true }).click();
  await expect.poll(() => submissions).toEqual([{question, siteId: target}]);
  await expect(panel).toContainText("Synthetic answer.");

  for (const query of [{site: target, askSite: "PIPE-PHX-0005"}, {site: EXCLUDED_SITE_ID, askSite: EXCLUDED_SITE_ID}, {askSite: target}]) {
    const params = new URLSearchParams({city:"PHX", askSite:query.askSite});
    if (query.site) params.set("site",query.site);
    await page.goto("/?" + params);
    await expect(page.getByTestId("ask-open")).toBeVisible();
    if (query.site === target) await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", target);
    await expect(page.getByTestId("ask-panel")).toHaveCount(0);
  }
  expect(submissions).toHaveLength(1);
});
