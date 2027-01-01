import { expect, test } from "@playwright/test";

import { sampleTerms } from "../tests/fixtures/sample-terms.mjs";

const panels = [
  { id: "PIPE-TEST-9401", stage: "desk", market: "PHX", name: "Example Workshop", price: 1_234_567 },
  { id: "PIPE-TEST-9402", stage: "dropped", market: "MIA", name: "Example Parcel", price: 8_765_432 },
];
const format = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const deals = { type: "FeatureCollection", features: panels.map(panel => ({
  type: "Feature", geometry: null, properties: {
    ...sampleTerms(true), deal_id: panel.id, kind: "pipeline", city: panel.market, name: panel.name,
    stage: panel.stage === "desk" ? "1 Desk screen" : "Dropped", stage_group: panel.stage, listed: true,
    asking_price: panel.price, asking_price_display: format.format(panel.price), photos: [], firm: "", broker: "",
  },
})) };
const widths = [1024, 1440, 390];

for (const panel of panels) {
  for (const width of widths) {
    test(`key tiles fit ${panel.id} at ${width}px`, async ({ page }) => {
      await page.route("**/api/data/deals", route => route.fulfill({ json: deals }));
      await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
      const sheet = width < 500 ? "&sheet=full" : "";
      await page.goto(`/?city=${panel.market}&funnel=pipeline&pstage=${panel.stage}&site=${panel.id}${sheet}`);
      const overview = page.getByRole("region", { name: "Site at a glance" });
      await expect(overview).toContainText(format.format(panel.price));
      await page.getByRole("tab", { name: "Site fit" }).click();
      await page.waitForSelector("[data-testid=key-strip] strong");
      const strip = page.getByTestId("key-strip");
      await strip.getByText("Supporting market and financial figures", {exact:true}).click();
      await expect(strip.getByText(format.format(panel.price), {exact:true}).first()).toBeVisible();
      const offenders = await strip.locator("strong").evaluateAll((nodes) =>
        nodes.flatMap((node) => {
          const el = node as HTMLElement;
          const overflow = el.scrollWidth - el.clientWidth;
          return overflow > 1 ? [`${(el.textContent || "").trim()} overflows by ${overflow}`] : [];
        }),
      );
      expect(offenders).toEqual([]);
    });
  }
}
