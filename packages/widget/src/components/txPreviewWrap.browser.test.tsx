/**
 * The confirm sheet's transfer rows in Playwright Chromium with the shipped
 * stylesheet, at phone widths: the detail beside an amount wraps between
 * words, never inside one ("Ethereu" / "m" at 375 px before item 527).
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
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
  throw new Error("Playwright's Chromium is missing; CI must run the transfer row suite");
}

const row = (amount: string, detail: string) => `
  <div class="tx-preview-row tx-preview-row--in">
    <div class="tx-preview-icon"><svg width="14" height="14"></svg></div>
    <div class="tx-preview-content">
      <span class="tx-preview-amount"><span class="tx-preview-amount-num">${amount}</span></span>
      <span class="tx-preview-detail">${detail}</span>
      <span class="tx-preview-usd">$49,999.88</span>
    </div>
  </div>`;

describe.skipIf(!available)("confirm sheet transfer rows", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each([
    { look: "candidate-d", width: 295 },
    { look: "candidate-d", width: 250 },
    { look: null, width: 295 },
  ])("break only between words ($look, $width px)", async ({ look, width }) => {
    const tab = await browser.newPage({ viewport: { width: 375, height: 667 } });
    await tab.setContent(
      `<!doctype html><html${look ? ` data-look="${look}"` : ""}><head><style>${css}</style></head>` +
        `<body style="margin:0"><div class="tx-preview-body" style="width:${width}px">` +
        `<div class="tx-preview-transfer">` +
        row("49,999.89 USDC", "arrives in Public on Ethereum") +
        row("1,234,567.123456 USDC", "Ethereum") +
        `</div></div></body></html>`,
    );
    const split = await tab.evaluate(() =>
      [...document.querySelectorAll(".tx-preview-detail")].flatMap((detail) => {
        const text = detail.firstChild!;
        const words = [...(text.textContent ?? "").matchAll(/\S+/g)];
        return words
          .filter((word) => {
            const range = document.createRange();
            range.setStart(text, word.index);
            range.setEnd(text, word.index + word[0].length);
            const lines = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
            return lines.size > 1;
          })
          .map((word) => word[0]);
      }),
    );
    await tab.close();
    expect(split).toEqual([]);
  });
});
