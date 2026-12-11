import { useLocalActionMap } from "./action-map";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { withConnectionString } from "../lib/actions/db";
import { migrate } from "../lib/actions/migrate";
import { publishSnapshot, selectLive } from "../lib/snapshot/store";

const password = process.env.E2E_PASSWORD || "e2e-pass-actions";

type DealProps = {
  deal_id?: string;
  kind?: string;
  stage_group?: string;
  is_c_store?: boolean;
};

// The viable queue hides dropped deals and c-stores. Pick one from the file so a sync can change which id that is.
async function pipelineDeals(request: APIRequestContext): Promise<string[]> {
  const response = await request.get("/api/data/deals");
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { features?: { properties?: DealProps }[] };
  const ids = (body.features || [])
    .map((feature) => feature.properties || {})
    .filter((props) => props.kind === "pipeline" && props.stage_group !== "dropped" && props.is_c_store !== true && props.deal_id)
    .map((props) => String(props.deal_id))
    .sort();
  expect(ids.length).toBeGreaterThan(1);
  return ids;
}

async function activePipelineDeal(request: APIRequestContext): Promise<string> {
  return (await pipelineDeals(request))[0];
}

test.describe.configure({ mode: "serial" });

async function login(request: APIRequestContext, username: string) {
  const response = await request.post("/api/login", { data: { username, password } });
  expect(response.ok()).toBeTruthy();
}

async function openAs(page: Page, username: string, path: string) {
  await login(page.request, username);
  await useLocalActionMap(page);
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await hideDevOverlay(page);
}

async function hideDevOverlay(page: Page) {
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
}

test("exit review returns to the page that opened it in one click", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const deal = {
    type: "Feature",
    geometry: { type: "Point", coordinates: [-112.07, 33.45] },
    properties: {
      deal_id: "PIPE-PHX-0004", kind: "pipeline", city: "PHX", name: "Example wash",
      address: "1 Example St", stage: "Desk screen", stage_group: "desk", service_area_class: "Inside",
    },
  };
  const empty = { type: "FeatureCollection", features: [] };
  await page.route("**/api/data/**", (route) => route.fulfill({ json: empty }));
  await page.route("**/api/data/deals", (route) => route.fulfill({ json: { type: "FeatureCollection", features: [deal] } }));
  await page.route("**/api/data/sites**", (route) => route.fulfill({ json: empty }));
  await page.route("**/api/data/funnel", (route) => route.fulfill({ json: { funnel: { stages: [], candidates: [] }, meta: {} } }));
  await page.route("**/api/queue**", (route) => route.fulfill({ json: { items: [{
    siteId: "PIPE-PHX-0004", city: "PHX", firstVisit: true,
    reasons: [{ type: "new_site", at: "2026-12-01T00:00:00Z", summary: "New site" }],
    snapshot: { name: "Example wash", city: "PHX", lng: -112.07, lat: 33.45 },
  }] } }));
  await openAs(page, "contributor", "/?view=list&city=PHX&funnel=pipeline");
  const review = page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: /^Review/ });
  await expect(review).toBeVisible();
  await review.click();
  await expect(page).toHaveURL(/review=1/, { timeout: 15000 });
  await expect(page.locator(".review-exit")).toBeVisible();
  await page.locator(".review-exit").click();
  await expect.poll(() => new URL(page.url()).searchParams.get("review"), { timeout: 5000 }).toBeNull();
  await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
  expect(new URL(page.url()).searchParams.get("view")).toBe("list");
  expect(new URL(page.url()).searchParams.get("city")).toBe("PHX");
  await page.goto("/?city=PHX&funnel=pipeline", { waitUntil: "domcontentloaded" });
  await review.click();
  await expect(page).toHaveURL(/review=1/);
  await page.locator(".review-exit").click();
  await expect.poll(() => new URL(page.url()).searchParams.get("review"), { timeout: 5000 }).toBeNull();
  expect(new URL(page.url()).searchParams.get("view")).toBeNull();
  await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
});

test("the phone map nav opens Review", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?city=PHX");
  const review = page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: /^Review/ });
  await expect(review).toBeVisible();
  const scope = page.locator(".phone-step");
  await expect(scope).toContainText("Active");
  await expect(scope).not.toContainText("Open land");
  await review.click();
  await expect(page).toHaveURL(/review=1/);
  await expect(page.locator(".shell")).toHaveClass(/reviewing/);
  await expect(page.locator(".review-bar, .review-done, .review-site-empty").first()).toBeVisible();
  await page.locator(".review-exit, .review-done button").first().click();
  await expect.poll(() => new URL(page.url()).searchParams.get("review")).toBeNull();
  await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
  const returned = new URL(page.url());
  expect(returned.searchParams.get("city")).toBe("PHX");
  expect(returned.searchParams.get("funnel")).not.toBe("universe");
  await expect(scope).toContainText("Active");
  await expect(scope).not.toContainText("Open land");
});

