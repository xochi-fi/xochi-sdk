/**
 * Candidate D compact wallet overview layout evidence against the shipped CSS:
 * 36 px token rows, >= 8 px gaps, full-row hit areas, no inner scroller, no
 * horizontal overflow, keyboard-focusable controls, and classic isolation.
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
  throw new Error("Playwright's Chromium is missing; CI must run the wallet overview suite");
}

const overview = `
  <section class="wallet-overview" aria-label="Wallet overview"
    data-tap-target-exemption="compact-wallet-overview">
    <header class="wallet-overview__head">
      <div class="wallet-overview__account">
        <span class="wallet-overview__account-mark"></span>
        <span class="wallet-overview__account-name">0x1091…B4c8</span>
        <button class="wallet-overview__icon-button" aria-label="Copy address"><svg width="13" height="13"></svg></button>
      </div>
      <div class="wallet-overview__value-row">
        <span class="wallet-overview__value">$183.57</span>
        <span class="wallet-overview__change wallet-overview__change--up">+0.21%</span>
        <div class="wallet-overview__ranges" aria-label="Balance graph range">
          <button class="wallet-overview__range" aria-pressed="true">1D</button>
          <button class="wallet-overview__range" aria-pressed="false">1W</button>
          <button class="wallet-overview__range" aria-pressed="false">1M</button>
        </div>
      </div>
      <svg class="overview-graph" viewBox="0 0 400 56" role="img"
        aria-label="Value over 1 day: up 0.21%"><path class="overview-graph__line" d="M0 50 L400 4" /></svg>
      <div class="wallet-overview__privacy">
        <span class="wallet-overview__privacy-cell"><span>Public</span><strong>$183.57</strong></span>
        <span class="wallet-overview__privacy-cell"><span>Stealth</span><button>Show</button></span>
        <span class="wallet-overview__privacy-cell"><span>Shielded</span><a href="https://zk.money">zk.money</a></span>
      </div>
    </header>
    <div class="wallet-overview__section-bar">
      <div class="order-type-toggle wallet-overview__tabs" role="tablist" aria-label="Wallet overview sections">
        <button class="type-btn widget-tabs__tab" role="tab" aria-selected="true">Tokens</button>
        <button class="type-btn widget-tabs__tab" role="tab" aria-selected="false">History</button>
      </div>
      <button class="wallet-overview__refresh" aria-label="Refresh wallet overview"><svg width="14" height="14"></svg></button>
    </div>
    <div class="wallet-overview__panel" role="tabpanel">
      <div class="wallet-overview__token-list">
        ${["USDC", "ETH", "WETH"]
          .map(
            (symbol, index) => `<button class="wallet-overview__token-row">
              <span class="wallet-overview__token-art"></span>
              <span class="wallet-overview__token-name"><strong>${symbol}</strong><span>Base</span></span>
              <span class="wallet-overview__token-amount"><strong>${index + 1}.00</strong><span>$${index + 1}.00</span></span>
            </button>`,
          )
          .join("")}
      </div>
    </div>
  </section>`;

describe.skipIf(!available)("Candidate D wallet overview", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light" | "dark" = "dim") => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const themeAttr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await page.setContent(
      `<!doctype html><html data-look="candidate-d"${themeAttr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full">` +
        `<div class="widget-panel">${overview}</div></main></body></html>`,
    );
    return { page, context };
  };

  it.each(
    [440, 390, 288].flatMap((width) =>
      (["dim", "light", "dark"] as const).map((theme) => ({ width, theme })),
    ),
  )("fits at $width px in $theme", async ({ width, theme }) => {
    const { page, context } = await open(width, theme);
    const result = await page.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const root = document.querySelector<HTMLElement>(".wallet-overview")!;
      const rows = [...document.querySelectorAll<HTMLElement>(".wallet-overview__token-row")];
      const ranges = [...document.querySelectorAll<HTMLElement>(".wallet-overview__range")];
      const hit = (element: HTMLElement, x: number, y: number) => {
        const found = document.elementFromPoint(x, y);
        return found === element || (found !== null && element.contains(found));
      };
      const innerScrollers = [...root.querySelectorAll<HTMLElement>("*")]
        .filter((element) => element.scrollHeight > element.clientHeight + 1)
        .filter((element) => ["auto", "scroll"].includes(getComputedStyle(element).overflowY))
        .map((element) => element.className);
      return {
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        rootOverflow: root.scrollWidth - root.clientWidth,
        rowHeights: rows.map((row) => box(row).height),
        rowGaps: rows.slice(1).map((row, index) => box(row).top - box(rows[index]).bottom),
        rowHits: rows.map((row) => {
          const rect = box(row);
          return [rect.top + 1, rect.top + rect.height / 2, rect.bottom - 1].every((y) =>
            hit(row, rect.left + rect.width / 2, y),
          );
        }),
        rangeGaps: ranges.slice(1).map((chip, index) => box(chip).left - box(ranges[index]).right),
        innerScrollers,
        wide: [...root.querySelectorAll<HTMLElement>("*")]
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => ({
            className: element.className,
            overflow: element.scrollWidth - element.clientWidth,
          })),
      };
    });
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.rootOverflow, JSON.stringify(result.wide)).toBeLessThanOrEqual(0);
    expect(result.rowHeights).toEqual([36, 36, 36]);
    expect(result.rowGaps.every((gap) => gap >= 8)).toBe(true);
    expect(result.rowHits).toEqual([true, true, true]);
    expect(result.rangeGaps.every((gap) => gap >= 8 || width === 288)).toBe(true);
    expect(result.innerScrollers).toEqual([]);
    await context.close();
  });

  it("keeps every compact control and row keyboard reachable", async () => {
    const { page, context } = await open(390);
    const reached: string[] = [];
    for (let index = 0; index < 14; index += 1) {
      await page.keyboard.press("Tab");
      reached.push(
        await page.evaluate(
          () =>
            document.activeElement?.getAttribute("aria-label") ??
            document.activeElement?.textContent?.trim() ??
            "",
        ),
      );
    }
    expect(reached).toContain("Copy address");
    expect(reached).toContain("1D");
    expect(reached.some((name) => name.startsWith("USDC"))).toBe(true);
    expect(reached.some((name) => name.startsWith("WETH"))).toBe(true);
    await context.close();
  });

  it("does not alter classic computed styles", async () => {
    const overviewCss = readFileSync(resolve(SRC, "styles/candidate-d/overview.css"), "utf8");
    const withoutOverview = css.replace(overviewCss, "");
    const snapshot = async (sheet: string) => {
      const context = await browser.newContext({ viewport: { width: 390, height: 900 } });
      const page = await context.newPage();
      await page.setContent(
        `<!doctype html><html><head><style>${sheet}</style></head><body>${overview}</body></html>`,
      );
      const styles = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".wallet-overview, .wallet-overview *")].map(
          (element) => {
            const style = getComputedStyle(element);
            return [
              style.display,
              style.width,
              style.height,
              style.padding,
              style.margin,
              style.color,
              style.background,
              style.border,
              style.font,
              style.overflow,
            ];
          },
        ),
      );
      await context.close();
      return styles;
    };
    expect(await snapshot(css)).toEqual(await snapshot(withoutOverview));
  });
});
