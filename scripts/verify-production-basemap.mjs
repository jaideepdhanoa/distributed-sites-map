import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium, request } from "@playwright/test";
import sharp from "sharp";

const SITE = "https://distributedsites.com";
const TILES = "https://tiles.openfreemap.org";
const PUBLIC = new Set([TILES, "https://demotiles.maplibre.org"]);
const MAP = SITE + "/?city=PHX&funnel=pipeline&pstage=all&view=map&pins=0&deals=0&areas=0&depots=0";
const SIDE = 40;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function isStreetTile(url) {
  return url.origin === TILES && /\/\d+\/\d+\/\d+(?:\.(?:mvt|pbf))?$/.test(url.pathname);
}

// Match only geography: the cream background is excluded. RGB values match
// the production street/land/water paints in lib/mutedStyle.ts.
const GEOGRAPHY = [
  [228, 238, 230], [223, 230, 228], [239, 234, 224], [247, 243, 236],
  [190, 175, 145], [232, 215, 185], [251, 249, 244], [233, 227, 214],
];

export function comparePaint(live, blank) {
  let visible = 0, changed = 0;
  const regions = new Set();
  if (live && blank && live.length === blank.length) {
    for (let k = 0; k < live.length; k++) {
      const a = live[k], b = blank[k];
      if (!a || !b) continue;
      visible++;
      const isGeography = GEOGRAPHY.some(color => color.every((v, i) => Math.abs(v - a[i]) <= 2));
      if (!isGeography || Math.max(...a.map((v, i) => Math.abs(v - b[i]))) < 5) continue;
      changed++;
      const row = Math.floor(k / SIDE), col = k % SIDE;
      regions.add(Math.floor(row / 10) * 4 + Math.floor(col / 10));
    }
  }
  return { visible, changed, regions: regions.size, painted: visible >= 200 && changed >= Math.max(20, visible * 0.025) && regions.size >= 4 };
}

async function sample(page, canvas) {
  // Read the compositor so the renderer uses its normal WebGL buffer settings.
  // The point mask rejects DOM markers, controls and clipped areas on the phone.
  const geometry = await canvas.evaluate((node, side) => {
    const r = node.getBoundingClientRect();
    const mask = [];
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const px = r.x + (x + 0.5) * r.width / side;
        const py = r.y + (y + 0.5) * r.height / side;
        mask.push(document.elementFromPoint(px, py) === node);
      }
    }
    return { x: r.x, y: r.y, width: r.width, height: r.height, mask };
  }, SIDE);
  const pixels = await sharp(await page.screenshot({ scale: "css", timeout: 6000 }))
    .removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  return geometry.mask.map((visible, k) => {
    if (!visible) return null;
    const x = Math.floor(geometry.x + ((k % SIDE) + 0.5) * geometry.width / SIDE);
    const y = Math.floor(geometry.y + (Math.floor(k / SIDE) + 0.5) * geometry.height / SIDE);
    if (x < 0 || y < 0 || x >= pixels.info.width || y >= pixels.info.height) return null;
    const i = (y * pixels.info.width + x) * pixels.info.channels;
    return [pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]];
  });
}

