/**
 * Candidate D's Activity route in Playwright Chromium, with the shipped
 * stylesheet and the real `ChainRoute` and `ActivityTips` (bundled with
 * esbuild from `src/test/chainRouteHarness.tsx`), in the dim, light and dark
 * (high contrast) themes:
 *   - the row's accessible name carries "Base to Arbitrum";
 *   - the full names show ("Base → Arbitrum") on a mouse hover of the route,
 *     when the row takes keyboard focus, and on a touch tap of the route,
 *     which does not open the row;
 *   - a tap anywhere outside the feed hides a tapped tip, even when the tap
 *     moves no focus (iOS Safari does not focus a tapped button).
 * The sweep (candidateDSweep.browser.test.tsx) holds the route's 44 px tap
 * area and the logos' 3:1 edge on the real feed.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
}

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the Activity route suite");
}

/** `?no-inline` asset imports (Vite) as data URLs. */
const assets: Plugin = {
  name: "harness-assets",
  setup(builder) {
    builder.onResolve({ filter: /\?no-inline$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path.replace(/\?no-inline$/, "")),
      namespace: "file",
    }));
  },
};

async function bundle(): Promise<string> {
  const result = await build({
    entryPoints: [resolve(SRC, "test/chainRouteHarness.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    jsx: "automatic",
    loader: { ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl", ".json": "json" },
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [assets],
    logLevel: "silent",
  });
  const [file] = result.outputFiles;
  if (file === undefined) throw new Error("no bundle");
  // Inlined in a <script>: a literal "</script" would end it early.
  return file.text.replace(/<\/script/gi, "<\\/script");
}

const THEMES = ["dim", "light", "dark"] as const;

describe.skipIf(!available)("Candidate D Activity route", () => {
  let browser: Browser;
  let script = "";
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    script = await bundle();
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(theme: (typeof THEMES)[number], touch = false): Promise<Page> {
    const context = await browser.newContext({
      viewport: { width: 440, height: 600 },
      hasTouch: touch,
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await page.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full"><div id="root"></div></main>` +
        `<script type="module">${script}</script></body></html>`,
    );
    await page.locator(".activity-chain-route--marks").waitFor({ timeout: 10_000 });
    expect(errors).toEqual([]);
    return page;
  }

  const tip = (page: Page) => page.getByRole("tooltip");

  it.each(THEMES)("names the route to a screen reader (%s)", async (theme) => {
    const page = await open(theme);
    await expect.poll(() => page.getByRole("button", { name: /Base to Arbitrum/ }).count()).toBe(1);
    await page.context().close();
  });

  it.each(THEMES)("shows the full names on hover (%s)", async (theme) => {
    const page = await open(theme);
    const box = await page.locator(".activity-chain-route--marks").boundingBox();
    if (box === null) throw new Error("no route box");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await tip(page).waitFor({ timeout: 3_000 });
    expect(await tip(page).textContent()).toBe("Base → Arbitrum");
    await page.context().close();
  });

  it.each(THEMES)("shows the full names when the row takes keyboard focus (%s)", async (theme) => {
    const page = await open(theme);
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.className)).toBe("activity-row");
    await tip(page).waitFor({ timeout: 3_000 });
    expect(await tip(page).textContent()).toBe("Base → Arbitrum");
    await page.keyboard.press("Escape");
    await expect.poll(() => tip(page).count()).toBe(0);
    await page.context().close();
  });

  it.each(THEMES)("shows the full names on a tap, without opening the row (%s)", async (theme) => {
    const page = await open(theme, true);
    const box = await page.locator(".activity-chain-route--marks").boundingBox();
    if (box === null) throw new Error("no route box");
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tip(page).waitFor({ timeout: 3_000 });
    expect(await tip(page).textContent()).toBe("Base → Arbitrum");
    expect(await page.evaluate(() => window.toggles)).toBe(0);
    // A tap elsewhere on the row still opens it.
    const row = await page.locator(".activity-tokens").boundingBox();
    if (row === null) throw new Error("no row box");
    await page.touchscreen.tap(row.x + 4, row.y + row.height / 2);
    expect(await page.evaluate(() => window.toggles)).toBe(1);
    await page.context().close();
  });

  it.each(THEMES)("hides a tapped tip on a tap outside the feed (%s)", async (theme) => {
    const page = await open(theme, true);
    // A tap that moves no focus, as on iOS Safari, so focusout never fires;
    // and a spot on the page outside the feed to tap.
    await page.evaluate(() => {
      document.addEventListener("mousedown", (event) => event.preventDefault(), true);
      const spot = document.createElement("div");
      spot.id = "elsewhere";
      spot.style.cssText = "position:fixed;left:0;right:0;bottom:0;height:60px";
      document.body.append(spot);
    });
    const box = await page.locator(".activity-chain-route--marks").boundingBox();
    if (box === null) throw new Error("no route box");
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await tip(page).waitFor({ timeout: 3_000 });
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await page.touchscreen.tap(220, 570);
    await expect.poll(() => tip(page).count()).toBe(0);
    await page.context().close();
  });
});
