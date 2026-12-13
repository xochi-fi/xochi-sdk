/**
 * The route liquidity decline (axol-io/Riddler#1601) in Playwright Chromium
 * with the shipped stylesheet, at a phone (390x844) and a desktop (1366x768)
 * viewport: "Up to ~$X on this route." with its "Use $X" button, and the `0`
 * state "No liquidity on this route. Try later." with none. Each must fit the
 * trade card's column: no horizontal overflow, the line on one or two rows,
 * and the button whole, on one line, inside the notice.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI. Set LIQUIDITY_DECLINE_SHOTS to a directory to also save
 * a screenshot of each state.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ErrorDisplay } from "./ErrorDisplay.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the liquidity decline suite");
}

const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1366, height: 768 },
] as const;

const STATES = [
  { name: "ceiling", hint: 2_500, cta: "Use $2,500", title: "Up to ~$2,500 on this route." },
  { name: "top-rung", hint: 100_000, cta: "Use $100,000", title: "Up to ~$100,000 on this route." },
  { name: "none", hint: 0, cta: null, title: "No liquidity on this route. Try later." },
] as const;

const notice = (hint: number): string =>
  renderToStaticMarkup(
    <ErrorDisplay
      error="Not enough liquidity for this route."
      onRetry={() => {}}
      quoteFailure
      errorCategory="no_liquidity"
      liquidityHintUsd={hint}
      onUseLiquidityHint={() => {}}
    />,
  );

describe.skipIf(!available)("route liquidity decline in Chromium", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(VIEWPORTS.flatMap((viewport) => STATES.map((state) => ({ ...viewport, state }))))(
    "$state.name fits the card ($name)",
    async ({ name, width, height, state }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: "reduce",
      });
      const tab = await context.newPage();
      await tab.setContent(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
          `<body><main style="max-width:480px;margin:0 auto;padding:16px">` +
          `<div class="trade-card">${notice(state.hint)}</div></main></body></html>`,
      );

      const layout = await tab.evaluate(() => {
        const box = (el: Element | null) => el?.getBoundingClientRect() ?? null;
        const display = document.querySelector(".error-display");
        const title = document.querySelector(".error-title");
        const button = document.querySelector(".error-display button");
        const lineHeight = title ? parseFloat(getComputedStyle(title).lineHeight) || 20 : 20;
        return {
          docWidth: document.documentElement.scrollWidth,
          viewport: window.innerWidth,
          display: box(display),
          title: box(title),
          titleText: title?.textContent ?? "",
          titleLines: title ? Math.round(title.getBoundingClientRect().height / lineHeight) : 0,
          button: box(button),
          buttonText: button?.textContent ?? null,
          // Line boxes of the label text itself (padding is not a line).
          buttonLines: button
            ? (() => {
                const range = document.createRange();
                range.selectNodeContents(button);
                return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
              })()
            : 0,
          text: display?.textContent ?? "",
        };
      });

      const shots = process.env.LIQUIDITY_DECLINE_SHOTS;
      if (shots) {
        await tab.screenshot({ path: resolve(shots, `liquidity-${state.name}-${name}.png`) });
      }
      expect(layout.docWidth).toBeLessThanOrEqual(layout.viewport);
      expect(layout.titleText).toBe(state.title);
      expect(layout.titleLines).toBeLessThanOrEqual(2);
      expect(layout.text).not.toMatch(/public|stealth|private|shielded/i);
      const display = layout.display;
      expect(display).not.toBeNull();
      if (!display) return;
      expect(display.right).toBeLessThanOrEqual(width);
      if (state.cta === null) {
        expect(layout.button).toBeNull();
      } else {
        expect(layout.buttonText).toBe(state.cta);
        const button = layout.button;
        expect(button).not.toBeNull();
        if (!button) return;
        expect(button.left).toBeGreaterThanOrEqual(display.left);
        expect(button.right).toBeLessThanOrEqual(display.right);
        expect(button.bottom).toBeLessThanOrEqual(display.bottom);
        expect(layout.buttonLines).toBeLessThanOrEqual(1);
      }

      await context.close();
    },
  );
});
