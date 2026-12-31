import { useLocalActionMap } from "./action-map";
import { randomUUID } from "node:crypto";
import { initialCase } from "../lib/charging/model";
import type { SelectionRow } from "../lib/selection/screen";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { withConnectionString } from "../lib/actions/db";
import { migrate } from "../lib/actions/migrate";
import { publishSnapshot, selectLive } from "../lib/snapshot/store";

const password = process.env.E2E_PASSWORD || "e2e-pass-actions";
const site = "PHX-U180";
const deal = "PIPE-PHX-0008";
const teamNote = "Under 4 stalls fit. Waiting on an NDA. The offer covers charging and utility bills.";

test.describe.configure({ mode: "serial" });

async function login(request: import("@playwright/test").APIRequestContext, username: string) {
  const response = await request.post("/api/login", { data: { username, password } });
  expect(response.ok()).toBeTruthy();
}

async function phoneSheet(page: import("@playwright/test").Page) {
  if ((page.viewportSize()?.width ?? 1440) >= 768) return;
  const next = new URL(page.url());
  next.searchParams.set("sheet", "half");
  next.searchParams.set("panel", "discussion");
  await page.goto(next.toString());
  await page.getByTestId("panel-tab-discussion").click();
}

async function openAs(page: import("@playwright/test").Page, username: string, path: string) {
  await login(page.request, username);
  await useLocalActionMap(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
}

async function openDiscussion(page: import("@playwright/test").Page, id: string) {
  await expect(page.locator("aside.drawer")).toContainText(id);
  const discussion = page.getByTestId("panel-tab-discussion");
  await expect(discussion).toBeVisible();
  await discussion.click();
  await expect(discussion).toHaveAttribute("aria-selected", "true");
}

async function discussionInView(page: import("@playwright/test").Page, id: string) {
  const drawer = page.locator("aside.drawer");
  await expect(drawer).toHaveAttribute("data-record", id);
  // Overview and Site fit each render the supporting figures.
  await expect(page.getByTestId("key-strip")).toHaveCount(2);
  await page.waitForTimeout(1200);
  const discussion = page.getByRole("tab", { name: "Diligence" });
  await expect(discussion).toHaveAttribute("aria-selected", "true");
  await expect(discussion).toBeInViewport();
}

async function mapFillsFrame(page: import("@playwright/test").Page) {
  await expect.poll(async () => page.evaluate(() => {
    const map = document.querySelector(".map");
    const canvas = map?.querySelector("canvas");
    if (!map || !canvas || map.clientWidth < 80 || map.clientHeight < 80) return 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const close = Math.abs(canvas.width - map.clientWidth * ratio) < 8
      && Math.abs(canvas.height - map.clientHeight * ratio) < 8;
    return close ? canvas.width : 0;
  })).toBeGreaterThan(80);
}

test("a cold desktop discussion link scrolls to Discussion", async ({ page }) => {
  await openAs(page, "contributor", "/?site=PIPE-PHX-0008&panel=discussion");
  await discussionInView(page, "PIPE-PHX-0008");
});

test("a cold phone discussion link scrolls to Discussion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?site=PIPE-PHX-0008&panel=discussion");
  await expect(page.locator(".shell")).toHaveClass(/sheet-full/);
  await discussionInView(page, "PIPE-PHX-0008");
});

test("a cold phone proposal link opens the full sheet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?site=PIPE-PHX-0008&panel=proposal");
  await expect(page.locator(".shell")).toHaveClass(/sheet-full/);
  // Overview and Site fit each render the supporting figures.
  await expect(page.getByTestId("key-strip")).toHaveCount(2);
  await expect(page.getByTestId("next-step")).toBeInViewport();
  await expect(page.getByTestId("next-step")).toHaveAttribute("data-panel", "proposal");
});

for (const width of [1440, 390]) {
  test(`a reviewer saves an internal LOI and previews separate packets at ${width}px`, async ({ page, request, baseURL }) => {
    test.skip(process.env.E2E_ACTIONS !== "1" || new URL(baseURL!).hostname !== "127.0.0.1", "Uses the local test database only.");
    await page.setViewportSize({ width, height: 844 });
    await openAs(page, "reviewer", `/?site=${deal}&panel=discussion&sheet=full`);
    const tab = page.getByTestId("panel-tab-loi");
    await tab.click();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(tab).toBeInViewport();
    const editor = page.getByTestId("loi-workspace");
    const button = (name: string) => editor.getByRole("button", { name, exact: true });
    const decision = `Review the synthetic access plan at ${width}px.`;
    await editor.getByLabel(/^(Opening price|Starting rent \/ mo)$/).fill("12345");
    await editor.getByLabel("Decision requested").fill(decision);
    if (process.env.PROPERTY_RESEARCH_SCREENSHOTS === "1") {
      await mkdir("review-shots/property-research", {recursive:true});
      await editor.getByRole("heading",{name:"Negotiating position"}).scrollIntoViewIfNeeded();
      await page.screenshot({path:"review-shots/property-research/loi-"+width+".png"});
    }
    await button("Operations").click();
    await editor.getByLabel("Net power work").fill("2100");
    await button("Downside").click();
    await editor.getByLabel("Net power work").fill("3100");
    await button("Diligence").click();
    await editor.getByLabel("Stall evidence").selectOption("Drawn");
    await button("Save revision").click();
    await expect(editor).toContainText(/Revision \d+ saved\. No approval or outreach\./);

    const path = "/api/loi?site=" + deal;
    const saved = await (await page.request.get(path)).json();
    expect(saved.data.decision).toBe(decision);
    expect(saved.data.options[saved.data.selected]).toMatchObject({
      base: { price: 12345, upgrade: 2100 }, stress: { upgrade: 3100 }, fit: "Drawn",
    });
    await login(request, "viewer");
    expect((await request.get(path)).status()).toBe(403);

    await page.reload();
    await expect(editor.getByLabel("Decision requested")).toHaveValue(decision);
    await button("Packet").click();
    for (const name of ["Decision memo", "Slide deck", "Seller draft"]) {
      await button(name).click();
      const preview = page.getByRole("dialog", { name, exact: true });
      const content = preview.frameLocator("iframe").locator("body");
      if (name === "Seller draft") {
        await expect(content).toContainText("No authority to issue");
        await expect(content).not.toContainText(decision);
        await expect(content).not.toContainText(deal);
      } else {
        await expect(content).toContainText(decision);
      }
      if (name === "Slide deck") {
        const pages = content.locator("article > section");
        await expect(pages.nth(1).locator("h1")).toHaveText("Site layout and visit findings");
        await expect(pages.nth(2).locator("h1")).toHaveText("Site photographs");
        await expect(pages.nth(3).locator("h1")).toHaveText("Cost per charge at the proposed opening");
        await expect(pages.nth(4).locator("h1")).toContainText("power upgrades");
        await expect(pages.nth(5)).toContainText("Utility request and available power");
        await expect(pages.nth(6)).toContainText(decision);
        await expect(pages.nth(7).locator("h1")).toHaveText("Appendix");
        // Wide matrices can scroll within their own frame on a phone.
        expect(await content.evaluate(body => body.scrollWidth <= body.clientWidth + 1)).toBe(true);
      }
      await preview.getByRole("button", { name: "Close preview" }).click();
    }
  });
}

