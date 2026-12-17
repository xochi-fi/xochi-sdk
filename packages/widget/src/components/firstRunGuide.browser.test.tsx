/** Browser geometry and keyboard semantics for the body-portaled first-run guide. */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/@import\s+"([^"]+)";/g, (_, path: string) => stylesheet(resolve(dirname(file), path)))
    .replace(/url\("([^"]+\.woff2)(?:\?[^"]*)?"\)/g, (_, path: string) => {
      const font = readFileSync(resolve(dirname(file), path)).toString("base64");
      return `url("data:font/woff2;base64,${font}")`;
    });
}

const available = await chromium.launch().then(
  async (probe) => {
    await probe.close();
    return true;
  },
  () => false,
);
if (!available && process.env.CI) {
  throw new Error("Playwright's Chromium is missing; CI must run the first-run guide suite");
}

describe.skipIf(!available)("first-run guide portal", () => {
  let browser: Browser;
  let bundle = "";
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
    const built = await build({
      entryPoints: [resolve(SRC, "test/firstRunGuideHarness.tsx")],
      bundle: true,
      write: false,
      format: "iife",
      platform: "browser",
      target: "chrome120",
      jsx: "automatic",
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    const [file] = built.outputFiles;
    if (file === undefined) throw new Error("no first-run guide bundle");
    bundle = file.text;
  }, 120_000);

  afterAll(async () => browser?.close());

  it.each([288, 390, 1440])(
    "stays outside the card without frame growth and returns focus on Escape (%i px)",
    async (width) => {
      const page = await browser.newPage({ viewport: { width, height: 760 } });
      await page.setContent(
        `<!doctype html><html data-look="candidate-d" data-theme="dark"><head><style>${css}</style></head>` +
          '<body style="margin:0"><div id="root"></div></body></html>',
      );
      await page.addScriptTag({ content: bundle });
      const trigger = page.getByRole("button", {
        name: "First swap guide, 1 of 4 complete",
      });
      await trigger.waitFor();
      expect(await trigger.textContent()).toBe("");
      expect(await trigger.locator(".first-run-guide__icon").count()).toBe(1);
      const tap = await trigger.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        return [-21, -10, 0, 10, 21].every((offset) => {
          const vertical = document.elementFromPoint(cx, cy + offset);
          const horizontal = document.elementFromPoint(cx + offset, cy);
          return vertical === element && horizontal === element;
        });
      });
      expect(tap).toBe(true);
      const before = await page.locator(".trade-card").evaluate((card) => ({
        height: card.getBoundingClientRect().height,
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight,
      }));
      await trigger.focus();
      await page.keyboard.press("Enter");
      const note = page.getByRole("dialog", { name: "First swap" });
      await note.waitFor();
      expect(await note.getByText("1 of 4 complete").isVisible()).toBe(true);
      const after = await page.locator(".trade-card").evaluate((card) => ({
        height: card.getBoundingClientRect().height,
        scrollHeight: card.scrollHeight,
        clientHeight: card.clientHeight,
      }));
      expect(after).toEqual(before);
      const geometry = await note.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return {
          parent: element.parentElement?.tagName,
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          width: window.innerWidth,
          height: window.innerHeight,
          controls: Array.from(
            element.querySelectorAll<HTMLElement>("button"),
            (button) => button.getBoundingClientRect().height,
          ),
        };
      });
      expect(geometry.parent).toBe("BODY");
      expect(geometry.left).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.width);
      expect(geometry.top).toBeGreaterThanOrEqual(0);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.height);
      expect(geometry.controls.every((height) => height >= 44)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(note.isVisible()).resolves.toBe(false);
      await expect(trigger.evaluate((element) => element === document.activeElement)).resolves.toBe(
        true,
      );
      await page.close();
    },
  );
});