for (const width of [1440, 390]) {
  test(`a stale universe preference does not open a city link at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.addInitScript(() => {
      window.localStorage.setItem("funnel-mode", "universe");
      window.localStorage.setItem("funnel-mode-version", "2");
    });
    await openAs(page, "contributor", "/?city=PHX");
    const scope = page.locator(".workspace-scope:visible");
    await expect.poll(async () => page.evaluate(() => ({
      funnel: new URL(window.location.href).searchParams.get("funnel"),
      stored: window.localStorage.getItem("funnel-mode"),
      version: window.localStorage.getItem("funnel-mode-version"),
    }))).toEqual({ funnel: null, stored: null, version: null });
    await expect(scope).toContainText("Phoenix");
    await expect(scope).toContainText("Active");
    await expect(scope).not.toContainText("Open land");

    await page.goto("/?city=PHX&funnel=universe", { waitUntil: "domcontentloaded" });
    await hideDevOverlay(page);
    await expect(scope).toContainText("Open land");
    expect(new URL(page.url()).searchParams.get("funnel")).toBe("universe");

    await page.goto("/?city=PHX", { waitUntil: "domcontentloaded" });
    await hideDevOverlay(page);
    await expect(scope).toContainText("Active");
    await expect(scope).not.toContainText("Open land");
    const nav = page.getByRole("navigation", { name: "Acquisition workspace" });
    await nav.getByRole("button", { name: "Explore", exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("funnel")).toBe("universe");
    await expect(scope).toContainText("Open land");
    await nav.getByRole("button", { name: /^Review/ }).click();
    await expect(page).toHaveURL(/review=1/);
    await expect(page.locator(".shell")).toHaveClass(/reviewing/);
    await page.locator(".review-exit, .review-done button").first().click();
    await expect.poll(() => new URL(page.url()).searchParams.get("review")).toBeNull();
    const returned = new URL(page.url());
    expect(returned.searchParams.get("city")).toBe("PHX");
    expect(returned.searchParams.get("funnel")).toBe("universe");
    await expect(page.locator(".shell")).not.toHaveClass(/reviewing/);
    await expect(scope).toContainText("Open land");
    await expect(scope).not.toContainText("Active");
  });
}

test("the phone card opens profit and loss from Overview", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?funnel=pipeline&city=PHX&site=PIPE-PHX-0001&sheet=full");
  const overview = page.locator("#panel-overview");
  const figures = overview.locator(".key-strip");
  await expect(figures.getByText("Supporting market and financial figures")).toBeVisible();
  await figures.locator("summary").click();
  await figures.getByTestId("revenue-tile").click();
  const sheet = page.getByRole("dialog", { name: "Profit and loss" });
  await expect(sheet).toBeVisible();
  await page.getByRole("button", { name: "Close profit and loss" }).click();
  await expect(sheet).toBeHidden();
});

test("a phone site card leaves the record body room under the wrapped tabs", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openAs(page, "contributor", "/?funnel=pipeline&city=PHX&site=PIPE-PHX-0001&sheet=full");
  const drawer = page.locator("aside.drawer");
  await expect(drawer).toBeVisible();
  const tabs = drawer.locator(".panel-tabs");
  const body = drawer.locator(".drawer-scroll");
  const measure = await Promise.all([
    tabs.evaluate((node) => node.getBoundingClientRect().height),
    body.evaluate((node) => node.clientHeight),
  ]);
  expect(measure[0]).toBeGreaterThan(120);
  expect(measure[1]).toBeGreaterThan(280);
});

test("empty My work opens Explore on a short phone screen", async ({page}) => {
  await page.setViewportSize({width:390,height:440});
  await page.route("**/api/actions/work",route=>route.fulfill({json:{rows:[]}}));
  await page.route("**/api/data/nda",route=>route.fulfill({json:{queue:[]}}));
  await openAs(page,"contributor","/?loops=work&city=PHX");
  const hub = page.getByRole("region",{name:"My work"});
  const empty = hub.getByRole("status").filter({hasText:"no open assignments"});
  await expect(empty).toBeVisible();
  await mkdir("review-shots",{recursive:true});
  await empty.screenshot({path:"review-shots/390-empty-my-work.png"});
  await empty.getByRole("link",{name:"Explore sites"}).click();
  const nav = page.getByRole("navigation",{name:"Acquisition workspace"});
  await expect(nav.getByRole("button",{name:"Explore",exact:true})).toHaveAttribute("aria-current","page");
  expect(new URL(page.url()).searchParams.get("city")).toBe("PHX");
});

async function queue(request: APIRequestContext, query = "market=all&stage=any&viable=1") {
  const response = await request.get(`/api/queue?${query}`);
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as {
    items: { siteId: string; reasons: { summary: string; type: string }[]; snapshot: { name: string; lng?: number | null; lat?: number | null; assignments?: { title: string; date: string }[] } | null }[];
  };
}

test("a new site can be reviewed, and a later note puts it back", async ({ page, request }) => {
  await mkdir("review-shots", { recursive: true });
  await login(request, "contributor");
  const deal = await activePipelineDeal(request);
  // A failed later test retries this whole file, which can leave the site reviewed or snoozed.
  const unsnooze = await request.post("/api/queue/snooze", { data: { siteId: deal, until: "2000-01-01" } });
  expect(unsnooze.ok()).toBeTruthy();
  const reset = await request.post("/api/queue", { data: { siteId: deal, undo: true } });
  expect(reset.ok()).toBeTruthy();
  const before = await queue(request);
  expect(before.items.some((item) => item.siteId === deal)).toBeTruthy();

  await openAs(page, "contributor", "/?review=1&qmarket=all&qstage=any");
  await expect(page.getByTestId("review-bar")).toBeVisible();
  await expect(page.locator(".drawer")).toBeVisible();
  await expect(page.getByTestId("queue-count")).toBeVisible();

  const reviewed = await request.post("/api/queue", { data: { siteId: deal } });
  expect(reviewed.ok()).toBeTruthy();
  expect((await queue(request)).items.some((item) => item.siteId === deal)).toBeFalsy();

  const note = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: deal, body: "The frontage needs another look." },
  });
  expect(note.status()).toBe(201);
  const again = await queue(request);
  expect(again.items.find((item) => item.siteId === deal)?.reasons.some((reason) => reason.summary === "New note.")).toBeTruthy();
  const { note: { id } } = await note.json() as { note: { id: string } };
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto(`/?review=1&rsite=${deal}&qmarket=all&qstage=any`);
    const changes = page.getByTestId("review-since");
    await changes.click();
    const position = await page.getByTestId("review-position").innerText();
    const line = page.getByTestId("review-since-list").getByRole("button", { name: /New note/ }).first();
    await line.click();
    const banner = page.getByRole("region", { name: "Selected review change" });
    await expect(banner).toContainText("New note");
    await expect(page.getByRole("tab", { name: "Diligence" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`[data-note-id="${id}"]`)).toBeInViewport();
    await mkdir("review-shots", { recursive: true });
    await banner.screenshot({ path: `review-shots/${width === 390 ? "mobile" : "desktop"}-review-change.png` });
    await banner.getByRole("button", { name: "Back to review" }).click();
    await expect(line).toBeFocused();
    await expect(page.getByTestId("review-position")).toHaveText(position, { useInnerText: true });
    const query = new URL(page.url()).searchParams;
    expect(query.get("rsite")).toBe(deal);
    expect(query.get("qmarket")).toBe("all");
    expect(query.get("qstage")).toBe("any");
  }
});

test("flagging shows the site to the other account, and snooze hides it until the date", async ({ request }) => {
  await login(request, "contributor");
  const deal = await activePipelineDeal(request);
  const flagged = await request.post("/api/queue/flag", { data: { siteId: deal, toUser: "reviewer", note: "Please take this one next." } });
  expect(flagged.ok()).toBeTruthy();
  await login(request, "reviewer");
  const theirs = await queue(request, "market=all&stage=any&viable=1&flagged=1");
  expect(theirs.items.some((item) => item.siteId === deal && item.reasons.some((reason) => reason.summary.startsWith("Flagged for you.")))).toBeTruthy();
  await login(request, "contributor");
  const mine = await queue(request, "market=all&stage=any&viable=1&flagged=1");
  expect(mine.items.some((item) => item.siteId === deal)).toBeFalsy();

  const snooze = await request.post("/api/queue/snooze", { data: { siteId: deal, until: "2099-01-01" } });
  expect(snooze.ok()).toBeTruthy();
  expect((await queue(request)).items.some((item) => item.siteId === deal)).toBeFalsy();
});

test("a reviewer can approve a next step from the queue", async ({ page, request }) => {
  await login(request, "contributor");
  const deal = await activePipelineDeal(request);
  const before = await request.get("/api/data/deals");
  const beforeBody = await before.text();
  const created = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId: deal,
      field: "proposed_next_step",
      title: "Ask for the sales package",
      targetOn: "2026-12-01",
      proposedValue: "Ask for the sales package",
    },
  });
  expect(created.status()).toBe(201);

  await login(request, "reviewer");
  const pending = await queue(request, "market=all&stage=any&viable=1&approve=1");
  const at = pending.items.findIndex((item) => item.siteId === deal);
  expect(at).toBeGreaterThanOrEqual(0);
  await openAs(page, "reviewer", `/?review=1&qmarket=all&qstage=any&qapprove=1&i=${at + 1}`);
  const panel = page.locator(".drawer");
  await expect(panel).toBeVisible();
  await panel.getByTestId("panel-tab-discussion").click();
  const proposal = panel.getByTestId("proposed-next-step").filter({ hasText: "Ask for the sales package" });
  await expect(proposal).toBeVisible();
  await proposal.getByRole("button", { name: "Send" }).click();
  await expect.poll(async () => {
    const listed = await request.get(`/api/actions/suggestions?targetKind=deal&targetId=${deal}`);
    const body = (await listed.json()) as { suggestions?: { title: string | null; status: string }[] };
    return body.suggestions?.some((item) => item.title === "Ask for the sales package" && item.status === "accepted") || false;
  }).toBeTruthy();
  const after = await request.get("/api/data/deals");
  expect(await after.text()).toBe(beforeBody);
});

test("a mention is queued only for the mentioned account", async ({ page, request }) => {
  await login(request, "contributor");
  // Mentions is listed before Assigned, and a site is shown in only one group.
  // This mention uses a different deal so the first deal can still appear under Assigned.
  const deal = (await pipelineDeals(request)).at(-1)!;
  await openAs(page, "contributor", `/?funnel=pipeline&site=${deal}&panel=discussion`);
  await page.getByTestId("panel-tab-discussion").click();
  const body = page.getByTestId("note-body");
  await body.click();
  await body.fill("Please look at the frontage ");
  await body.pressSequentially("@Rev");
  await expect(page.getByTestId("mention-menu")).toBeVisible();
  await page.getByTestId("mention-menu").getByRole("option", { name: "Reviewer", exact:true }).click();
  await expect(page.getByTestId("note-body")).not.toHaveValue(/@/);
  await page.getByRole("button", { name: "Comment" }).click();
  await expect(page.getByTestId("mention-chip").first()).toContainText("Reviewer");

  await login(request, "reviewer");
  const mentioned = await queue(request, "market=all&stage=any&viable=1&mentions=1");
  expect(mentioned.items.some((item) => item.reasons.some((reason) => reason.summary === "Mentioned you."))).toBeTruthy();
  await login(request, "viewer");
  const other = await queue(request, "market=all&stage=any&viable=1&mentions=1");
  expect(other.items.some((item) => item.reasons.some((reason) => reason.type === "mention"))).toBeFalsy();
});

test("an assignment shows under Assigned to me, and a non-owner cannot mark it done", async ({ page, request }) => {
  await login(request, "contributor");
  const deal = await activePipelineDeal(request);
  const created = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId: deal,
      field: "proposed_next_step",
      title: "Schedule a site visit",
      targetOn: "2026-12-15",
      ownerId: "reviewer",
      proposedValue: "Schedule a site visit",
    },
  });
  expect(created.status()).toBe(201);
  const suggestion = ((await created.json()) as { suggestion: { id: string } }).suggestion;
  const denied = await request.post(`/api/actions/suggestions/${suggestion.id}/done`);
  expect(denied.status()).toBe(403);

  await login(request, "reviewer");
  const accepted = await request.post(`/api/actions/suggestions/${suggestion.id}`, { data: { status: "accepted" } });
  expect(accepted.ok()).toBeTruthy();
  const assigned = await queue(request, "market=all&stage=any&viable=1&assigned=1");
  const card = assigned.items.find((item) => item.siteId === deal);
  expect(card?.snapshot?.assignments?.some((item) => item.title === "Schedule a site visit" && item.date === "2026-12-15")).toBeTruthy();

  await openAs(page, "reviewer", "/?review=1&qmarket=all&qstage=any&qassign=1");
  const assignedRow = page.getByTestId("review-assigned").locator(`[data-site="${deal}"]`);
  await assignedRow.scrollIntoViewIfNeeded();
  await assignedRow.click();
  await page.getByTestId("panel-tab-discussion").click();
  const panel = page.locator(".drawer");
  await expect(panel.getByTestId("next-step")).toContainText("Schedule a site visit");
  await expect(panel.getByTestId("next-step")).toContainText("Dec 15");
  await panel.getByRole("button", { name: "Mark done" }).click();
  await expect.poll(async () => {
    const again = await queue(request, "market=all&stage=any&viable=1&assigned=1");
    return again.items.some((item) => item.snapshot?.assignments?.some((row) => row.title === "Schedule a site visit"));
  }).toBe(false);

  const csv = await request.get("/api/actions/suggestions/export?kind=next");
  expect(csv.ok()).toBeTruthy();
  const text = await csv.text();
  expect(text.split("\n")[0]).toBe("site_id,date,title,owner,approved_at,done_at,type,stage");
  const line = text.split("\n").find((item) => item.includes("Schedule a site visit"));
  expect(line).toBeTruthy();
  expect(line).toMatch(/T\d{2}:/);
});

test("the queue card shows a change, a mention, and a pending next step", async ({ page, request }) => {
  await login(request, "contributor");
  const listed = await queue(request);
  const siteId = listed.items[listed.items.length - 1]?.siteId;
  expect(siteId).toBeTruthy();
  const note = await request.post("/api/actions/notes", {
    data: { targetKind: "deal", targetId: siteId, body: "Please look at the frontage.", mentions: ["reviewer"] },
  });
  expect(note.status()).toBe(201);
  const step = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId: siteId,
      field: "proposed_next_step",
      title: "Ask for the sales package",
      targetOn: "2026-12-01",
      proposedValue: "Ask for the sales package",
    },
  });
  expect(step.status()).toBe(201);

  const fresh = await queue(request);
  const placed = fresh.items.findIndex((item) => typeof item.snapshot?.lng === "number");
  expect(placed).toBeGreaterThanOrEqual(0);

  await openAs(page, "contributor", `/?review=1&qmarket=all&qstage=any&i=${placed + 1}`);
  const controls = page.getByTestId("review-bar");
  const panel = page.locator(".drawer");
  await expect(controls).toBeVisible();
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("review-noloc")).toHaveCount(0);
  await expect(controls.getByRole("button", { name: "Previous" })).toBeVisible();
  await expect(controls.getByRole("button", { name: "Next", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole("navigation", { name: "Acquisition workspace" }).getByRole("button", { name: /^Review/ })).toHaveAttribute("aria-current", "page");
  await page.locator(".maplibregl-canvas").waitFor();
  await expect.poll(async () => page.evaluate(() => {
    const map = (window as unknown as { __sitesMap?: { getZoom: () => number; queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[] } }).__sitesMap;
    if (!map || (map.getZoom() ?? 0) <= 14 || !map.queryRenderedFeatures) return 0;
    try {
      return map.queryRenderedFeatures({ layers: ["review-numbers"] }).length;
    } catch {
      return 0;
    }
  })).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "review-shots/queue-desktop.png" });
  const position = page.getByTestId("review-position");
  const first = await position.innerText();
  const move = placed < fresh.items.length - 1 ? "Next" : "Previous";
  await controls.getByRole("button", { name: move, exact: true }).click();
  await expect(position).not.toHaveText(first);
  await expect.poll(async () => page.evaluate(() => {
    const map = (window as unknown as { __sitesMap?: { getZoom: () => number; queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[] } }).__sitesMap;
    if (!map || (map.getZoom() ?? 0) <= 14 || !map.queryRenderedFeatures) return 0;
    try {
      return map.queryRenderedFeatures({ layers: ["review-numbers"] }).length;
    } catch {
      return 0;
    }
  })).toBeGreaterThan(0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: "review-shots/queue-desktop-next.png" });

  // Model an unlocated site even when every current queue record has been mapped.
  const noLocationId = fresh.items[placed].siteId;
  await page.route("**/api/data/deals", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const feature = data.features.find((item: { properties: { deal_id: string } }) => item.properties.deal_id === noLocationId);
    feature.geometry = null;
    feature.properties.universe_id = null;
    await route.fulfill({ response, json: data });
  });
  await page.route("**/api/queue?*", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const row = data.items?.find((item: { siteId: string }) => item.siteId === noLocationId);
    if (row?.snapshot) Object.assign(row.snapshot, { lat: null, lng: null });
    await route.fulfill({ response, json: data });
  });
  await page.goto(`/?review=1&qmarket=all&qstage=any&rsite=${noLocationId}`);
  await hideDevOverlay(page);
  await expect(page.getByTestId("review-noloc")).toBeVisible();
  await page.locator(".maplibregl-canvas").waitFor();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: "review-shots/queue-noloc.png" });
  await page.unrouteAll({ behavior: "wait" });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?review=1&qmarket=all&qstage=any&i=${placed + 1}`);
  await hideDevOverlay(page);
  await expect(controls).toBeVisible();
  await expect(page.getByTestId("review-noloc")).toHaveCount(0);
  await page.locator(".maplibregl-canvas").waitFor();
  await expect.poll(async () => page.evaluate(() => {
    const map = (window as unknown as { __sitesMap?: { getZoom: () => number; queryRenderedFeatures?: (opts: { layers: string[] }) => unknown[] } }).__sitesMap;
    if (!map || (map.getZoom() ?? 0) <= 14 || !map.queryRenderedFeatures) return 0;
    try {
      return map.queryRenderedFeatures({ layers: ["review-numbers"] }).length;
    } catch {
      return 0;
    }
  })).toBeGreaterThan(0);
  const since = page.getByTestId("review-since");
  if (await since.count()) {
    await expect(since).toBeVisible();
    const label = await since.evaluate((node) => {
      const style = window.getComputedStyle(node);
      return { fontSize: style.fontSize, text: (node.textContent || "").trim() };
    });
    expect(label.fontSize).not.toBe("0px");
    expect(label.text.length).toBeGreaterThan(0);
  }
  await page.screenshot({ path: "review-shots/queue-mobile.png" });
  await page.getByTestId("review-position").click();
  await expect(page.getByTestId("review-feed")).toBeVisible();
  await page.screenshot({ path: "review-shots/queue-mobile-feed.png" });
});

