/** The names To takes open over Send's switches: a finger on them reaches no button below. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const stylesheet = (file: string): string =>
  readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_, path: string) =>
    stylesheet(resolve(dirname(file), path)),
  );
const { transfer } = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-sweep-dom.json"), "utf8"),
) as { transfer: string };
const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) throw new Error("Playwright's Chromium is missing");

describe.skipIf(!available)("the names under a finger", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(() => browser.close());

  it.each([
    ["classic", 344],
    ["classic", 1280],
    ["candidate-d", 344],
    ["candidate-d", 1280],
  ])("press nothing below in %s at %i", async (look, width) => {
    const page = await browser.newPage({ viewport: { width, height: 629 }, hasTouch: true });
    const attr = look === "classic" ? "" : ` data-look="${look}"`;
    await page.setContent(
      `<!doctype html><html${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0">${transfer}</body></html>`,
    );
    await page.evaluate(() =>
      document.addEventListener("click", ({ target }) => {
        document.title += (target as Element).closest("button")?.textContent ?? "";
      }),
    );
    const note = page.locator(".send-names__note");
    const names = note.locator(":scope > span");
    expect(await names.count()).toBe(5);
    for (const name of await names.all()) {
      await page.locator(".send-to > input").focus();
      await expect.poll(() => note.isVisible()).toBe(true);
      const { x, y, width, height } = (await name.boundingBox())!;
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await expect.poll(() => note.isVisible()).toBe(false);
      expect(await page.title()).toBe("");
    }
    const receive = (await page.getByRole("button", { name: "Receive" }).boundingBox())!;
    await page.touchscreen.tap(receive.x + receive.width / 2, receive.y + receive.height / 2);
    await expect.poll(() => page.title()).toBe("Receive");
    // A mouse on a mark still opens them.
    await page.locator(".send-names > .send-name").first().hover();
    expect(await note.isVisible()).toBe(true);
    await page.close();
  });
});
