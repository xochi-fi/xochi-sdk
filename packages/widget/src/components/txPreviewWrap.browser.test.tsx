/**
 * The confirm sheet's transfer rows in Playwright Chromium with the shipped
 * stylesheet. At phone widths the detail wraps between words, never inside
 * one ("Ethereu" / "m" at 375 px before item 527). At every width both rows
 * lay out the same way: the amount on its own line, then the network detail
 * with the USD value at the right edge (at 1280 x 800 "You get" had
 * wrapped to three lines while "You pay" kept its USD value on the right).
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

const row = (amount: string, detail: string, usd = "$49,999.88") => `
  <div class="tx-preview-row tx-preview-row--in">
    <div class="tx-preview-icon"><svg width="14" height="14"></svg></div>
    <div class="tx-preview-content">
      <span class="tx-preview-amount"><span class="inline-token-icon inline-token-icon--lg" style="display:inline-block;width:20px;height:20px"></span><span class="tx-preview-amount-num">${amount.replace(/^(.*?)(\S+ \S+)$/, '$1<span class="tx-preview-amount-value">$2</span>')}</span></span>
      <span class="tx-preview-detail">${detail}</span>
      <span class="tx-preview-usd">${usd}</span>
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
        row("You get 49,999.89 USDC", "Ethereum · Public") +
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

  // The swap flow sheet's body at 1280 x 800 is about 380 px (440 px sheet).
  it.each([
    { look: "candidate-d", width: 380 },
    { look: null, width: 380 },
    { look: "candidate-d", width: 330 },
  ])("lay out You pay and You get the same way ($look, $width px)", async ({ look, width }) => {
    const tab = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await tab.setContent(
      `<!doctype html><html${look ? ` data-look="${look}"` : ""}><head><style>${css}</style></head>` +
        `<body style="margin:0"><div class="tx-preview-body" style="width:${width}px">` +
        `<div class="tx-preview-transfer">` +
        row("You pay 50 USDC", "Base", "$49.99") +
        row("You get 49.89 USDC", "Ethereum · Public", "$49.88") +
        row("You get at least 49.89 USDC", "Ethereum · Stealth", "$49.88") +
        `</div></div></body></html>`,
    );
    const rows = await tab.evaluate(
      (desktop) =>
        [...document.querySelectorAll(".tx-preview-content")].map((content, index) => {
          const box = (selector: string) =>
            content.querySelector(selector)!.getBoundingClientRect();
          const amount = box(".tx-preview-amount-num");
          const usd = box(".tx-preview-usd");
          const detail = box(".tx-preview-detail");
          const em = parseFloat(
            getComputedStyle(content.querySelector(".tx-preview-detail")!).fontSize,
          );
          const right = content.getBoundingClientRect().right;
          return {
            // On the desktop sheet an exact amount stays on one line; "You get
            // at least" may wrap between words, never inside the value.
            amountFits:
              amount.right <= right + 0.5 && (!desktop || index === 2 || amount.height < 30),
            detailBelow: detail.top >= amount.bottom - 1,
            detailOneLine: detail.height < em * 1.8,
            usdBesideDetail: Math.abs(usd.top - detail.top) < 2,
            usdAtRight: Math.round(right - usd.right) === 0,
          };
        }),
      width >= 380,
    );
    await tab.close();
    for (const layout of rows) {
      expect(layout).toEqual({
        amountFits: true,
        detailBelow: true,
        detailOneLine: true,
        usdBesideDetail: true,
        usdAtRight: true,
      });
    }
  });
});