test("the empty queue and the phone layout", async ({ page, request }) => {
  await login(request, "contributor");
  const cleared = await request.post("/api/queue", { data: { all: true, market: "all", stage: "any", viable: true } });
  expect(cleared.ok()).toBeTruthy();
  await openAs(page, "contributor", "/?review=1&qmarket=all&qstage=any");
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByTestId("queue-empty")).toContainText("All caught up");
  await page.screenshot({ path: "review-shots/queue-empty-desktop.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("queue-empty")).toBeVisible();
  await page.screenshot({ path: "review-shots/queue-empty-mobile.png" });
});

test("the review inbox keeps its sections, and an approval ignores market and stage", async ({ page, request }) => {
  await login(request, "contributor");
  const created = await request.post("/api/actions/suggestions", {
    data: {
      targetKind: "deal",
      targetId: "PIPE-PHX-0081",
      field: "proposed_next_step",
      title: "Confirm the frontage",
      targetOn: "2026-12-01",
      proposedValue: "Confirm the frontage",
    },
  });
  expect(created.status()).toBe(201);
  await login(request, "reviewer");
  const queued = await queue(request, "market=LAS&stage=dropped&viable=1");
  const proposedName = queued.items.find((item) => item.siteId === "PIPE-PHX-0081")?.snapshot?.name;
  expect(proposedName).toBeTruthy();
  expect(queued.items.some((item) => item.siteId === "PIPE-PHX-0067")).toBeFalsy();

  await openAs(page, "reviewer", "/?review=1&qmarket=LAS&qstage=dropped");
  await expect(page.getByTestId("review-approvals")).toContainText("Needs my approval");
  await expect(page.getByTestId("review-mentions")).toContainText("Mentions");
  await expect(page.getByTestId("review-assigned")).toContainText("Assigned");
  const approval = page.getByTestId("review-approvals").getByRole("button").filter({ hasText: proposedName! });
  await expect(approval).toBeVisible();
  await expect(approval.locator(".queue-dot")).toBeVisible();
});

test("also in review matches the other inbox sections", async ({ page }) => {
  await openAs(page, "reviewer", "/?review=1&qmarket=all&qstage=any");
  const desktop = page.getByTestId("review-other");
  await expect(desktop.getByRole("heading", { name: "Also in review" })).toBeVisible();
  const desktopRow = desktop.getByRole("button").first();
  await expect(desktopRow).toBeVisible();
  await expect.poll(() => desktopRow.evaluate((el) => getComputedStyle(el).display)).toBe("grid");

  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByTestId("review-position").click();
  const sheet = page.getByTestId("review-feed");
  const other = sheet.getByTestId("review-other-sheet");
  const heading = other.getByRole("heading", { name: "Also in review" });
  await expect(heading).toBeVisible();
  const assigned = sheet.getByTestId("review-assigned-sheet").getByRole("heading", { name: "Assigned" });
  const headingPad = await heading.evaluate((el) => getComputedStyle(el).paddingTop);
  const assignedPad = await assigned.evaluate((el) => getComputedStyle(el).paddingTop);
  expect(headingPad).toBe(assignedPad);
  const row = other.getByRole("button").first();
  await expect(row).toBeVisible();
  await expect.poll(() => row.evaluate((el) => getComputedStyle(el).display)).toBe("grid");
  await expect.poll(() => row.evaluate((el) => getComputedStyle(el).textAlign)).toBe("left");
});

test("the review filter menu stays inside a 390px screen", async ({ page }) => {
  await openAs(page, "reviewer", "/?review=1&qmarket=all&qstage=any");
  await page.setViewportSize({ width: 390, height: 800 });
  await page.getByTestId("queue-filters").click();
  const pop = page.locator(".queue-pop");
  await expect(pop).toBeVisible();
  const box = await pop.boundingBox();
  expect(box).toBeTruthy();
  if (box) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  await expect(pop.getByRole("button", { name: "Active" })).toBeVisible();
  await expect(pop.getByLabel("Queue market")).toBeVisible();
  await expect(pop.getByLabel("Queue stage")).toBeVisible();
  await page.getByTestId("queue-filters").click();
  await expect(pop).toBeHidden();
  await page.getByTestId("review-position").click();
  await expect(page.getByTestId("review-feed")).toBeVisible();
  await page.getByTestId("queue-filters").click();
  await expect(pop.getByRole("button", { name: "Active" })).toBeVisible();
  const covered = await pop.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 28);
    return hit ? !el.contains(hit) : true;
  });
  expect(covered).toBe(false);
});

