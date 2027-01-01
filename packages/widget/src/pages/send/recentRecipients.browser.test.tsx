/** Fingers on the recents' arrows, on a laptop with a mouse too: the real component in Chromium. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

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
  throw new Error("Playwright's Chromium is missing; CI must run the recents' arrows suite");
}

describe.skipIf(!available)("recent recipients' arrows under a finger", () => {
  let browser: Browser;
  let script = "";
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
    const built = await build({
      entryPoints: [resolve(SRC, "test/recentRecipientsHarness.tsx")],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "chrome120",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    script = built.outputFiles[0]?.text ?? "";
  }, 120_000);
  afterAll(async () => browser?.close());

  it.each([40, 400])("picks no chip with taps %i ms apart past the row's end", async (gap) => {
    // No `hasTouch`: the main pointer stays a mouse, so the arrows show.
    const context = await browser.newContext({ viewport: { width: 460, height: 300 } });
    const page = await context.newPage();
    // An origin of its own, for its storage; nothing reaches the network.
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: "text/html",
            body:
              `<!doctype html><html data-look="candidate-d"><head><style>${css}</style></head>` +
              '<body style="margin:0"><div id="root"></div></body></html>',
          })
        : route.abort(),
    );
    await page.goto("http://widget.test/");
    await page.evaluate(() =>
      localStorage.setItem(
        "xochi.swap.recentRecipients",
        JSON.stringify(["studio", "payroll", "team", "plain", "beta"].map((n) => `${n}-pay.eth`)),
      ),
    );
    await page.addScriptTag({ content: script });
    const arrow = page.locator(".recent-recipients__more--end");
    await arrow.waitFor();
    expect(await page.evaluate(() => matchMedia("(pointer: fine)").matches)).toBe(true);
    const box = (await arrow.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = await context.newCDPSession(page);
    const tap = async () => {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    };
    for (let taps = 0; taps < 8; taps++) {
      await tap();
      await page.waitForTimeout(gap);
    }
    const atEnd = await page
      .locator(".recent-recipients__row")
      .evaluate((row) => row.scrollWidth - row.clientWidth - row.scrollLeft);
    expect(atEnd).toBeLessThanOrEqual(1);
    expect(await page.title()).toBe("");
    // Half a second later the chip under it is free again.
    await arrow.waitFor({ state: "hidden" });
    await tap();
    await expect.poll(() => page.title()).toBe("beta-pay.eth");
    await context.close();
  });
});
