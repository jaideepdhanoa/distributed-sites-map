import type { Page } from "@playwright/test";

/** Supply the action tests with an offline base style while retaining the browser HTTP cache. */
export async function useLocalActionMap(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString(), location.href);
      if (url.origin === "https://tiles.openfreemap.org" && url.pathname === "/styles/positron") {
        return Promise.resolve(Response.json({
          version: 8,
          sources: {},
          layers: [{ id: "background", type: "background", paint: { "background-color": "#eae8df" } }],
        }));
      }
      return original(input, init);
    };
  });
}