for (const width of [1440, 390]) {
  test(`five screening findings keep their sources, permissions and review context at ${width}px`, async ({ page, request }) => {
    test.slow();
    page.setDefaultTimeout(30_000);
    await login(request, "contributor");
    const deal = await activePipelineDeal(request);
    const response = await request.get("/api/data/sites?city=PHX");
    const data = await response.json() as { features: { properties: { site_id: string; linked_deal_id?: string } }[] };
    const extra = data.features.map(item => item.properties).filter(site => /^PHX-U\d+$/.test(site.site_id) && !site.linked_deal_id && !["PHX-U189", "PHX-U645"].includes(site.site_id)).slice(0, 2);
    const ids = ["PHX-U189", "PHX-U645", ...extra.map(site => site.site_id), deal];
    expect(new Set(ids).size).toBe(5);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await openAs(page, "contributor", "/?funnel=universe&city=PHX&view=list");
    await mkdir("review-shots", { recursive: true });
    for (const [index, id] of ids.entries()) {
      const inQueue = id === deal;
      if (inQueue) {
        await request.post("/api/queue/snooze", { data: { siteId: id, until: "2000-01-01" } });
        await request.post("/api/queue", { data: { siteId: id, undo: true } });
      }
      await page.goto(inQueue ? `/?review=1&rsite=${id}&qstage=any&qmarket=all&sheet=full&view=list` : `/?funnel=universe&site=${id}&city=PHX&sheet=full&view=list${index === 0 ? "&panel=finding" : ""}`);
      await hideDevOverlay(page);
      const record = page.locator("aside.drawer");
      await expect(record).toHaveAttribute("data-record", id);
      const before = inQueue ? await page.getByTestId("review-position").innerText() : "";
      const brief = record.getByRole("region", { name: "Screening decision" });
      if (index !== 0) {
        const openFinding = brief.getByRole("button", { name: "Record finding", exact: true });
        await openFinding.evaluate(button => button.scrollIntoView({block:"center",inline:"nearest"}));
        await openFinding.click();
      }
      const form = brief.getByRole("form", { name: "Record finding" });
      if (index === 0) await expect(form.getByRole("textbox", { name: "Source", exact: true })).toHaveValue(/^https?:/);
      if (index === 1) {
        await expect(brief).toContainText("County record link not on file.");
        await form.getByLabel("Record as").selectOption("missing");
      }
      if (index === 2) {
        await form.getByLabel("Record as").selectOption("proposal");
        await form.getByLabel("Field", { exact: true }).selectOption("zoning");
        await form.getByLabel("Proposed value").fill("Review classification");
      }
      const finding = index === 1 ? "Parcel reference still needed." : "Parcel boundary checked against the source.";
      await form.getByRole("textbox", { name: index === 1 ? "What is still missing?" : "What did you find?" }).fill(finding);
      await form.getByRole("textbox", { name: "Source", exact: true }).fill("Example county assessment map");
      if (index === 0) await form.screenshot({ path: `review-shots/${width}-finding-editor.png` });
      await form.getByRole("button", { name: index === 2 ? "Submit for approval" : index === 1 ? "Save evidence gap" : "Save finding" }).click();
      const title = index === 2 ? "Change submitted for approval" : index === 1 ? "Evidence gap saved" : "Finding saved";
      await expect(brief.getByRole("status")).toContainText(title);
      if (inQueue) {
        await brief.getByRole("button", { name: "Return to review" }).click();
        await expect(page.getByTestId("review-since")).toBeFocused();
        await expect(page.getByTestId("review-position")).toHaveText(before, { useInnerText: true });
        expect(new URL(page.url()).searchParams.get("rsite")).toBe(id);
      } else {
        await page.reload();
        await hideDevOverlay(page);
        await expect(brief.getByRole("status")).toContainText(title);
        await expect(brief.getByRole("status")).toContainText("Example county assessment map");
        if (index === 1) await expect(brief.getByRole("status")).toContainText("Unassigned");
        if (index === 2) {
          const res = await request.get(`/api/actions/suggestions?targetKind=site&targetId=${id}`);
          expect((await res.json()).suggestions.some((entry: { status: string; reason: string }) => entry.status === "open" && entry.reason.includes("Example county assessment map"))).toBe(true);
          await brief.getByRole("status").screenshot({ path: `review-shots/${width}-finding-approval.png` });
        }
      }
    }
    await openAs(page, "viewer", "/?site=PHX-U189&sheet=full&view=list");
    await expect(page.getByRole("region", { name: "Screening decision" }).getByRole("status")).toContainText("Finding saved");
    await expect(page.getByRole("button", { name: "Record finding", exact: true })).toHaveCount(0);
  });
}

test("opening the shortlist defers the map and Show on map preserves the canvas on return", async ({ page }) => {
  await login(page.request, "contributor");
  await page.setViewportSize({ width: 1440, height: 900 });
  await useLocalActionMap(page);
  await page.goto("/?view=list&funnel=universe&city=PHX&stage=land");
  await hideDevOverlay(page);
  const row = page.locator(".pipeline-list [data-site-row]").first();
  await expect(row).toBeVisible();
  await expect(page.locator(".stage-map")).toHaveCount(0);
  const id = await row.getAttribute("data-site-row");
  await row.getByRole("button", { name: "Show on map" }).click();
  await expect(page).toHaveURL(url => !url.searchParams.has("view") && url.searchParams.get("site") === id);
  const canvas = page.locator(".maplibregl-canvas");
  await expect(canvas).toBeVisible();
  const firstCanvas = await canvas.elementHandle();
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(canvas).toBeVisible();
  expect(await firstCanvas.evaluate(node => node.isConnected)).toBe(true);
});

