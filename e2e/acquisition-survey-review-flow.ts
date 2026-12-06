import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

for (const width of [1360, 390]) {
  test("review a corrected broker survey in the property dossier at " + width + "px", async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const batch = randomUUID().slice(0, 8);
    const address = "510 " + batch + " Example Street, Suite 2";
    const originalDay = "2026-01-02T16:00:00.000Z", correctedDay = "2026-01-03T16:00:00.000Z";
    const ids: string[] = [], keys: string[] = [];
    for (const [index, day] of [originalDay, correctedDay].entries()) {
      const mail = digest(batch + day), rent = index ? "19" : "18";
      const row = { sourceSystem: "gmail", recordKind: "lead", visibility: "restricted", sourceKey: mail + "/option/" + digest(address).slice(0, 24),
        revision: digest(mail + rent), sourceUrl: "https://mail.google.com/mail/u/fixture%40example.test/#all/" + batch,
        observedAt: day, sourceUpdatedAt: day, market: "Example market", siteName: address, address,
        sourceText: address + "\nRent: " + rent + " per square foot.", facts: { "Submission date": day, "Intake channel": "Forwarded acquisition submission" } };
      const response = await page.request.post("/api/acquisition/import", { headers: { Authorization: "Bearer e2e-acquisition-import",
        "Idempotency-Key": randomUUID() }, data: { records: [row] } });
      expect(response.status()).toBe(200);
      ids.push((await response.json()).sites[0]); keys.push(row.sourceKey);
    }
    const signed = await page.request.post("/api/login", { data: { username: "acqreviewer", password: process.env.E2E_PASSWORD || "e2e-pass-actions" } });
    expect(signed.ok()).toBeTruthy();
    const reference = { siteId: ids[0], sourceSystem: "gmail", sourceKey: keys[0] };
    const publication = await page.request.get("/api/acquisition/publication", { params: reference });
    expect(publication.ok()).toBeTruthy();
    const original = await publication.json();
    const grant = await page.request.post("/api/acquisition/publication", { headers: { "idempotency-key": randomUUID(),
      Origin: new URL(publication.url()).origin }, data: { ...reference, revision: original.revision,
      expectedSummaryVersion: original.summaryVersion, action: "publish", summary: original.suggested } });
    expect(grant.status()).toBe(200);
    await page.goto("/properties/" + ids[1] + "?section=history");
    const review = page.getByRole("region", { name: "Broker survey revisions" });
    await review.getByRole("button", { name: "Compare with earlier survey" }).click();
    await review.getByLabel("Earlier survey option").selectOption(ids[0]);
    await expect(review.getByText("Corrected terms", { exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "Save reviewed options (0)" })).toBeDisabled();
    await review.getByRole("checkbox", { name: "I verified the same offer and suite for " + address }).check();
    await review.getByLabel("Basis for these matches").fill("The revised survey identifies the same lease and suite.");
    await review.getByRole("button", { name: "Save reviewed options (1)" }).click();
    await expect(page).toHaveURL(url => url.pathname === "/properties/" + ids[0] && url.searchParams.get("section") === "history");
    await expect(review.getByText("Corrected terms", { exact: true })).toBeVisible();
    await expect(review.getByRole("link", { name: "Open original email" })).toHaveCount(2);
    const summaries = page.getByRole("region", { name: "Workspace summary publication" });
    await summaries.getByRole("button", { name: "Manage workspace summaries" }).click();
    const allowed = summaries.getByRole("combobox", { name: "Private source record" });
    await expect(allowed.getByRole("option")).toHaveCount(2);
    await allowed.selectOption(JSON.stringify(["gmail", keys[0]]));
    await summaries.getByRole("button", { name: "Withdraw summary" }).click();
    await summaries.getByRole("region", { name: "Review publication change" }).getByRole("button", { name: /withdraw/i }).click();
    await expect(summaries.getByText("Workspace summary withdrawn and verified.")).toBeVisible();
    await review.getByRole("button", { name: "Separate latest submission" }).click();
    await review.getByLabel("Reason for separating this offer").fill("Synthetic review determined these are independent offers.");
    await review.getByRole("button", { name: "Restore separate referral" }).click();
    await expect(review.getByText("Corrected terms · Link withdrawn", { exact: true })).toBeVisible();
  });
}
