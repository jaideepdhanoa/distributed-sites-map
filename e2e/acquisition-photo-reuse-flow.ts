import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import sharp from "sharp";

async function login(request: APIRequestContext, username: string) {
  const response = await request.post("/api/login", { data: { username, password: process.env.E2E_PASSWORD || "e2e-pass-actions" } });
  expect(response.status()).toBe(200);
}

async function expectUnavailable(page: Page, path: string) {
  await page.goto(path);
  await expect(page.getByText(/could not be found|not found/i).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Shared property photos" })).toHaveCount(0);
}

test("a custodian shares one photo with Distributed Sites and withdrawing it closes the saved URLs", async ({ page, browser, playwright, baseURL }, info) => {
  test.slow();
  const number = [67, 68, 69][info.retry] ?? 81;
  const target = "PIPE-PHX-" + String(number).padStart(4, "0");
  const name = "Example photo referral " + randomUUID().slice(0, 8);
  const sourceKey = String(Date.now());
  const record = { sourceSystem: "asana", sourceKey, revision: "sample", recordKind: "lead", visibility: "workspace",
    sourceUrl: "https://app.asana.com/1/10001/project/20002/task/" + sourceKey, observedAt: "2026-01-11T12:00:00Z",
    market: "Phoenix", address: (9700 + number) + " Fixture Avenue", siteName: name, facts: {} };
  const seed = await page.request.post("/api/acquisition/import", {
    headers: { Authorization: "Bearer e2e-acquisition-import", "Idempotency-Key": randomUUID() }, data: { records: [record] },
  });
  expect(seed.status()).toBe(200);
  const [siteId] = (await seed.json()).sites as string[];
  await login(page.request, "sharedreviewer");
  const linkPath = "/api/acquisition/property-link";
  const before = await page.request.get(linkPath + "?" + new URLSearchParams({ siteId, q: target }));
  expect(before.status()).toBe(200);
  const match = await before.json();
  const selected = match.candidates.find((c: {siteId: string}) => c.siteId === target);
  expect(selected).toBeTruthy();
  const linked = await page.request.post(linkPath, { headers: { "Sec-Fetch-Site": "same-origin", "Idempotency-Key": randomUUID() },
    data: { siteId, siteVersion: match.siteVersion, expectedRevision: match.revision, action: "link",
      distributedSiteId: target, distributedVersion: selected.version, reason: "Synthetic survey confirms the same property." } });
  expect(linked.status()).toBe(200);
  const { placeId } = await linked.json();
  expect(placeId).toBeTruthy();
  expect(placeId).not.toBe(siteId);
  const sourcePhotos = "/api/acquisition/photos?" + new URLSearchParams({ siteId });
  const buffer = await sharp({ create: { width: 13, height: 17, channels: 3, background: "#284d65" } }).png().toBuffer();
  async function upload(caption: string) {
    const res = await page.request.post(sourcePhotos, {
      headers: { "Sec-Fetch-Site": "same-origin", "Idempotency-Key": randomUUID() },
      multipart: {
        metadata: JSON.stringify({ siteId, siteVersion: match.siteVersion, sourceKey, sourceSystem: "asana", sourceRevision: "sample",
          category: "Approach", caption, attribution: "Original private intake credit", observedOn: "2026-01-10" }),
        photo: { name: "synthetic.png", mimeType: "image/png", buffer },
      },
    });
    expect(res.status()).toBe(201);
    return String((await res.json()).id);
  }
  const privateCaption = "Original intake entrance";
  const first = await upload(privateCaption);
  const second = await upload("Separate private loading bay");
  const nativePhoto = sourcePhotos + "&photoId=" + first;
  const endpoint = "/api/property-photos";
  const listing = endpoint + "?" + new URLSearchParams({ distributedSiteId: target });
  const bytes = listing + "&photoId=" + first;
  const control = endpoint + "?" + new URLSearchParams({ siteId, photoId: first });
  const publicCaption = "North entrance " + randomUUID().slice(0, 8);
  const credit = "Example photographer";

  const viewer = await browser.newContext({ baseURL, viewport: { width: 390, height: 850 } });
  const limited = await playwright.request.newContext({ baseURL });
  const anonymous = await playwright.request.newContext({ baseURL });
  try {
    await login(viewer.request, "viewer");
    await login(limited, "projectreviewer");
    const reader = await viewer.newPage();
    await expectUnavailable(reader, "/properties/" + placeId);
    await reader.goto("/properties/" + siteId);
    await expect(reader.getByRole("heading", { name: "Source summary", exact: true })).toBeVisible();
    await expect(reader.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(reader.getByRole("button", { name: "Property evidence", exact: true })).toHaveCount(0);
    await expect(reader.getByText(privateCaption, { exact: true })).toHaveCount(0);
    expect((await anonymous.get(listing)).status()).toBe(401);
    expect((await viewer.request.get(control)).status()).toBe(403);
    const unpublished = await limited.get(listing);
    expect(unpublished.status()).toBe(200);
    expect((await unpublished.json()).photos).toEqual([]);
    expect((await limited.get(control)).status()).toBe(403);
    const denied = await limited.post(endpoint, { headers: { "Sec-Fetch-Site": "same-origin", "Idempotency-Key": randomUUID() },
      data: { siteId, photoId: first, expectedRevision: 0, linkRevision: 1, action: "publish",
        rightsBasis: "owned", displayCaption: publicCaption, displayCredit: credit } });
    expect(denied.status()).toBe(403);
    expect((await (await limited.get(sourcePhotos)).json()).canManageReuse).toBe(false);
    expect((await viewer.request.get(bytes)).status()).toBe(404);

    await page.goto("/properties/" + siteId);
    await page.getByRole("button",{name:"Source history",exact:true}).click();
    await page.getByText("Referral photo history",{exact:true}).click();
    const photos = page.getByRole("region", { name: "Referral photo history" });
    const figure = photos.locator("figure").filter({ has: page.getByRole("img", { name: privateCaption, exact: true }) });
    await figure.getByRole("button", { name: "Manage photo sharing" }).click();
    await figure.getByLabel("Reuse rights").selectOption("permitted");
    await figure.getByLabel("Caption for Distributed Sites").fill(publicCaption);
    await figure.getByLabel("Credit for Distributed Sites").fill(credit);
    await figure.getByRole("button", { name: "Share photo", exact: true }).click();
    await expect(figure.getByText("Photo shared with Distributed Sites.")).toBeVisible();

    const found = await viewer.request.get(listing);
    expect(found.status()).toBe(200);
    expect(found.headers()["cache-control"]).toContain("no-store");
    const shared = await found.json();
    expect(shared.photos.find((p: {id: string}) => p.id === first)).toEqual({
      id: first, category: "Approach", caption: publicCaption, attribution: credit, observedOn: "2026-01-10", width: 13, height: 17,
    });
    expect(shared.photos.some((p: {id: string}) => p.id === second)).toBe(false);
    const photo = await viewer.request.get(bytes);
    expect(photo.status()).toBe(200);
    expect(photo.headers()["content-type"]).toContain("image/jpeg");
    expect(photo.headers()["cache-control"]).toContain("no-store");
    expect(await photo.body()).toEqual(await (await page.request.get(nativePhoto)).body());
    expect((await viewer.request.get(listing + "&photoId=" + second)).status()).toBe(404);
    expect((await anonymous.get(bytes)).status()).toBe(401);
    expect((await viewer.request.get(nativePhoto)).status()).toBe(403);
    await reader.goto("/properties/" + placeId);
    const gallery = reader.getByRole("region", { name: "Shared property photos" });
    const image = gallery.getByRole("img", { name: publicCaption, exact: true });
    await image.scrollIntoViewIfNeeded();
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(13);
    await expect(gallery).toContainText(credit);
    await expect(reader.getByText(privateCaption, { exact: true })).toHaveCount(0);
    await expect(reader.getByRole("heading", { name, exact: true })).toHaveCount(0);
    await reader.goto("/properties/" + siteId);
    await expect(reader.getByRole("heading", { name: "Source summary", exact: true })).toBeVisible();
    await expect(gallery).toHaveCount(0);
    await expectUnavailable(reader, "/properties/" + randomUUID());

    // Reopen from a fresh read before withdrawing. The Distributed Sites user keeps the same login and original byte URL.
    await page.reload();
    await page.getByText("Referral photo history",{exact:true}).click();
    await figure.getByRole("button", { name: "Manage photo sharing" }).click();
    await figure.getByRole("button", { name: "Withdraw shared photo" }).click();
    await expect(figure.getByText("Shared photo withdrawn.")).toBeVisible();
    const withdrawn = await viewer.request.get(listing);
    expect(withdrawn.status()).toBe(200);
    expect((await withdrawn.json()).photos.some((p: {id: string}) => p.id === first)).toBe(false);
    expect((await viewer.request.get(bytes)).status()).toBe(404);
    expect((await page.request.get(nativePhoto)).status()).toBe(200);
    await expectUnavailable(reader, "/properties/" + placeId);
    await reader.goto("/properties/" + target);
    await expect(reader.getByRole("link", { name: "Open Distributed Sites map and analysis" })).toBeVisible();
    await expect(gallery).toHaveCount(0);

    await login(viewer.request, "acqreviewer");
    await reader.goto("/properties/" + siteId);
    await expect(reader.getByRole("heading", { name, exact: true })).toBeVisible();
    const ask = reader.getByRole("link", { name: "Ask about this site", exact: true });
    await expect(ask).toBeVisible();
    await ask.click();
    await expect(reader).toHaveURL(url => url.pathname === "/" && url.searchParams.get("site") === target);
  } finally {
    await viewer.close();
    await limited.dispose();
    await anonymous.dispose();
  }
});