for (const width of [1440, 390]) {
  test(`five-site comparison reopens with its evidence and reviewer handoff at ${width}px`, async ({ page, request }, info) => {
    test.slow();
    await login(request, "reviewer");
    const catalog = await (await request.get("/api/data/sites?city=PHX")).json();
    type Site = { properties: { site_id: string; name: string; counts_as_site: boolean; linked_deal_id?: string; city: string; origin: string } };
    const names = ["Canyon Wash", "Desert Palm Wash", "Mesa Wash", "North Valley Wash", "Sonoran Wash", "Valley Wash"];
    // These records receive persistent notes; give each viewport its own unused cohort.
    const start = width === 390 ? 20 : 14;
    const cohort = (catalog.features as Site[]).filter(f => f.properties.city === "PHX" && f.properties.origin === "universe" && f.properties.counts_as_site && !f.properties.linked_deal_id).slice(start, start + 6).map((f, i) => ({
      ...f, properties: { ...f.properties, name: names[i], address: (100 + i) + " Example Ave", business_type: "Car wash", counts_as_site: true,
        land_only: false, duplicate_of: "", in_area: true, service_area_class: "inside", land_tier: i < 5 ? "L10" : "", tenure_fail: false,
        spare_ac_own: i < 5 ? (i + 3) / 10 : null, spare_ac_own_text: "", verdict: "", owner: "", asking_price: i === 0 ? 0 : null, asking_price_display: "", asking_price_source: "", summary_why: "" },
    }));
    expect(cohort).toHaveLength(6);
    const id = cohort[0].properties.site_id;
    const source = "Example county assessment map";
    const note = async (body: string) => {
      const response = await request.post("/api/actions/notes", { data: { targetKind: "site", targetId: id, body } });
      expect(response.status()).toBe(201);
      return (await response.json()).note.id as string;
    };
    await note("Screening finding\nParcel boundary located.\nCheck: Verify parcel.\nSource: " + source);
    const gapText = width === 390 ? "Confirm the rear parcel boundary." : "Confirm rear parcel access.";
    const gapId = await note("Missing evidence\n" + gapText + "\nCheck: Verify usable land.\nSource: " + source);
    const created = await request.post("/api/actions/suggestions", { data: { targetKind: "site", targetId: id, field: "proposed_next_step", title: "Verify rear parcel access", proposedValue: "Verify rear parcel access", ownerId: "contributor" } });
    expect(created.status()).toBe(201);
    const step = (await created.json()).suggestion;
    expect((await request.post("/api/actions/suggestions/" + step.id, { data: { status: "accepted" } })).ok()).toBeTruthy();
    await page.route("**/api/data/sites**", async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/data/sites") return route.fulfill({ json: { ...catalog, features: cohort } });
      const site = cohort.find(row => path.endsWith("/" + row.properties.site_id));
      if (site) return route.fulfill({ json: site.properties });
      return route.continue();
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await openAs(page, "contributor", "/?funnel=universe&city=PHX&stage=in_area&view=list&sort=site:asc");
    const scope = page.locator(".workspace-scope:visible");
    await expect(scope).toContainText("6 sites");
    await scope.click();
    await page.getByRole("navigation", { name: "Funnel" }).getByRole("button", { name: /Open land/ }).click();
    await expect(scope).toContainText("5 sites");
    const rows = page.locator(".pipeline-list [data-site-row]");
    await expect(rows).toHaveCount(5);
    await expect(page.locator(".stage-map")).toHaveCount(0);
    const capture = async (moment: string, surface = page.locator("body")) => {
      const dir = process.env.UX_REVIEW_DIR;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      await page.addStyleTag({ content: "nextjs-portal { display:none !important }" });
      await surface.screenshot({ path: dir + "/" + width + "-" + moment + ".png", animations: "disabled" });
    };
    await capture("shortlist");
    await rows.nth(0).getByRole("checkbox").check();
    await rows.nth(1).getByRole("checkbox").check();
    const serverNavigations: string[] = [];
    page.on("request", req => {
      const url = new URL(req.url());
      if (url.pathname === "/" && url.searchParams.has("compare") && req.headers().rsc === "1") serverNavigations.push(url.search);
    });
    await page.getByTestId("selection-bar").getByRole("button", { name: "Compare" }).click();
    const tray = page.getByTestId("compare-tray");
    const figure = tray.getByRole("button", { name: "Inspect Open land for Canyon Wash" });
    await expect(figure).toBeVisible();
    const gapCounts = tray.locator('[data-compare-row="Open follow-up tasks"] td');
    await expect(gapCounts.first()).toHaveText("1");
    await expect(gapCounts.nth(1)).toHaveText("0");
    const price = tray.locator('[data-compare-row="Asking"]');
    await expect(price).toContainText("Available for 1 of 2 sites");
    await expect(price.locator("td").first()).toContainText("$0");
    await expect(price.locator("td").last()).toHaveText("Not on file");
    await mkdir("review-shots", { recursive:true });
    await price.screenshot({ path:"review-shots/"+width+"-comparison-coverage.png" });
    await capture("compare", tray);
    const downloaded = page.waitForEvent("download");
    await tray.getByRole("button",{name:"Download dated snapshot"}).click();
    const snapshot = await downloaded;
    expect(snapshot.suggestedFilename()).toMatch(/^site-comparison-.*\.csv$/);
    const contents = await readFile((await snapshot.path())!,"utf8");
    expect(contents).toContain('"Captured at"');
    expect(contents).toContain('"EBITDA"');
    expect(contents).toContain('"Canyon Wash","Desert Palm Wash"');

    await page.route("**/api/ask/status", route => route.fulfill({ json: { ready: true } }));
    await page.route("**/api/ask", route => {
      expect(route.request().postDataJSON().siteIds).toEqual(cohort.slice(0, 2).map(row => row.properties.site_id));
      return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({
        done: true, text: "Open land is recorded. [Parcel evidence](/?site=" + id + ")",
      }) + "\n\n" });
    });
    await tray.getByRole("button", { name: "Ask about these sites" }).click();
    const ask = page.getByTestId("ask-panel");
    await expect(ask.getByRole("combobox")).toHaveValue("list");
    await ask.getByRole("button", { name: "Compare fit and economics" }).click();
    await ask.getByRole("button", { name: "Ask", exact: true }).click();
    await ask.getByRole("link", { name: "Parcel evidence" }).click();
    await page.getByRole("button", { name: /Back to comparison/ }).click();
    await expect(tray).toBeVisible();
    await figure.click();
    const drawer = page.locator("aside.drawer");
    await expect(drawer).toHaveAttribute("data-record", id);
    await expect(drawer.locator('[data-evidence="open-land"]')).toBeInViewport();
    await capture("evidence", drawer);
    await drawer.getByRole("tab",{name:"Site fit"}).focus();
    await page.keyboard.press("ArrowRight");
    const economics = drawer.getByRole("tab",{name:"Market"});
    await expect(economics).toBeFocused();
    await expect(economics).toHaveAttribute("aria-selected","true");
    await expect(drawer.getByRole("tabpanel",{name:"Market"})).toContainText("Market context");
    await drawer.locator(".drawer-scroll").evaluate(node=>node.scrollTo({top:0,behavior:"instant"}));
    await capture("record",drawer);

    await drawer.getByRole("button", { name: /Back to comparison/ }).click();
    await expect(figure).toBeFocused();
    expect(serverNavigations).toHaveLength(0);
    await tray.getByRole("button", { name: "Save comparison" }).click();
    const title = width === 390 ? "Phoenix field review" : "Phoenix finalists";
    const name = info.retry ? title + " · retry " + info.retry : title;
    const form = tray.getByRole("form", { name: "Save comparison" });
    await form.getByLabel("Comparison name").fill(name);
    await page.route("**/api/actions/views", async route => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch();
      return route.abort("failed");
    }, { times: 1 });
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(form.getByRole("alert")).toBeVisible();
    await form.getByRole("button", { name: "Save", exact: true }).click();
    await expect(tray.getByRole("status").filter({ hasText: name })).toBeVisible();
    await tray.getByRole("button", { name: "Saved views" }).click();
    const row = page.getByTestId("views-panel").getByRole("listitem").filter({ hasText: name });
    await expect(row).toHaveCount(1);
    await row.getByRole("button", { name: "Open", exact: true }).click();
    await expect(scope).toContainText("5 sites");
    await expect(page).toHaveURL(/stage=land/);
    expect(new URL(page.url()).searchParams.get("sort")).toBe("site:asc");
    await expect(tray.getByRole("status").filter({ hasText: name })).toBeVisible();
    await capture("saved", tray);
    await expect(figure).toBeVisible();
    await figure.click();
    await page.getByRole("tab", {name:"Overview",exact:true}).click();
    const brief = drawer.getByRole("region", { name: "Screening decision" });
    await expect(brief).toContainText(source);
    const gap = brief.getByRole("status");
    await expect(gap).toContainText(gapText);
    await expect(gap).toContainText("Unassigned");
    await expect(gap).not.toContainText("Verify rear parcel access");
    await gap.getByRole("button", { name: "Propose gap action" }).click();
    const work = drawer.getByTestId("next-step-form");
    await expect(work.getByLabel("Title")).toHaveValue(gapText);
    await work.getByLabel("Assignee", { exact: true }).selectOption("contributor");
    await work.getByLabel("Due", { exact: true }).fill("2030-04-15");
    await work.getByRole("button", { name: "Submit for approval" }).click();
    await expect(work).toBeHidden();
    await page.getByRole("tab", {name:"Overview",exact:true}).click();
    await expect(gap).toContainText("Awaiting approval");
    await expect(gap).toContainText("Contributor");
    await expect(gap).toContainText("2030-04-15");
    const proposals = (await (await request.get("/api/actions/suggestions?targetKind=site&targetId=" + id)).json()).suggestions;
    const linked = proposals.find((p: { reason: string }) => p.reason.endsWith("note=" + gapId));
    expect(linked.status).toBe("open");
    expect((await request.post("/api/actions/suggestions/" + linked.id, { data: { status: "accepted" } })).ok()).toBe(true);
    await page.reload();
    await expect(gap).toContainText("Approved");
    const workNav = page.getByRole("navigation",{name:"Acquisition workspace"});
    await workNav.getByRole("button",{name:"My work",exact:true}).click();
    const personalWork = page.getByRole("region",{name:"My work"});
    await expect(personalWork.getByRole("button",{name:gapText,exact:true})).toBeVisible();
    await personalWork.getByRole("button",{name:/Team evidence gaps/}).click();
    const assignment = personalWork.getByRole("button",{name:gapText,exact:true});
    await assignment.click();
    await expect(page).toHaveURL(new RegExp("note="+gapId));
    await drawer.getByRole("button",{name:"Back to My work"}).click();
    await expect(assignment).toBeFocused();
    await expect(personalWork.getByRole("button",{name:/Team evidence gaps/})).toHaveAttribute("aria-pressed","true");
    const item = personalWork.getByRole("listitem").filter({has:page.getByRole("button",{name:gapText,exact:true})});
    await mkdir("review-shots",{recursive:true});
    await item.screenshot({path:"review-shots/"+width+"-work-handoff.png"});
    await item.getByRole("button",{name:"View proposal"}).click();
    await expect(page).toHaveURL(new RegExp("workItem="+linked.id));
    await page.goBack();
    await expect(item.getByRole("button",{name:"View proposal"})).toBeFocused();
    await capture("assigned",personalWork.locator(".work-page"));
    await personalWork.getByRole("button",{name:"Return to workspace"}).click();
    await expect(gap).toContainText("Approved");
    const activeWork = await request.get("/api/actions/work");
    expect(activeWork.ok()).toBeTruthy();
    expect((await activeWork.json()).rows).toEqual(expect.arrayContaining([expect.objectContaining({site:id,note:gapId,owner:"contributor",due:"2030-04-15"})]));

    await gap.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await capture("gap-action", gap);
    await gap.getByRole("button", { name: "Open evidence thread" }).click();
    await expect(drawer.getByTestId("next-step").getByRole("link", { name: "Open evidence thread" })).toHaveAttribute("href", new RegExp("note=" + gapId));
    const thread = drawer.locator('[data-note-id="' + gapId + '"]');
    await expect(thread).toContainText(gapText);
    expect(new URL(page.url()).searchParams.get("note")).toBe(gapId);
    await drawer.getByRole("tab", {name:"Overview"}).click();
    await expect(brief.getByRole("time").first()).toBeAttached();
    await brief.locator("summary").filter({ hasText: "Earlier findings" }).click();
    await expect(brief).toContainText("Parcel boundary located.");
    await capture("handoff", brief);
    expect((await request.post("/api/actions/notes", { data: { targetKind: "site", targetId: id, parentId: gapId, body: "Field check confirmed the access line on the assessment map." } })).ok()).toBe(true);
    expect((await request.post("/api/actions/notes/" + gapId + "/resolve", { data: {} })).ok()).toBe(true);
    await page.reload();
    await expect(gap).toContainText("Evidence gap resolved");
    await gap.getByRole("button", { name: "Open evidence thread" }).click();
    await expect(thread).toContainText("Field check confirmed");
    const jobs = page.getByRole("navigation",{name:"Acquisition workspace"});
    await jobs.getByRole("button",{name:"My work",exact:true}).click();
    const hub = page.getByRole("region",{name:"My work"});
    await expect(hub).toBeVisible();
    await hub.getByRole("button",{name:/Team evidence gaps/}).click();
    await expect(hub.getByRole("button",{name:gapText,exact:true})).toHaveCount(0);
    await capture("jobs",hub);
    await hub.getByRole("button",{name:"Return to workspace"}).click();
    await expect(thread).toContainText("Field check confirmed");

    await drawer.getByRole("tab", {name:"Overview"}).click();
    await expect(gap.getByRole("button", { name: "Propose gap action" })).toHaveCount(0);
  });
}