test("a cold Las Vegas discussion link centers the map", async ({ page }) => {
  await openAs(page, "contributor", "/?site=PIPE-LAS-0073&panel=discussion");
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "LAS");
  await discussionInView(page, "PIPE-LAS-0073");
  await mapFillsFrame(page);
  const vegas = page.locator(".map");
  await expect(vegas).toHaveAttribute("data-centered", "PIPE-LAS-0073");
  expect(Number(await vegas.getAttribute("data-lng"))).toBeLessThan(-114);
});

test("a cold Miami discussion link centers the map", async ({ page }) => {
  await openAs(page, "contributor", "/?site=PIPE-MIA-0080&panel=discussion");
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "MIA");
  await discussionInView(page, "PIPE-MIA-0080");
  await mapFillsFrame(page);
  const miami = page.locator(".map");
  await expect(miami).toHaveAttribute("data-centered", "PIPE-MIA-0080");
  const lng = Number(await miami.getAttribute("data-lng"));
  expect(lng).toBeGreaterThan(-81.5);
  expect(lng).toBeLessThan(-79.5);
});

for (const width of [1024, 1280]) {
  test(`a cold review link for a dropped site leaves review at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    let reviewQueueSettled = false;
    await page.route("**/api/queue**", async (route) => {
      if (!page.url().includes("view=review")) {
        await route.continue();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 2500));
      reviewQueueSettled = true;
      await route.continue();
    });
    await openAs(page, "contributor", "/?view=review&site=PIPE-MIA-0079");
    await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", "PIPE-MIA-0079");
    await expect(page.getByTestId("review-bar")).toHaveCount(0, { timeout: 2000 });
    expect(reviewQueueSettled).toBe(false);
    await expect(page.locator(".review-rail")).toHaveCount(0);
    await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
    await expect.poll(() => page.url()).not.toMatch(/view=review|review=1/);
    await expect.poll(() => page.url()).toMatch(/funnel=pipeline/);
    await expect.poll(() => page.url()).toMatch(/pstage=dropped/);
    await mapFillsFrame(page);
    await page.waitForTimeout(800);
    await expect(page.getByTestId("review-bar")).toHaveCount(0);
    await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
    await expect.poll(() => page.url()).not.toMatch(/view=review|review=1/);
  });
}

test("a cold in-queue review link highlights that row", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openAs(page, "contributor", "/?view=review&site=PIPE-LAS-0073");
  await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", "PIPE-LAS-0073");
  await expect(page.locator(".shell")).toHaveClass(/reviewing/);
  await expect(page.locator(".shell")).toHaveAttribute("data-city", "LAS");
  await expect(page.getByTestId("review-position")).toContainText(/\d+ of \d+/);
  const highlighted = page.locator(".review-row.on");
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toContainText("Example Car wash LAS 73");
  await expect.poll(() => page.url()).toMatch(/city=LAS/);
  await expect.poll(() => page.url()).toMatch(/review=1/);
  await expect.poll(() => page.url()).not.toMatch(/view=review/);
  await expect(page.getByTestId("queue-count")).not.toHaveText("0");
  await expect.poll(async () => page.evaluate(() => {
    const map = (window as unknown as { __sitesMap?: { project: (lnglat: [number, number]) => { x: number }; getContainer: () => HTMLElement } }).__sitesMap;
    const node = document.querySelector(".map");
    const drawer = document.querySelector("aside.drawer");
    if (!map || !node || !drawer) return -1;
    const lng = Number(node.getAttribute("data-lng"));
    const lat = Number(node.getAttribute("data-lat"));
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return -1;
    const point = map.project([lng, lat]);
    const canvas = map.getContainer().getBoundingClientRect();
    const panel = drawer.getBoundingClientRect();
    const visibleRight = panel.left - canvas.left;
    if (visibleRight < 120) return -1;
    return Math.abs(point.x - visibleRight / 2);
  })).toBeLessThan(70);
});

test("a review link highlights that site, or leaves review when it is not queued", async ({ page }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (/cannot fit within canvas/i.test(message.text())) errors.push(message.text());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?review=1");
  await expect(page.getByTestId("review-bar")).toBeVisible();
  await page.waitForTimeout(1200);
  expect(errors).toEqual([]);

  await page.setViewportSize({ width: 1440, height: 900 });
  const response = await page.request.get("/api/queue?market=all&stage=any&viable=1");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { items?: { siteId: string; name?: string }[] };
  const items = (body.items || []).filter((item) => item.siteId);
  expect(items.length).toBeGreaterThan(1);
  const target = items[items.length - 1];
  await page.goto(`/?view=review&site=${target.siteId}`);
  await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", target.siteId);
  await expect(page.locator(".shell")).toHaveClass(/reviewing/);
  const highlighted = page.locator(".review-row.on");
  await expect(highlighted).toHaveCount(1);
  if (target.name) await expect(highlighted).toContainText(target.name);

  await page.goto("/?view=review&site=PIPE-MIA-0079&panel=discussion");
  await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", "PIPE-MIA-0079");
  await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
  await expect(page.getByTestId("review-bar")).toHaveCount(0);
  await expect(page.getByTestId("panel-tab-discussion")).toBeInViewport();
});

test("a suggested draft links to that site", async ({ page, request }) => {
  await login(request, "contributor");
  const note = await request.post("/api/actions/notes", {
    data: { targetKind: "site", targetId: site, body: "The frontage needs another look." },
  });
  expect(note.status()).toBe(201);
  const root = ((await note.json()) as { note: { id: string } }).note;
  await page.route("**/api/actions/status", (route) => route.fulfill({
    json: { enabled: true, actionRole: "reviewer", username: "jaideep" },
  }));
  await page.route("**/api/actions/recommendations**", (route) => route.fulfill({
    json: {
      recommendations: [{
        id: "rec-link",
        kind: "reply",
        draftText: "The driveway is the tight part.",
        decision: "none",
        rationale: "It answers the note about the frontage.",
        sources: [{ label: "Discussion", url: `/?site=${site}&panel=discussion`, ref: null }],
        confidence: "medium",
        threadKey: `note:${root.id}`,
        proposalId: null,
        siteId: deal,
        siteUrl: `/?site=${deal}&panel=discussion`,
      }],
    },
  }));
  await openAs(page, "contributor", `/?site=${site}&panel=discussion`);
  const link = page.getByTestId("suggested-site");
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute("href", `/?site=${deal}&panel=discussion`);
  await link.click();
  await expect(page.locator("aside.drawer")).toHaveAttribute("data-record", deal);
  await expect(page.getByTestId("panel-tab-discussion")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("record-actions")).toBeVisible();
});

test("viewer is read only on the server and in the card", async ({ page, request }) => {
  await login(request, "viewer");
  const note = await request.post("/api/actions/notes", {
    data: { targetKind: "site", targetId: site, body: "A plain research note." },
  });
  expect(note.status()).toBe(403);
  const suggestion = await request.post("/api/actions/suggestions", {
    data: { targetKind: "deal", targetId: deal, field: "stage", proposedValue: "Dropped", reason: "Too small." },
  });
  expect(suggestion.status()).toBe(403);
  const decision = await request.post("/api/actions/suggestions/not-a-real-id", { data: { status: "accepted" } });
  expect(decision.status()).toBe(403);

  await openAs(page, "viewer", `/?site=${site}&panel=discussion`);
  await openDiscussion(page, site);
  await expect(page.getByText("Notes are read only for this login.")).toBeVisible();
  await expect(page.getByTestId("suggest-change")).toHaveCount(0);
  await mkdir("review-shots", { recursive: true });
  await page.getByTestId("record-actions").screenshot({ path: "review-shots/actions-viewer-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await phoneSheet(page);
  await page.getByTestId("record-actions").screenshot({ path: "review-shots/actions-viewer-mobile.png" });
});

test("a comment with team language is stored", async ({ page, request }) => {
  await login(request, "contributor");
  const response = await request.post("/api/actions/notes", {
    data: { targetKind: "site", targetId: site, body: teamNote },
  });
  expect(response.status()).toBe(201);
  const payload = (await response.json()) as { note?: { body?: string } };
  expect(payload.note?.body).toBe(teamNote);

  await openAs(page, "contributor", `/?site=${site}`);
  await page.getByTestId("panel-tab-discussion").click();
  await expect(page.getByTestId("note-body")).toBeVisible();
  await expect(page.getByRole("button", { name: "Comment" })).toBeVisible();
  await expect(page.getByText(teamNote)).toBeVisible();
  await mkdir("review-shots", { recursive: true });
  await page.getByTestId("record-actions").screenshot({ path: "review-shots/actions-contributor-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await phoneSheet(page);
  await page.getByTestId("record-actions").screenshot({ path: "review-shots/actions-contributor-mobile.png" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId("note-body").fill("The power details and the hold can stay in one comment.");
  await page.getByRole("button", { name: "Comment" }).click();
  await expect(page.getByTestId("note-threads").getByText("The power details and the hold can stay in one comment.")).toBeVisible();
  await expect(page.getByTestId("action-error")).toHaveCount(0);
});

test("a reviewer accepting a stage change overlays the map and leaves the workbook file alone", async ({ page, request }) => {
  await login(request, "contributor");
  const before = await request.get("/api/data/deals");
  expect(before.ok()).toBeTruthy();
  const catalog = (await before.json()) as { features?: { properties?: { deal_id?: string; stage?: string; kind?: string } }[] };
  const openDeal = (catalog.features || [])
    .map((item) => item.properties)
    .find((row) => row?.kind === "pipeline" && row.deal_id && row.stage && row.stage !== "Dropped");
  expect(openDeal?.deal_id, "a pipeline deal that is not already Dropped").toBeTruthy();
  const targetId = openDeal!.deal_id!;
  const fileStage = generatedDeal(targetId)?.stage;
  const proposed = "Dropped";
  const created = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId,
      field: "stage",
      proposedValue: proposed,
      reason: "The lot is smaller than the screen requires.",
    },
  });
  expect(created.status()).toBe(201);
  const suggestion = ((await created.json()) as { suggestion: { id: string; status: string } }).suggestion;
  expect(suggestion.status).toBe("open");

  await login(request, "reviewer");
  const accepted = await request.post(`/api/actions/suggestions/${suggestion.id}`, { data: { status: "accepted" } });
  expect(accepted.ok()).toBeTruthy();
  const decision = (await accepted.json()) as { suggestion: { status: string } };
  expect(decision.suggestion.status).toBe("accepted");
  const stored = generatedDeal(targetId);
  expect(stored?.stage).toBe(fileStage);
  const after = await request.get("/api/data/deals");
  const live = dealProps(await after.json(), targetId);
  expect(live?.stage).toBe("Dropped");
  expect(live?.stage_group).toBe("dropped");
  expect(live?.stage_pending).toMatch(/Moved to Dropped by Reviewer, waiting for workbook/);
  expect(generatedDeal(targetId)?.stage).toBe(fileStage);

  await openAs(page, "reviewer", `/?site=${targetId}`);
  await page.getByTestId("panel-tab-discussion").click();
  await expect(page.getByTestId("record-actions")).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Suggestions" }).click();
  await expect(page.getByTestId("suggestions-panel")).toBeVisible();
  const panel = page.getByTestId("suggestions-panel");
  await page.getByRole("button", { name: "accepted", exact: true }).click();
  await expect(panel).toContainText(proposed);
  await expect(panel).toContainText(targetId);
  await expect(panel).not.toContainText("Nothing in this filter.");
  await page.getByTestId("suggestions-panel").screenshot({ path: "review-shots/actions-suggestions-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId("suggestions-panel").screenshot({ path: "review-shots/actions-suggestions-mobile.png" });
});

test("a contributor can reply, and a non-reviewer cannot approve a next step", async ({ page, request }) => {
  await login(request, "contributor");
  const note = await request.post("/api/actions/notes", {
    data: { targetKind: "site", targetId: site, body: "The frontage needs another look." },
  });
  expect(note.status()).toBe(201);
  const root = ((await note.json()) as { note: { id: string } }).note;
  const reply = await request.post("/api/actions/notes", {
    data: { targetKind: "site", targetId: site, parentId: root.id, body: "The driveway is the tight part." },
  });
  expect(reply.status()).toBe(201);

  const proposal = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "site",
      targetId: site,
      field: "proposed_next_step",
      title: "Ask the broker for the sales package",
      targetOn: "2026-11-20",
      ownerId: "contributor",
    },
  });
  expect(proposal.status()).toBe(201);
  const created = ((await proposal.json()) as { suggestion: { id: string } }).suggestion;
  const denied = await request.post(`/api/actions/suggestions/${created.id}`, { data: { status: "accepted" } });
  expect(denied.status()).toBe(403);

  await openAs(page, "contributor", `/?site=${site}&panel=discussion`);
  await openDiscussion(page, site);
  await expect(page.getByTestId("note-threads")).toContainText("The driveway is the tight part.");
  await page.getByTestId("note-threads").screenshot({ path: "review-shots/actions-thread-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await phoneSheet(page);
  await page.getByTestId("note-threads").screenshot({ path: "review-shots/actions-thread-mobile.png" });
});

test("a reviewer approval shows the next step on the card", async ({ page, request }) => {
  await login(request, "contributor");
  const proposalResponse = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "site",
      targetId: site,
      field: "proposed_next_step",
      title: "Ask the broker for the sales package",
      targetOn: "2026-11-20",
      ownerId: "contributor",
    },
  });
  expect(proposalResponse.status()).toBe(201);
  const proposal = ((await proposalResponse.json()) as { suggestion: { id: string } }).suggestion;
  const before = await request.get("/api/data/deals");
  const beforeBody = await before.text();
  await login(request, "reviewer");
  const accepted = await request.post(`/api/actions/suggestions/${proposal.id}`, { data: { status: "accepted", note: "Approved." } });
  expect(accepted.ok()).toBeTruthy();
  const after = await request.get("/api/data/deals");
  expect(await after.text()).toBe(beforeBody);

  await openAs(page, "reviewer", `/?site=${site}`);
  await page.getByTestId("panel-tab-discussion").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const next = page.getByTestId("next-step");
  await expect(next).toContainText("Ask the broker for the sales package");
  await expect(next).toContainText("Nov 20");
  await next.screenshot({ path: "review-shots/actions-next-step-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await phoneSheet(page);
  await next.screenshot({ path: "review-shots/actions-next-step-mobile.png" });
});

test("discussion stays a comment box, and a reviewer can accept a knock off", async ({ page, request }) => {
  const target = "PIPE-PHX-0004";
  await login(request, "contributor");
  await openAs(page, "contributor", `/?funnel=pipeline&site=${target}`);
  await page.getByTestId("panel-tab-discussion").click();
  await expect(page.getByRole("checkbox", { name: "Propose next step" })).toHaveCount(0);
  const dealChanges = page.getByTestId("next-step").locator("summary", { hasText: "Deal changes" });
  await expect(dealChanges).toBeVisible();
  await dealChanges.click();
  await page.getByTestId("next-step").getByRole("button", { name: "Drop with a reason" }).click();
  await page.getByTestId("drop-reason").getByRole("button", { name: "Sold to another buyer" }).click();
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(page.getByTestId("proposed-next-step")).toContainText("Drop from pipeline");
  await expect(page.getByTestId("proposed-next-step")).toContainText("Awaiting approval");

  await openAs(page, "reviewer", `/?funnel=pipeline&site=${target}`);
  await page.getByRole("tab", { name: "Diligence", exact: true }).click();
  const card = page.getByTestId("proposed-next-step");
  await expect(card.getByRole("button", { name: "Send" })).toBeVisible();
  const storedStage = generatedDeal(target)?.stage;
  await card.getByRole("button", { name: "Send" }).click();
  await expect(page.getByTestId("next-step")).toContainText("Drop from pipeline");
  await expect(page.getByTestId("next-step")).toContainText("Dropped");
  await expect(page.locator("aside.drawer").getByTestId("stage-pending").first()).toContainText("Moved to Dropped by Reviewer, waiting for workbook");
  const bringBack = page.getByTestId("bring-back-dropped");
  await bringBack.scrollIntoViewIfNeeded();
  await expect(bringBack).toBeVisible();
  const after = await request.get("/api/data/deals");
  const live = dealProps(await after.json(), target);
  expect(live?.stage_group).toBe("dropped");
  expect(live?.stage).toBe("Dropped");
  expect(generatedDeal(target)?.stage).toBe(storedStage);
  expect(storedStage).not.toBe("Dropped");
});

test("an approved stage move shows on the open card without a reload", async ({ page, request }) => {
  await login(request, "reviewer");
  const catalog = await request.get("/api/data/deals");
  expect(catalog.ok()).toBeTruthy();
  const rows = ((await catalog.json()) as { features?: { properties?: { deal_id?: string; kind?: string; stage_group?: string; is_c_store?: boolean; stage?: string } }[] }).features || [];
  const target = rows.map((item) => item.properties).find((row) => row?.kind === "pipeline" && row.deal_id && row.stage_group === "desk" && row.is_c_store !== true);
  expect(target?.deal_id, "a desk deal that is not a c-store").toBeTruthy();
  const id = target!.deal_id!;
  const stored = generatedDeal(id)?.stage;

  await openAs(page, "reviewer", `/?funnel=pipeline&site=${id}`);
  await page.getByTestId("panel-tab-discussion").click();
  await page.getByTestId("empty-step-stage_move").click();
  await page.getByTestId("advance-reason").getByRole("button", { name: "Package received" }).click();
  await page.getByRole("button", { name: "Submit for approval" }).click();
  await expect(page.getByTestId("proposed-next-step")).toBeVisible();
  await page.getByLabel("Outcome").selectOption("accepted");
  await page.getByRole("button", { name: "Send" }).click();
  const drawer = page.locator("aside.drawer");
  await expect(drawer.getByTestId("stage-pending").first()).toContainText("Moved to Financial screen by Reviewer, waiting for workbook");
  await expect(drawer.locator(".stage-pill").first()).toContainText("Financial screen");
  await expect(page).toHaveURL(new RegExp(`site=${id}`));

  const after = await request.get("/api/data/deals");
  const live = dealProps(await after.json(), id);
  expect(live?.stage_group).toBe("financial");
  expect(live?.stage).toBe("2 Financial screen");
  expect(generatedDeal(id)?.stage).toBe(stored);
});

test("an explicit category exclusion hides c-stores until restored, and review leads with approvals", async ({ page, request }) => {
  await mkdir("review-shots", { recursive: true });
  await openAs(page, "reviewer", "/?funnel=pipeline&pstage=desk&view=list&cats=wash%7Clube%7Cauto");
  await expect(page.getByTestId("pipeline-list")).toBeVisible();
  await expect(page.getByTestId("pipeline-list")).not.toContainText("Example Convenience store PHX 67");
  await page.getByTestId("scope-search").locator("visible=true").first().click();
  const palette = page.getByTestId("command-search");
  await palette.getByLabel("Search everything").fill("Example Convenience store PHX 67");
  await expect(palette).toBeVisible();
  await expect(palette).not.toContainText("PIPE-PHX-0067");
  await palette.getByLabel("Search everything").fill("PIPE-MIA-0075");
  await expect(palette).not.toContainText("PIPE-MIA-0075");
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await page.screenshot({ path: "review-shots/cstore-hidden-list.png" });
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await page.locator("button.tool", { hasText: "Filters" }).click();
  await page.getByTestId("cstore-category").click();
  await expect(page).not.toHaveURL(/[?&]cats=/);
  await page.getByRole("button", { name: "List", exact: true }).click();
  const sinclair = page.getByTestId("pipeline-list").getByText("Example Convenience store PHX 67").first();
  await expect(sinclair).toBeVisible();
  await sinclair.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "review-shots/cstore-shown-list.png" });
  await page.setViewportSize({ width: 390, height: 800 });
  const summary = await page.getByTestId("summary-row").boundingBox();
  const controls = await page.locator(".pipeline-list .list-bar").boundingBox();
  expect(summary && controls).toBeTruthy();
  if (summary && controls) expect(controls.y).toBeGreaterThanOrEqual(summary.y + summary.height - 1);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?funnel=pipeline&city=PHX&pstage=desk");
  await page.waitForSelector("[data-pin-count]");
  const pins = await page.locator(".shell").getAttribute("data-pin-count");
  await page.goto("/?funnel=pipeline&city=PHX&pstage=desk&cstore=1");
  await expect(page.locator(".shell")).toHaveAttribute("data-pin-count", pins || "");
  await page.waitForFunction(() => {
    const map = (window as unknown as { __sitesMap?: { isStyleLoaded: () => boolean; getSource: (id: string) => { serialize: () => { data?: { features?: unknown[] } } } } }).__sitesMap;
    if (!map?.isStyleLoaded()) return false;
    const data = map.getSource("deals")?.serialize()?.data;
    return Boolean(data && "features" in data && Array.isArray(data.features) && data.features.length >= 1);
  });

  await login(request, "contributor");
  const mention = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: "PIPE-PHX-0008", body: "Please look at the frontage.", mentions: ["reviewer"] },
  });
  expect(mention.ok()).toBeTruthy();
  const approval = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId: "PIPE-LAS-0016",
      field: "proposed_next_step",
      title: "Confirm the spare land",
      targetOn: "2026-11-20",
      ownerId: "reviewer",
    },
  });
  expect(approval.ok()).toBeTruthy();

  await openAs(page, "reviewer", "/?review=1&qmarket=all&qviable=0");
  await expect(page.getByTestId("review-approvals")).toBeVisible();
  const firstCard = page.getByTestId("review-approvals").locator("button").first();
  await expect(firstCard).toContainText("Example Car wash LAS 16");
  await page.setViewportSize({ width: 390, height: 800 });
  const searchBox = await page.getByTestId("scope-search").locator("visible=true").first().boundingBox();
  const stageBox = await page.locator(".phone-step").boundingBox();
  const reviewBox = await page.getByTestId("review-bar").boundingBox();
  const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
  expect(searchBox && stageBox && reviewBox).toBeTruthy();
  if (searchBox && reviewBox) expect(overlaps(searchBox, reviewBox)).toBe(false);
  if (stageBox && reviewBox) expect(overlaps(stageBox, reviewBox)).toBe(false);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: "review-shots/review-order.png" });

  await page.goto("/?funnel=pipeline&pstage=desk");
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Alert settings" }).click();
  const settings = page.getByTestId("alert-settings");
  await expect(settings).toBeVisible();
  await expect(settings).toContainText("Approvals");
  await expect(settings).toContainText("Instant");
  await settings.screenshot({ path: "review-shots/alert-settings.png" });
});

test("the account menu stays above the review bar", async ({ page }) => {
  await openAs(page, "reviewer", "/?review=1&qmarket=all&qstage=any");
  await expect(page.getByTestId("review-bar")).toBeVisible();
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Alert settings" }).click();
  await expect(page.getByTestId("alert-settings")).toBeVisible();
});

test("sign-in accepts a username or the alert mailbox", async ({ page, request }) => {
  const generic = "Wrong username or password.";
  const named = await request.post("/api/login", { data: { username: "reviewer", password } });
  expect(named.ok()).toBeTruthy();

  const byEmail = await request.post("/api/login", { data: { username: "  Reviewer@Example.COM ", password } });
  expect(byEmail.ok()).toBeTruthy();

  const unknown = await request.post("/api/login", { data: { username: "nobody@example.com", password } });
  expect(unknown.status()).toBe(401);
  expect((await unknown.json()).error).toBe(generic);

  const wrong = await request.post("/api/login", { data: { username: "reviewer", password: "not-the-password" } });
  expect(wrong.status()).toBe(401);
  expect((await wrong.json()).error).toBe(generic);

  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  const field = page.locator("#username");
  await expect(page.getByLabel("Username or email")).toHaveAttribute("name", "username");
  await expect(field).toHaveAttribute("autocomplete", "username");
  await field.fill("REVIEWER@example.com");
  await page.getByLabel("Password").fill(password);
  const posted = page.waitForResponse((response) => {
    const req = response.request();
    return new URL(req.url()).pathname === "/api/login" && req.resourceType() === "fetch";
  });
  await page.getByRole("button", { name: "Sign in" }).click();
  const response = await posted;
  expect(response.request().method()).toBe("POST");
  expect(new URL(response.url()).search).toBe("");
  expect(response.ok()).toBeTruthy();
  await page.waitForURL((url) => url.pathname === "/" && url.search === "");
});

test.describe("sign-in before hydration", () => {
  test.use({ javaScriptEnabled: false });

  test("submits credentials in a POST body and opens the authenticated home", async ({ page }) => {
    await page.goto("/login");
    const form = page.locator("form");
    await expect(form).toHaveAttribute("method", "post");
    await expect(form).toHaveAttribute("action", "/api/login");
    await page.getByLabel("Username or email").fill("reviewer");
    await page.getByLabel("Password").fill(password);
    const posted = page.waitForResponse((response) =>
      response.request().isNavigationRequest() && new URL(response.url()).pathname === "/api/login"
    );
    await page.getByRole("button", { name: "Sign in" }).click();
    const response = await posted;
    expect(response.request().method()).toBe("POST");
    expect(new URL(response.url()).search).toBe("");
    expect(response.status()).toBe(303);
    expect(response.headers()["location"]).toBe("/");
    await page.waitForURL((url) => url.pathname === "/" && url.search === "");
    expect((await page.request.get("/api/me")).ok()).toBeTruthy();
  });

  test("declines a native form from a different origin", async ({ request }) => {
    const response = await request.post("/api/login", {
      headers: { Origin: "https://example.invalid" },
      form: { username: "reviewer", password },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(403);
  });
});

test("an admin can preview a sample alert without mailing anyone else", async ({ page, request }) => {
  await login(request, "contributor");
  const denied = await request.post("/api/alerts/test");
  expect(denied.status()).toBe(403);

  await login(request, "reviewer");
  const sent = await request.post("/api/alerts/test");
  expect(sent.status()).toBe(200);
  const body = (await sent.json()) as { delivery: string; email: string; message: string };
  expect(body.delivery).toBe("would_send");
  expect(body.email).toBe("reviewer@example.com");
  expect(body.message).toContain("would-send log");
  expect(body.message).toContain("not approved for live mail");

  const again = await request.post("/api/alerts/test");
  expect(again.status()).toBe(429);

  await openAs(page, "reviewer", "/admin/alerts");
  const preview = page.getByTestId("alert-preview");
  const send = preview.getByTestId("send-test-alert");
  await expect(send).toBeVisible();
  await expect(preview).toContainText("[Test]");
  await expect(preview).toContainText("Sample site");
  // The button is in the first paint, before its handler is attached. A click in
  // that gap does nothing, and a dropped request leaves no rate-limit line, so
  // try again until the refusal is both returned and shown.
  await expect(async () => {
    const posted = page.waitForResponse((response) => {
      return new URL(response.url()).pathname === "/api/alerts/test" && response.request().method() === "POST";
    }, { timeout: 8_000 });
    await send.click({ timeout: 8_000 });
    expect((await posted).status()).toBe(429);
    await expect(preview.getByTestId("test-alert-result")).toContainText("five minutes", { timeout: 8_000 });
  }).toPass({ timeout: 30_000 });
});

test("a mention with no mail credentials is logged as would-send", async ({ page, request }) => {
  await login(request, "contributor");
  const response = await request.post("/api/actions/notes", {
    data: {
      targetKind: "deal",
      targetId: deal,
      body: "Please look at the frontage.",
      mentions: ["reviewer"],
    },
  });
  expect(response.ok()).toBeTruthy();
  await openAs(page, "reviewer", "/admin/alerts");
  const preview = page.getByTestId("alert-preview");
  await expect(preview).toContainText("would-send");
  await expect(preview).toContainText(deal);
  await expect(preview).toContainText("Please look at the frontage.");
  await mkdir("review-shots", { recursive: true });
  await page.screenshot({ path: "review-shots/alert-would-send.png" });
});

test("a saved view round-trips the current link", async ({ request }) => {
  await login(request, "viewer");
  const saved = await request.post("/api/actions/views", {
    data: { name: "Phoenix spare land", query: "city=PHX&stage=land", scope: "personal" },
  });
  expect(saved.status()).toBe(201);
  const listed = await request.get("/api/actions/views");
  const views = ((await listed.json()) as { views: { name: string; query: string }[] }).views;
  expect(views.some((view) => view.name === "Phoenix spare land" && view.query === "city=PHX&stage=land")).toBe(true);
  const team = await request.post("/api/actions/views", { data: { name: "Team", query: "city=LAS", scope: "team" } });
  expect(team.status()).toBe(403);
});

test("the review queue omits gas stations and c-stores", async ({ request }) => {
  await login(request, "reviewer");
  const response = await request.get("/api/queue?market=all&stage=any&viable=1");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { items?: { siteId: string; snapshot?: { name?: string } | null }[] };
  const ids = (body.items || []).map((item) => item.siteId);
  const names = (body.items || []).map((item) => item.snapshot?.name || "");
  for (const id of ["PIPE-LAS-0070", "PIPE-LAS-0071", "PIPE-MIA-0075", "PIPE-MIA-0076", "PIPE-PHX-0067", "PIPE-PHX-0068", "PIPE-PHX-0069"]) {
    expect(ids, id).not.toContain(id);
  }
  expect(names.join("\n")).not.toMatch(/c-store|Example Convenience store PHX 67|ARCO|service station/i);
  expect(ids).toContain("PIPE-LAS-0073");
  expect(ids).toContain("PIPE-LAS-0016");
});

test("Discussion Follow toggles and persists", async ({ page, request }) => {
  await login(request, "contributor");
  const reset = await request.post("/api/queue/follow", { data: { siteId: deal, follow: false } });
  expect(reset.ok()).toBeTruthy();
  await openAs(page, "contributor", `/?site=${deal}&panel=discussion`);
  const follow = page.getByTestId("discussion-follow");
  await expect(follow).toBeVisible();
  await expect(follow).toHaveText("Follow");
  await follow.click();
  await expect(follow).toHaveText("Following");
  await page.reload();
  await expect(page.getByTestId("discussion-follow")).toHaveText("Following");
  await page.getByTestId("discussion-follow").click();
  await expect(page.getByTestId("discussion-follow")).toHaveText("Follow");
});

test("phone Discussion Follow toggles and persists", async ({ page, request }) => {
  await login(request, "contributor");
  const reset = await request.post("/api/queue/follow", { data: { siteId: deal, follow: false } });
  expect(reset.ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", `/?site=${deal}&panel=discussion`);
  await expect(page.locator(".shell")).toHaveClass(/sheet-full/);
  const follow = page.getByTestId("discussion-follow");
  await expect(follow).toBeVisible();
  await follow.click();
  await expect(follow).toHaveText("Following");
  await page.reload();
  await expect(page.getByTestId("discussion-follow")).toHaveText("Following");
});

test("a follower gets one comment email and the link opens that comment", async ({ page, request }) => {
  const body = "Please look at the frontage without a mention.";
  await login(request, "reviewer");
  const earlier = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: deal, body: "Earlier note from the reviewer." },
  });
  expect(earlier.ok()).toBeTruthy();
  await login(request, "contributor");
  const posted = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: deal, body },
  });
  expect(posted.ok()).toBeTruthy();
  const note = ((await posted.json()) as { note: { id: string } }).note;
  await openAs(page, "reviewer", "/admin/alerts");
  const cards = page.getByTestId("would-send").filter({ hasText: body });
  await expect(cards).toHaveCount(1);
  const text = await cards.first().innerText();
  const link = text.match(/https:\/\/\S+/)?.[0] || "";
  expect(link).toContain(`note=${note.id}`);
  const target = new URL(link);
  await page.goto(`${target.pathname}${target.search}`);
  await expect(page.locator(`[data-note-id="${note.id}"]`)).toBeVisible();
});

test("turning Comments off stops the follower email", async ({ page, request }) => {
  await login(request, "reviewer");
  const current = await request.get("/api/alerts/preferences");
  expect(current.ok()).toBeTruthy();
  const prefs = ((await current.json()) as { preferences: Record<string, string> }).preferences;
  const saved = await request.put("/api/alerts/preferences", { data: { ...prefs, comments: "off" } });
  expect(saved.ok()).toBeTruthy();
  await openAs(page, "reviewer", "/?alerts=1");
  const row = page.getByRole("group", { name: "Comments" });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: "Off" })).toHaveClass(/on/);
  const quiet = "This later note should stay quiet.";
  await login(request, "contributor");
  const posted = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: deal, body: quiet },
  });
  expect(posted.ok()).toBeTruthy();
  await openAs(page, "reviewer", "/admin/alerts");
  await expect(page.getByTestId("would-send").filter({ hasText: quiet })).toHaveCount(0);
});

for (const size of [
  { width: 1440, height: 900, label: "desktop" },
  { width: 390, height: 844, label: "phone" },
]) {
  test(`an NDA comment shows on the covered site at ${size.label}`, async ({ page }) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    await openAs(page, "reviewer", "/?funnel=pipeline");
    const found = await page.evaluate(async () => {
      const response = await fetch("/api/data/deals");
      const body = await response.json() as { features?: { properties?: { deal_id?: string; nda_id?: string; nda_status?: string } }[] };
      const closed = new Set(["Executed", "Not required", "Expired", "Declined / proceeding without"]);
      const feature = (body.features || []).find((item) => {
        const id = item.properties?.nda_id || "";
        return id.startsWith("NDA-") && !closed.has(item.properties?.nda_status || "");
      });
      return { deal: feature?.properties?.deal_id || "", nda: feature?.properties?.nda_id || "" };
    });
    expect(found.nda).toMatch(/^NDA-/);
    await page.goto(`/?funnel=pipeline&site=${found.deal}`);
    await page.getByRole("tab", {name:"Diligence",exact:true}).click();
    await page.getByTestId("nda-open").click();
    await expect(page.getByTestId("nda-detail")).toBeVisible();
    const text = `Sample note ${size.label} on the agreement.`;
    const discussion = page.getByTestId("nda-discussion");
    await discussion.getByTestId("comment-body").scrollIntoViewIfNeeded();
    await discussion.getByTestId("comment-body").fill(text);
    await discussion.getByRole("button", { name: "Comment" }).scrollIntoViewIfNeeded();
    await discussion.getByRole("button", { name: "Comment" }).click();
    await expect(discussion).toContainText(text);
    await page.goto(`/?funnel=pipeline&site=${found.deal}&panel=activity`);
    const row = page.locator("[data-nda-comment]").filter({ hasText: text });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(text);
    await expect(row.getByTestId("nda-activity-chip")).toHaveText(`on ${found.nda}`);
  });
}

function dealProps(payload: { features?: { properties?: { deal_id?: string; stage?: string; stage_group?: string; stage_pending?: string } }[] }, id: string) {
  return payload.features?.find((item) => item.properties?.deal_id === id)?.properties;
}

function generatedDeal(id: string) {
  const file = JSON.parse(readFileSync("data/generated/deals.geojson", "utf8")) as {
    features: { properties: { deal_id?: string; stage?: string; stage_group?: string } }[];
  };
  return file.features.find((feature) => feature.properties.deal_id === id)?.properties;
}

test("an approved drop survives a warm browser cache and a reload without a new snapshot", async ({ page, request }, testInfo) => {
  // Do not install page.route/context.route in this test: routing disables the
  // browser HTTP cache and would hide the regression this case exercises.
  const database = "postgres://postgres:postgres@127.0.0.1:55433/postgres";
  const siteNumber = 9001 + testInfo.retry * 2;
  const target = `PIPE-PHX-${siteNumber}`;
  const universe = `WB-PHX-${siteNumber}`;
  const deals = {
    type: "FeatureCollection",
    features: [siteNumber, siteNumber + 1].map((id) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [-112.07, 33.45] },
      properties: {
        deal_id: `PIPE-PHX-${id}`, universe_id: `WB-PHX-${id}`, kind: "pipeline",
        name: `Synthetic cache site ${id}`, city: "PHX", business_type: "Car wash",
        stage: "1 Desk screen", stage_group: "desk", coord_status: "located",
        listed: true, broker_contacted: true, is_c_store: false,
      },
    })),
  };
  const sites = {
    type: "FeatureCollection",
    features: deals.features.map(({ geometry, properties: deal }) => ({
      type: "Feature", geometry,
      properties: {
        site_id: deal.universe_id, linked_deal_id: deal.deal_id,
        linked_deal_stage: deal.stage, pipeline_stage: deal.stage,
        name: deal.name, city: "PHX", business_type: "Car wash", coord_status: "located",
        in_area: true, counts_as_site: true, listed: true, contacted: true,
        service_area_class: "inside", land_only: false,
      },
    })),
  };
  const fixture = await withConnectionString(database, async (sql) => {
    await migrate(sql, { connectionString: database });
    const previous = await selectLive(sql);
    const published = await publishSnapshot(sql, {
      sourceRunId: "browser-stage-cache-regression", workbookModifiedAt: null, gitSha: "test",
      files: [
        { name: "deals.geojson", body: JSON.stringify(deals) },
        { name: "sites.geojson", body: JSON.stringify(sites) },
      ],
    });
    return { previousId: previous?.id, id: published.id };
  });
  const refreshSnapshot = async () => {
    const response = await page.request.post("/api/data/revalidate", {
      headers: { authorization: "Bearer e2e-snapshot-secret-not-for-production" },
    });
    expect(response.ok()).toBeTruthy();
  };
  try {
    await refreshSnapshot();
    await login(page.request, "reviewer");
    const proposal = await page.request.post("/api/actions/suggestions", {
      data: {
        targetKind: "deal", targetId: target, field: "proposed_next_step",
        detail: "knock_off", proposedValue: "Dropped", reason: "Synthetic site is unavailable.",
      },
    });
    expect(proposal.status()).toBe(201);
    await page.goto(`/?city=PHX&funnel=pipeline&pstage=desk&view=list&site=${target}`);
    const drawer = page.locator("aside.drawer");
    await expect(drawer).toHaveAttribute("data-record", target);
    // The site summary repeats the stage, so this check stays on the header chip.
    await expect(drawer.getByTestId("header-chips").getByTestId("stage-chip")).toHaveText("Desk screen");
    await expect(page.getByTestId("scope-count").first()).toHaveText("2 sites");

    // These are ordinary browser fetches, including the all-city catalog. The
    // second pass warms any HTTP cache without changing the published snapshot.
    const paths = ["/api/data/deals", "/api/data/sites?city=PHX", "/api/data/sites"];
    await page.evaluate(async (urls) => {
      for (let pass = 0; pass < 2; pass += 1) {
        await Promise.all(urls.map(async (url) => { await (await fetch(url)).json(); }));
      }
    }, paths);
    await drawer.getByRole("tab", {name:"Diligence"}).click();
    const card = page.getByTestId("proposed-next-step");
    await expect(card).toBeVisible();
    await card.getByLabel("Outcome").selectOption("accepted");
    await card.getByRole("button", { name: "Send", exact: true }).click();
    await expect(drawer.getByTestId("header-chips").getByTestId("stage-chip")).toHaveText("Dropped");
    const saved = await withConnectionString(database, async (sql) => ({
      stage: (await sql.query<{ stage: string }>("SELECT stage FROM site_stages WHERE site_id = $1", [target])).rows[0]?.stage,
      snapshotId: (await selectLive(sql))?.id,
    }));
    expect(saved).toEqual({ stage: "Dropped", snapshotId: fixture.id });

    const tracePath = `/api/actions/audit?targetKind=deal&targetId=${target}`;
    const traceResponse = await page.request.get(tracePath);
    expect(traceResponse.status()).toBe(200);
    expect(traceResponse.headers()["cache-control"]).toBe("private, no-store");
    const trace = await traceResponse.json();
    expect(trace.stage).toMatchObject({ siteId: target, stage: "Dropped", updatedBy: "reviewer" });
    expect(trace.entries.every((entry: { targetKind: string; targetId: string }) => entry.targetKind === "deal" && entry.targetId === target)).toBe(true);
    expect(trace.stageEvents).toEqual([expect.objectContaining({ stage: "Dropped", actor: "reviewer", source: "Accepted stage decision" })]);
    expect((await page.request.get(`/api/actions/audit?targetId=${target}`)).status()).toBe(400);
    await login(request, "viewer");
    expect((await request.get(tracePath)).status()).toBe(403);

    const fresh = await page.evaluate(async ({ urls, targetId, universeId }) => Promise.all(urls.map(async (url) => {
      const response = await fetch(url);
      const body = await response.json();
      const row = body.features.find((feature: { properties: { deal_id?: string; site_id?: string } }) =>
        feature.properties.deal_id === targetId || feature.properties.site_id === universeId)?.properties;
      return { cache: response.headers.get("cache-control"), etag: response.headers.get("etag"), stage: row?.stage || row?.pipeline_stage };
    })), { urls: paths, targetId: target, universeId: universe });
    expect(fresh.map((row) => row.stage)).toEqual(["Dropped", "Dropped", "Dropped"]);
    expect(fresh.every((row) => row.cache?.includes("no-store"))).toBe(true);
    expect(fresh.map((row) => row.etag)).toEqual([null, null, null]);

    await page.reload();
    await expect(drawer.getByTestId("header-chips").getByTestId("stage-chip")).toHaveText("Dropped");
    await expect(page).toHaveURL(/pstage=dropped/);
    await expect(page.getByTestId("scope-count").first()).toHaveText("1 site");
    await expect(page.getByTestId("pipeline-list")).toContainText(`Synthetic cache site ${siteNumber}`);
    await page.goto("/?city=PHX&funnel=pipeline&pstage=desk&view=list");
    await expect(page.getByTestId("scope-count").first()).toHaveText("1 site");
    await expect(page.getByTestId("pipeline-list")).toContainText(`Synthetic cache site ${siteNumber + 1}`);
    await expect(page.getByTestId("pipeline-list")).not.toContainText(`Synthetic cache site ${siteNumber}`);
  } finally {
    await withConnectionString(database, async (sql) => {
      await sql.query("DELETE FROM snapshots WHERE id = $1", [fixture.id]);
      if (fixture.previousId) await sql.query("UPDATE snapshots SET status = 'live' WHERE id = $1", [fixture.previousId]);
    });
    await refreshSnapshot();
  }
});

test("a contributor saves a charging case through the app and a viewer can reopen it",async({request,baseURL})=>{
  test.skip(process.env.E2E_ACTIONS!=="1" || new URL(baseURL!).hostname!=="127.0.0.1","Uses the local test database only.");
  await login(request,"contributor");
  const list=await request.get("/api/data/selection-review");
  const row=((await list.json()).rows as SelectionRow[]).find(r=>r.charging && r.mapped);
  expect(Boolean(row)).toBe(true);
  const path="/api/actions/charging?site="+encodeURIComponent(row!.id);
  const before=await (await request.get(path)).json();
  expect(before.source).toMatch(/^[a-f0-9]{24}$/);
  const payload={id:randomUUID(),requestId:randomUUID(),base:0,name:"Example paid coverage",sourceRevision:before.source,inputs:initialCase(before.site),
    select:true,expectedSelection:before.site.charging.selected};
  const save=await request.post(path,{data:payload});expect(save.status()).toBe(200);
  const again=await request.post(path,{data:payload});expect(again.status()).toBe(200);
  const read=await (await request.get(path)).json();expect(read.site.charging.selected).toBe(payload.id+":1");
  expect(read.history.filter((r:{id:string})=>r.id===payload.id)).toHaveLength(1);
  await login(request,"viewer");
  const viewed=await (await request.get(path)).json();expect(viewed.canWrite).toBe(false);
  expect((await request.post(path,{data:payload})).status()).toBe(403);
});

test("native visit choices and booking records use separate authenticated writers", async ({request}) => {
  const path = "/api/actions/field-visits";
  await login(request,"contributor");
  const portfolio = await request.get("/api/data/selection-review");
  expect(portfolio.status()).toBe(200);
  const [candidate] = (await portfolio.json()).visitRecommendations;
  expect(candidate?.siteId).toBeTruthy();
  const siteId = candidate.siteId;
  const before = await (await request.get(path)).json();
  expect([before.canChoose,before.canCoordinate]).toEqual([true,false]);
  const version = before.visits[siteId]?.version ?? 0;
  const headers = {"Idempotency-Key":randomUUID()};
  const choice = {siteId,expectedVersion:version,choice:{decision:"Maybe",preferredDate:"2026-12-10",note:"Verify the sample access window."}};
  const first = await request.post(path,{headers,data:choice});
  expect(first.status()).toBe(200);
  const saved = (await first.json()).visit;
  expect(saved.choice.actor).toBe("contributor");
  expect(saved.version).toBe(version+1);
  expect((await (await request.post(path,{headers,data:choice})).json()).visit).toEqual(saved);
  expect((await request.post(path,{headers:{"Idempotency-Key":randomUUID()},data:choice})).status()).toBe(409);
  const booking = {siteId,expectedVersion:saved.version,booking:{status:"On hold",condition:"Awaiting operator access.",confirmedDate:null,sourceRef:"https://example.org/access",sourceDate:"2026-12-05"}};
  expect((await request.post(path,{headers:{"Idempotency-Key":randomUUID()},data:booking})).status()).toBe(403);
  await login(request,"reviewer");
  const result = await request.post(path,{headers:{"Idempotency-Key":randomUUID()},data:booking});
  expect(result.status()).toBe(200);
  const coordinated = (await result.json()).visit;
  expect(coordinated.choice).toEqual(saved.choice);
  expect(coordinated.booking.actor).toBe("reviewer");
  expect(coordinated.booking.confirmedDate).toBeNull();
  expect(coordinated.booking.sourceRef).toBe(booking.booking.sourceRef);
  await login(request,"viewer");
  const after = await (await request.get(path)).json();
  expect(after.visits[siteId]).toEqual(coordinated);
  expect([after.canChoose,after.canCoordinate]).toEqual([false,false]);
  const scoped = await (await request.get(path+"?site="+encodeURIComponent(siteId))).json();
  expect(Object.keys(scoped.visits)).toEqual([siteId]);
  expect(scoped.visits[siteId]).toEqual(coordinated);
  expect(scoped.recommendation).toEqual(candidate);
  expect(scoped.row.id).toBe(siteId);
  expect([scoped.canChoose,scoped.canCoordinate]).toEqual([false,false]);
  const missing = await (await request.get(path+"?site=PIPE-TST-999999")).json();
  expect([missing.visits,missing.row,missing.recommendation]).toEqual([{},null,null]);
  expect((await request.get(path+"?site=")).status()).toBe(400);
  expect((await request.get(path+"?site="+siteId+"&site="+siteId)).status()).toBe(400);
  expect((await request.post(path,{headers:{"Idempotency-Key":randomUUID()},data:choice})).status()).toBe(403);
});
