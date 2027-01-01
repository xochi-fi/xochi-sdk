import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { quoteWire } from "../../test/intentHarness.js";

const browser = await chromium.launch().catch((error) => {
  if (process.env.CI) throw error;
  return undefined;
});

describe.skipIf(!browser)("Trade recipient layout", () => {
  let script: string;
  let css: string;
  beforeAll(async () => {
    const { outputFiles } = await build({
      entryPoints: ["src/test/tradeRecipientPage.tsx"],
      logOverride: { "empty-glob": "silent" },
      bundle: true,
      write: false,
      outfile: "trade.js",
      jsx: "automatic",
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl" },
      // Country flags are not used in Trade. The harness's Vitest teardown
      // is unnecessary here because each case closes its entire page.
      define: { "import.meta.glob": "emptyGlob", "import.meta.env": "{}", "process.env": "{}" },
      banner: { js: "const emptyGlob = () => ({});" },
      plugins: [
        {
          name: "browser-harness",
          setup(builder) {
            builder.onResolve({ filter: /^vitest$/ }, () => ({
              path: "vitest",
              namespace: "test",
            }));
            builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
              contents: "export const afterAll=()=>{}, vi={}",
            }));
          },
        },
      ],
    });
    script = outputFiles.find((f) => f.path.endsWith(".js"))!.text;
    css = outputFiles.find((f) => f.path.endsWith(".css"))!.text;
  }, 60000);
  afterAll(async () => browser?.close());

  async function mount(browser: Browser, look: string, fallback = false) {
    const page = await browser.newPage({
      viewport: { width: 344, height: 542 },
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(7000);

    await page.route("**/*", (route) => route.abort());
    await page.route("http://127.0.0.1/trade.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: script }),
    );
    await page.route("http://127.0.0.1/trade?*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><html data-embedded=""><body><script src="/trade.js"></script></body></html>',
      }),
    );
    await page.goto("http://127.0.0.1/trade?toChain=42161&" + look);
    await page.addStyleTag({
      content: fallback ? css.replace(/@font-face\s*\{[^}]*\}/g, "") : css,
    });
    await page.waitForSelector("body[data-ready]", { state: "attached" });
    await page.evaluate(() => document.fonts.ready);
    expect(
      await page.evaluate(() => [...document.fonts].some((font) => font.status === "loaded")),
    ).toBe(!fallback);
    return page;
  }

  async function fits(page: Page, selector: string) {
    const metrics = await page.locator(selector).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = el.getBoundingClientRect();
      return {
        inside:
          box.left >= 0 &&
          box.right <= innerWidth &&
          [...range.getClientRects()].every(
            (r) =>
              r.left >= box.left - 1 &&
              r.right <= box.right + 1 &&
              r.top >= box.top - 1 &&
              r.bottom <= box.bottom + 1,
          ),
        height: box.height,
        overflow: Math.max(
          el.scrollWidth - el.clientWidth,
          el.scrollHeight - el.clientHeight,
          document.documentElement.scrollWidth - innerWidth,
        ),
      };
    });
    expect(metrics.inside, selector).toBe(true);
    expect(metrics.overflow, selector).toBeLessThanOrEqual(1);
    return metrics.height;
  }

  const longTag = "k".repeat(63);
  const lookups = [
    ["memory-rocky", false, false],
    [longTag, false, false],
    [longTag, true, false],
    [longTag, false, true],
    [longTag, true, true],
  ] as const;
  it.each(lookups)("Retry lookup for @%s, host %s, fallback %s", async (tag, host, fallback) => {
    const page = await mount(browser!, host ? "classic&host" : "classic", fallback);
    try {
      const requests: string[] = [];
      let release: () => void;
      await page.route("**/api/intent/quote*", async (route) => {
        const body = route.request().postDataJSON();
        requests.push(body.recipient_tag);
        if (requests.length > 1)
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        await route.fulfill({
          status: 503,
          json: quoteWire({
            success: false,
            can_solve: false,
            error: "Can't look up @" + tag + ". Try again.",
            error_category: "tag_resolution_unavailable",
            settlement_options: [],
          }),
        });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".type-btn--privacy").filter({ hasText: "Shielded" }).click();
      await page.locator("#swap-pay-amount").fill("20");
      const field = page.getByLabel("zk.money @tag or link");
      await field.fill("@" + tag);
      const retry = page.getByRole("button", { name: "Retry lookup", exact: true });
      await retry.waitFor();
      expect(requests).toEqual([tag]);
      const title = page.locator(".error-display .error-title");
      expect(await title.innerText()).toBe("Can't look up @" + tag + ". Try again.");
      async function tabToRetry() {
        await field.focus();
        for (
          let step = 0;
          step < 8 && !(await retry.evaluate((el) => el === document.activeElement));
          step++
        )
          await page.keyboard.press("Tab");
        expect(await retry.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(
          await retry.evaluate((el) => {
            const style = getComputedStyle(el);
            return [style.outlineWidth, style.outlineOffset];
          }),
        ).toEqual(["2px", "2px"]);
      }
      // Measure from the top before Tab or a click scrolls Retry into view.
      const ring = 4;
      for (const [width, height] of [
        [390, 844],
        [460, 760],
        [344, 542],
        [288, 542],
      ]) {
        await page.setViewportSize({ width, height });
        await fits(page, ".error-title");
        await fits(page, ".error-retry-btn");
        const message = await title.boundingBox();
        const button = await retry.boundingBox();
        if (width === 390 || width === 460) {
          const tabs = page.locator(".launch-screen > .widget-bar .widget-tabs__tab");
          expect(await tabs.allInnerTexts()).toEqual(["Trade", "Transfer", "Activity", "Claims"]);
          const chip = page.locator(".launch-screen > .widget-bar .account-chip");
          expect(await chip.count()).toBe(host ? 0 : 1);
          if (!host) {
            const row = (await tabs.first().boundingBox())!;
            const account = (await chip.boundingBox())!;
            if (width === 390) expect(account.y).toBeGreaterThanOrEqual(row.y + row.height);
            else {
              expect(account.y).toBeGreaterThanOrEqual(row.y);
              expect(account.y + account.height).toBeLessThanOrEqual(row.y + row.height);
            }
          }
          expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
          expect(button!.x).toBeGreaterThanOrEqual(ring);
          expect(button!.x + button!.width + ring).toBeLessThanOrEqual(width);
          expect(button!.y).toBeGreaterThanOrEqual(ring);
          expect.soft(button!.y + button!.height + ring, `${width} px`).toBeLessThanOrEqual(height);
          await tabToRetry();
          expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
          await field.focus();
        }
        if (tag.length === 63)
          expect(button!.y).toBeGreaterThanOrEqual(message!.y + message!.height + ring);
        else if (width >= 344) expect(button!.x).toBeGreaterThan(message!.x + message!.width);
      }
      await tabToRetry();
      const report = page.locator(".report__link");
      for (const [index, method] of ["held", "keyboard", "pointer"].entries()) {
        if (method === "held") await page.keyboard.down("Enter");
        else if (method === "keyboard") await retry.press("Enter");
        else await retry.click();
        await expect.poll(() => requests.length).toBe(index + 2);
        const pending = page.locator(".error-retry-btn");
        expect(await pending.isDisabled()).toBe(true);
        expect(await pending.innerText()).toBe("...");
        await fits(page, ".error-retry-btn");
        // Repeat the same physical press both while disabled and after the 503.
        if (method === "held") await page.keyboard.down("Enter");
        if (method === "keyboard") await report.focus();
        expect(await page.evaluate(() => scrollX)).toBe(0);
        release!();
        await retry.waitFor();
        if (method === "held") {
          await page.keyboard.down("Enter");
          await page.keyboard.up("Enter");
          expect(await pending.isEnabled()).toBe(true);
        }
        if (method === "keyboard")
          expect(await report.evaluate((el) => el === document.activeElement)).toBe(true);
        expect(await page.evaluate(() => scrollX)).toBe(0);
        expect(await field.inputValue()).toBe("@" + tag);
        expect(requests).toHaveLength(index + 2);
      }
      expect(requests).toEqual([tag, tag, tag, tag]);
    } finally {
      await page.close();
    }
  });
});