for (const width of [1440,390]) {
  test(`request missing evidence from Compare at ${width}px`, async ({page,request}) => {
    await login(request,"reviewer");
    const catalog = await (await request.get("/api/data/sites?city=PHX")).json();
    const sites = catalog.features.filter((f:{properties:{origin:string;linked_deal_id?:string}})=>f.properties.origin==="universe" && !f.properties.linked_deal_id).slice(width===390?2:0,width===390?4:2);
    sites.forEach((f:{properties:Record<string,unknown>},i:number)=>Object.assign(f.properties,{name:["Example North","Example South"][i],zoning:"",address:"Example street"}));
    const ids = sites.map((f:{properties:{site_id:string}})=>f.properties.site_id);
    await page.route("**/api/data/sites?**",route=>route.fulfill({json:{...catalog,features:sites}}));
    await page.setViewportSize({width,height:width===390?844:900});
    await openAs(page,"contributor","/?funnel=universe&city=PHX&view=list&compare="+ids.join("|"));
    const cell = page.getByRole("button",{name:"Check missing Zoning for Example North"});
    await page.route("**/api/actions/comparison-evidence?**",route=>route.fulfill({status:503,json:{}}));
    await cell.click();
    const sheet = page.locator("dialog.compare-evidence-sheet[open]");
    await expect(sheet.getByRole("alert")).toContainText("Couldn’t check");
    await page.unroute("**/api/actions/comparison-evidence?**");
    await expect(sheet.getByRole("button",{name:"Request evidence"})).toHaveCount(0);
    await sheet.getByRole("button",{name:"Retry"}).click();
    await sheet.getByLabel("Owner").selectOption("reviewer");
    await sheet.getByLabel("Evidence needed").fill("Confirm permitted use.");
    await mkdir("review-shots",{recursive:true});
    await sheet.screenshot({path:"review-shots/"+width+"-comparison-request.png"});
    await page.route("**/api/actions/comparison-evidence?**", async route=>{
      await route.fetch();
      await route.abort("failed");
    },{times:1});
    await sheet.getByRole("button",{name:"Request evidence"}).click();
    await expect(sheet.getByRole("alert")).toBeVisible();
    await expect(sheet.getByLabel("Evidence needed")).toHaveValue("Confirm permitted use.");
    await sheet.getByRole("button",{name:"Request evidence"}).click();
    await expect(sheet).toContainText("reviewer");
    await sheet.getByRole("button",{name:"Close evidence request"}).click();
    await expect(cell).toBeFocused();
    await cell.click();
    await expect(sheet.getByRole("button",{name:"View follow-up"})).toBeVisible();
    const query = new URLSearchParams({targetKind:"site",targetId:ids[0],measure:"zoning"});
    const api = "/api/actions/comparison-evidence?"+query;
    const existing = (await (await request.get(api)).json()).followUp;
    const draft = {data:{description:"Check again"},headers:{"Idempotency-Key":crypto.randomUUID()}};
    expect((await (await request.post(api,draft)).json()).followUp.note).toBe(existing.note);
    const work = (await (await request.get("/api/actions/work")).json()).rows;
    expect(work.filter((r:{note:string})=>r.note===existing.note)).toHaveLength(1);
    query.set("measure","power");
    expect((await (await request.get("/api/actions/comparison-evidence?"+query)).json()).followUp).toBeNull();
    await login(request,"viewer");
    expect((await request.post(api,draft)).status()).toBe(403);
    await sheet.getByRole("button",{name:"View follow-up"}).click();
    await expect(page).toHaveURL(new RegExp("note="+existing.note));
    await page.getByRole("button",{name:/Back to comparison/}).click();
    await expect(cell).toBeFocused();
  });
}