export async function observe(browser, session, viewport, emptyTiles) {
  const context = await browser.newContext({ storageState: session, viewport, isMobile: viewport.width < 768, hasTouch: viewport.width < 768,
    deviceScaleFactor: 1, reducedMotion: "reduce", serviceWorkers: "block" });
  const values = { style: false, webgl: false, canvas: false, tiles: 0, tileFailures: 0, blocked: 0, fallback: false };
  const delivered = new Set();
  const tileHeader = { "access-control-allow-origin": "*", "content-type": "application/vnd.mapbox-vector-tile" };
  let lastTile = 0;
  let phase = "navigation";
  try {
    await context.routeWebSocket("**/*", socket => socket.close());
    await context.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (!["GET", "HEAD"].includes(req.method()) || (url.origin !== SITE && !PUBLIC.has(url.origin))) {
        values.blocked++;
        await route.abort().catch(() => undefined);
        return;
      }
      try {
        if (emptyTiles && isStreetTile(url)) {
          // A zero-length protobuf is an empty vector tile. Keep style, camera,
          // renderer, app payloads, markers, fonts and sprites identical.
          await route.fulfill({ status: 200, headers: tileHeader, body: Buffer.alloc(0) });
        } else if (url.origin === SITE) {
          await route.continue();
        } else {
          // Chromium makes the actual provider request, with its normal CORS,
          // TLS and decoding behavior. No site credentials or referrer travel.
          const headers = { ...req.headers() };
          for (const key of ["authorization", "cookie", "proxy-authorization", "referer"]) delete headers[key];
          await route.continue({ headers: { ...headers, referer: "" } });
        }
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    page.on("requestfailed", req => { if (isStreetTile(new URL(req.url()))) values.tileFailures++; });
    page.on("requestfinished", async req => {
      const url = new URL(req.url());
      if (url.origin !== TILES) return;
      try {
        const response = await req.response();
        if (!response) return;
        if (url.pathname === "/styles/positron") values.style = response.ok();
        if (!isStreetTile(url)) return;
        if (!response.ok() || (!emptyTiles && (await response.body()).length === 0)) {
          values.tileFailures++;
          return;
        }
        delivered.add(url.href);
        values.tiles = delivered.size;
        lastTile = Date.now();
      } catch {
        if (isStreetTile(url)) values.tileFailures++;
      }
    });
    await page.goto(MAP, { waitUntil: "domcontentloaded", timeout: 30000 });
    phase = "graphics-check";
    values.webgl = await page.evaluate(() => {
      const gl = document.createElement("canvas").getContext("webgl2");
      if (!gl) return false;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return true;
    });
    if (new URL(page.url()).origin !== SITE || new URL(page.url()).pathname === "/login") return { values, failure: "sign-in" };
    phase = "canvas";
    const canvas = page.locator(".stage-map[data-basemap=positron] canvas.maplibregl-canvas").first();
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      values.fallback = await page.locator(".map-unavailable").isVisible() || await page.getByText("Map unavailable.", {exact:false}).first().isVisible();
      values.canvas = await canvas.isVisible();
      if (values.fallback) break;
      if (values.canvas && values.tiles > 0 && Date.now() - lastTile >= 1500) {
        phase = "paint-sampling";
        return { values, pixels: await sample(page, canvas) };
      }
      await sleep(350);
    }
    return { values, failure: !values.webgl ? "webgl" : !values.style ? "provider-style" : !values.tiles ? "provider-tiles" : values.fallback ? "app-fallback" : "canvas" };
  } catch (error) {
    const network = /net::(ERR_[A-Z_]+)/.exec(String(error))?.[1];
    return { values, failure: network || phase };
  } finally {
    await context.close();
  }
}

function report(line) {
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + "\n\n");
}

async function main() {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_REF !== "refs/heads/main" ||
      process.env.GITHUB_EVENT_NAME !== "workflow_dispatch") throw new Error();
  const auth = await request.newContext();
  let browser;
  try {
    if (!process.env.E2E_USERNAME || !process.env.E2E_PASSWORD) throw new Error();
    const login = await auth.post(SITE + "/api/login", { maxRedirects: 0, data: { username: process.env.E2E_USERNAME, password: process.env.E2E_PASSWORD } });
    if (!login.ok()) { report("Authentication failed."); process.exitCode = 1; return; }
    const { cookies } = await auth.storageState();
    const siteCookie = cookies.find(cookie => cookie.name === "sites_session" && cookie.domain === new URL(SITE).hostname && cookie.secure);
    if (!siteCookie) { report("Session unavailable."); process.exitCode = 1; return; }
    const session = { cookies: [siteCookie], origins: [] };
    const app = await auth.head(MAP, { maxRedirects: 0, timeout: 20000 });
    if (app.status() !== 200 || app.headers()["referrer-policy"] !== "no-referrer") {
      report("Authenticated map or its no-referrer policy is unavailable.");
      process.exitCode = 1;
      return;
    }
    const env = { ...process.env };
    delete env.E2E_USERNAME;
    delete env.E2E_PASSWORD;
    browser = await chromium.launch({ env, args: [
      "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
      "--disable-background-networking", "--no-proxy-server", "--no-referrers",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE distributedsites.com, EXCLUDE tiles.openfreemap.org, EXCLUDE demotiles.maplibre.org",
    ] });
    for (const [name, viewport] of [["desktop", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
      const live = await observe(browser, session, viewport, false);
      const blank = live.pixels ? await observe(browser, session, viewport, true) : null;
      const diff = comparePaint(live.pixels, blank?.pixels);
      const failure = live.failure || (blank?.failure ? "control-" + blank.failure : !diff.painted ? "paint-unconfirmed" : "none");
      report(`${name} ${JSON.stringify({ ...live.values, blankTiles: blank?.values.tiles ?? 0, ...diff, failure })}`);
      if (failure !== "none") process.exitCode = 1;
    }
  } finally {
    await auth.dispose();
    await browser?.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { report("Basemap verification could not start or finish."); process.exitCode = 1; });
}