for (const width of [1440, 390]) {
  test(`revisit a frontage-only site when its utility confirms on-site service at ${width}px`, async ({ page, request }, info) => {
    test.slow();
    await login(request, "reviewer");
    const catalog = JSON.parse(await readFile("data/generated/sites.geojson", "utf8"));
    type Fixture = { properties: Record<string, unknown> & { site_id: string } };
    const start = width === 390 ? 12 : 10;
    const ids: string[] = catalog.features.filter((f: Fixture) => f.properties.city === "PHX" &&
      f.properties.origin === "universe" && !f.properties.linked_deal_id && f.properties.counts_as_site)
      .slice(start, start + 2).map((f: Fixture) => f.properties.site_id);
    expect(ids).toHaveLength(2);
    const sites = ids.map((id, i) => ({
      type: "Feature", geometry: { type: "Point", coordinates: [-112.07 + i * 0.01, 33.45] },
      properties: { site_id: id, city: "PHX", origin: "universe", counts_as_site: true, in_area: true,
        service_area_class: "inside", business_type: "Car wash", land_only: false, coord_status: "located",
        name: ["Canyon Wash", "Mesa Wash"][i], address: "Example avenue",
        asking_price: i === 0 ? 400000 : 600000, asking_price_source: "Example listing",
        ...(i === 0 ? { cap_b_frontage: 2.1, cap_b_source: "Example utility hosting map",
          cap_b_confidence: "Estimated", cap_b_as_of: "2030-01-10" } :
          { cap_c_amps: 800, cap_c_volts: 480, cap_c_phase: "3-phase", cap_c_confidence: "Verified",
            cap_c_source: "Example utility letter", cap_c_as_of: "2030-01-11" }) },
    }));
    const dealId = width === 390 ? "PIPE-PHX-9011" : "PIPE-PHX-9012";
    Object.assign(sites[1].properties, {linked_deal_id:dealId});
    const linked = { ...sites[1], properties: {...sites[1].properties, deal_id:dealId, universe_id:ids[1],
      kind:"pipeline", stage_group:"desk", stage:"Desk screen", financials_open:true, saving_vs_hub:"18%",
      figures_source:"Example deal record", figures_status:"shown" } };
    const pricing = { deals: { [dealId]: { land_estimate:240000, land_estimate_display:"$240,000",
      business_value:360000, business_value_display:"$360,000", cash_flow_label:"EBITDA", earnings_multiple_which:"EBITDA",
      stated_cash_flow:90000, stated_cash_flow_display:"$90,000", earnings_period:"FY 2029", earnings_basis:"Broker-stated",
      earnings_multiple:6.7, earnings_multiple_display:"6.7x", business_multiple:4, business_multiple_display:"4.0x",
      business_multiple_basis:"Estimate", pricing_eligible:true } } };
    // Only the isolated Actions test database is writable. Use the ordinary catalog
    // and detail endpoints so a projection that drops a sourced field fails this test.
    const database = "postgres://postgres:postgres@127.0.0.1:55433/postgres";
    const previous = await withConnectionString(database, async sql => {
      await migrate(sql, { connectionString: database });
      return selectLive(sql);
    });
    const published: string[] = [];
    const refresh = async () => {
      const result = await request.post("/api/data/revalidate", { headers: { authorization: "Bearer e2e-snapshot-secret-not-for-production" } });
      expect(result.ok()).toBeTruthy();
    };
    const publish = async () => {
      const snapshot = await withConnectionString(database, sql => publishSnapshot(sql, {
        sourceRunId: `decision-test-${width}-${info.retry}-${published.length}`,
        workbookModifiedAt: null, gitSha: "test",
        files: [{ name: "sites.geojson", body: JSON.stringify({ type: "FeatureCollection", features: sites }) },
          { name: "deals.geojson", body: JSON.stringify({ type: "FeatureCollection", features: [linked] }) },
          { name:"pricing.json", body:JSON.stringify(pricing) }],
      }));
      published.push(snapshot.id);
      await refresh();
    };
    try {
      await publish();
      const target = new URLSearchParams({ targetKind: "site", targetId: ids[0], measure: "power" });
      const response = await request.post("/api/actions/comparison-evidence?" + target, {
        headers: { "Idempotency-Key": crypto.randomUUID() },
        data: { description: "Verify service with the field survey.", owner: "contributor", due: "2030-04-15" },
      });
      expect(response.ok()).toBeTruthy();
      const { followUp } = await response.json();
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await openAs(page, "reviewer", "/?city=PHX&stage=universe&funnel=universe&view=list&compare=" + ids.join("|"));
      const tray = page.getByTestId("compare-tray");
      const power = tray.locator('[data-compare-row="On-site service"]');
      await expect(power.locator("td").first()).toContainText("Unconfirmed");
      await expect(power.locator("td").last()).toContainText("Verified");
      const street = tray.locator('[data-compare-row="Street-frontage hosting"]');
      await expect(street.locator("td").first()).toContainText("2.1 MW");
      await expect(tray.locator('[data-compare-row="Asking"] td').first()).toContainText("$400,000");
      await mkdir("review-shots", { recursive: true });
      await tray.screenshot({path:`review-shots/${width}-power-comparison.png`});
      const multiple = tray.locator('[data-compare-row="Business-only multiple"] td').last();
      await expect(multiple).toContainText("4.0x");
      await expect(multiple).toContainText("FY 2029");
      await multiple.getByRole("button").click();
      await expect(page.locator('[data-financial-measure="Business-only multiple"]')).toBeInViewport();
      await page.getByRole("button",{name:/Back to comparison/}).click();
      const savings = tray.locator('[data-compare-row="Savings versus hub"] td').last();
      await expect(savings).toContainText("18%");
      const section = tray.getByRole("combobox", {name:"Comparison section"});
      await section.selectOption("Acquisition economics");
      await expect(tray.locator('[data-compare-row="On-site service"]')).toHaveCount(0);
      await tray.screenshot({path:`review-shots/${width}-acquisition-economics.png`});
      await section.selectOption("Power evidence");
      await power.locator("td").first().getByRole("button").click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toContainText("contributor");
      await sheet.getByRole("button", {name:"View follow-up"}).click();
      await expect(sheet).toContainText("Verify service with the field survey.");
      await sheet.getByRole("button", {name:"Close evidence request"}).click();
      await tray.getByRole("button", { name: "Save comparison" }).click();
      const form = tray.getByRole("form", { name: "Save comparison" });
      await form.getByLabel("Comparison name").fill(`Field survey ${width} ${info.retry}`);
      await form.getByLabel("Share with the team").check();
      await form.getByRole("button", { name: "Save", exact: true }).click();
      await tray.getByRole("button", { name: "Record decision" }).click();
      const brief = tray.getByRole("region", { name: "Comparison decision" });
      await brief.getByRole("combobox", { name: "Decision", exact: true }).selectOption(ids[1]);
      await brief.getByLabel("Reason").fill("Prefer Mesa Wash for its verified service. Canyon Wash costs less and has only a street hosting estimate.");
      await brief.getByLabel("Cite a figure").selectOption({ label: "Canyon Wash · On-site service" });
      await brief.getByRole("button", { name: "Add citation" }).click();
      for (const label of ["Mesa Wash · On-site service", "Canyon Wash · Street-frontage hosting", "Mesa Wash · Business-only multiple", "Mesa Wash · Savings versus hub"]) {
        await brief.getByLabel("Cite a figure").selectOption({label});
        await brief.getByRole("button", { name: "Add citation" }).click();
      }
      await brief.getByRole("button", { name: "Save decision" }).click();
      await expect(brief).toContainText("Awaiting approval");
      const savedUrl = new URL(page.url());
      expect(savedUrl.searchParams.get("savedView")).toBeTruthy();
      const proposals = await (await request.get("/api/actions/suggestions?targetKind=site&targetId=" + ids[0])).json();
      const proposal = proposals.suggestions.find((p: { reason: string }) => p.reason.endsWith("note=" + followUp.note));
      expect((await request.post("/api/actions/suggestions/" + proposal.id, { data: { status: "accepted" } })).ok()).toBeTruthy();
      Object.assign(sites[0].properties, { cap_c_amps: 400, cap_c_volts: 480, cap_c_phase: "3-phase", cap_c_source: "Example utility confirmation", cap_c_confidence: "Verified", cap_c_as_of: "2030-02-01" });
      await publish();
      await login(page.request, "viewer");
      await page.goto(savedUrl.pathname + savedUrl.search);
      await expect(brief).toContainText("Prefer Mesa Wash");
      await expect(brief).toContainText("Not on file → 400 A");
      await expect(brief).toContainText("Approved");
      await expect(brief).toContainText("2030-04-15");
      await expect(brief.getByRole("button", { name: "Revise decision" })).toHaveCount(0);
      await mkdir("review-shots", { recursive: true });
      await brief.screenshot({ path: `review-shots/${width}-comparison-decision.png` });
      await brief.getByRole("button", { name: "Inspect on-site service" }).first().click();
      await expect(page.locator("aside.drawer")).toContainText("Example utility confirmation");
      await page.getByRole("button", { name: /Back to comparison/ }).click();
      await brief.getByRole("button", { name: /Follow-up/ }).click();
      await expect(page).toHaveURL(new RegExp("note=" + followUp.note));
      await login(page.request, "reviewer");
      await page.goto("/?loops=work&workFilter=decisions");
      const hub = page.getByRole("region", { name:"My work" });
      const change = hub.locator(".decision-work-row").filter({ hasText:`Field survey ${width} ${info.retry}` });
      await expect(change).toContainText("New evidence");
      await expect(change).toContainText("400 A");
      await hub.screenshot({path:`review-shots/${width}-decision-queue.png`});
      await change.getByRole("link", { name:"Canyon Wash · On-site service" }).click();
      const citation = brief.locator("[data-focused-citation=true]");
      await expect(citation).toBeFocused();
      await expect(citation).toContainText("Example utility confirmation");
      await brief.screenshot({ path:`review-shots/${width}-decision-to-revisit.png` });
      await citation.getByRole("button", { name:"Keep decision" }).click();
      await expect(citation).toContainText("Kept by reviewer");
      await brief.getByRole("link", { name:"Back to My work" }).click();
      await expect(hub.getByText("Your saved decisions are up to date.", { exact:true })).toBeVisible();
      Object.assign(sites[0].properties, { cap_c_amps: 600 });
      await publish();
      await page.reload();
      await expect(change).toContainText("600 A");
      await change.getByRole("link").click();
      await citation.getByRole("button", { name:"Revise decision" }).click();
      await brief.getByRole("combobox", { name:"Decision", exact:true }).selectOption("hold");
      await brief.getByLabel("Reason").fill("Hold both sites pending a service quote.");
      await brief.getByRole("button", { name:"Save decision" }).click();
      await expect(brief.getByRole("heading")).toHaveText("Hold all sites");
      await expect(brief).toContainText("Reviewed Canyon Wash · On-site service");
      await brief.getByRole("link", { name:"Back to My work" }).click();
      await expect(hub.getByText("Your saved decisions are up to date.", { exact:true })).toBeVisible();

    } finally {
      await withConnectionString(database, async sql => {
        for (const id of published) await sql.query("DELETE FROM snapshots WHERE id = $1", [id]);
        if (previous) await sql.query("UPDATE snapshots SET status = 'live' WHERE id = $1", [previous.id]);
      });
      await refresh();
    }
  });
}

for (const width of [390,1440]) {
  test(`cite a partial-year statement separately from the deal record at ${width}px`, async ({page,request}, info) => {
    test.slow();
    await login(request,"reviewer");
    const ids = (await pipelineDeals(request)).slice(0,2);
    const database = "postgres://postgres:postgres@127.0.0.1:55433/postgres";
    const periodId = "PP-citation-" + width;
    const lineId = "PL-citation-" + width;
    const year = width === 390 ? 2031 : 2032;
    const start = year + "-01-01";
    await withConnectionString(database, async sql => {
      await migrate(sql,{connectionString:database});
      await sql.query(`INSERT INTO pnl_periods(entity_id,site_id,grain,period_start,period_end,year,month,business_type,version,updated_by)
        VALUES($1,$2,'monthly',$3,$4,$5,1,'car_wash',1,'fixture') ON CONFLICT DO NOTHING`,[periodId,ids[0],start,year+"-01-31",year]);
      await sql.query(`INSERT INTO pnl_lines(entity_id,period_id,site_id,line_code,amount,amount_text,status,source_document,source_page,captured_at,captured_at_iso,version,updated_by)
        VALUES($1,$2,$3,'ebitda',42000,'42000','reported','Example operating statement','2',now(),'2026-11-25T12:00:00+00:00',1,'fixture') ON CONFLICT DO NOTHING`,[lineId,periodId,ids[0]]);
    });
    try {
      await page.route("**/api/data/deals",async route=>{
        const response=await route.fetch(),data=await response.json();
        const row=data.features.find((f:{properties:{deal_id:string}})=>f.properties.deal_id===ids[0]);
        Object.assign(row.properties,{name:"Example Wash",address:"Example parcel",kind:"pipeline",financials_open:true,
          stated_cash_flow:97000,stated_cash_flow_display:"$97,000",cash_flow_label:"SDE",earnings_period:"Prior fiscal year",figures_source:"Example broker record"});
        await route.fulfill({response,json:data});
      });
      await page.setViewportSize({width,height:width === 390 ? 844 : 900});
      await openAs(page,"reviewer","/?funnel=pipeline&view=list&compare="+ids.join("|"));
      const tray=page.getByTestId("compare-tray");
      await expect(tray.locator('[data-compare-row="Cash flow"]')).toContainText("$97,000");
      const statement=tray.locator('[data-compare-row="Statement EBITDA"]');
      await expect(statement).toContainText("$42,000");
      await tray.getByRole("button",{name:"Save comparison"}).click();
      const form=tray.getByRole("form",{name:"Save comparison"});
      await form.getByLabel("Comparison name").fill("Statement review "+width+" "+info.retry);
      await form.getByRole("button",{name:"Save",exact:true}).click();
      await tray.getByRole("button",{name:"Record decision"}).click();
      const brief=tray.getByRole("region",{name:"Comparison decision"});
      await brief.getByRole("combobox",{name:"Decision",exact:true}).selectOption(ids[0]);
      await brief.getByLabel("Reason").fill("Use the captured operating statement for this review.");
      await brief.getByLabel("Cite a figure").selectOption({value:ids[0]+"|statement_ebitda|"+year+"|monthly|1-1"});
      await brief.getByRole("button",{name:"Add citation"}).click();
      await brief.getByRole("button",{name:"Save decision"}).click();
      await expect(brief.getByRole("button",{name:"Inspect statement EBITDA"})).toBeVisible();
      await page.reload();
      await expect(brief).toContainText("$42,000");
      await expect(brief).toContainText("Example operating statement");
      await brief.getByRole("button",{name:"Inspect statement EBITDA"}).click();
      const linked=page.locator(width===390 ? ".pnl-phone-line[data-linked=true] button" : ".pnl-desktop td[data-linked=true]").first();
      await expect(linked).toContainText("$42,000");
      await page.getByRole("button",{name:"Close profit and loss"}).click();
      await mkdir("review-shots",{recursive:true});
      await brief.screenshot({path:"review-shots/"+width+"-statement-citation.png"});
      const missing=tray.locator('[data-compare-row="Statement SDE"] td').first();
      await missing.getByRole("button").click();
      await expect(page.locator("dialog[open]")).toContainText("Statement SDE");
    } finally {
      await withConnectionString(database, async sql => {
        await sql.query("DELETE FROM pnl_lines WHERE entity_id=$1",[lineId]);
        await sql.query("DELETE FROM pnl_periods WHERE entity_id=$1",[periodId]);
      });
    }
  });
}
