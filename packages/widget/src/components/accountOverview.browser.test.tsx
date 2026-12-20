/**
 * Candidate D compact wallet overview layout evidence against the shipped CSS:
 * 36 px token rows, >= 8 px gaps, full-row hit areas, no inner scroller for a
 * short list and the card's own scroller for a long one, no horizontal
 * overflow, keyboard-focusable controls, and classic isolation.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AddressMark } from "./AddressMark.js";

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

// Markup as AccountOverview, PrivacyBars and WidgetTabs render it, inside the
// Activity tabpanel: a simplified copy hid the 44 px tap floor that panel puts
// on every .type-btn and the privacy cells' inherited line height.
const bars = (filled: number) =>
  `<svg viewBox="0 0 20 14" width="18" height="13" class="privacy-bars" aria-hidden="true">` +
  [
    [1, 9, 5],
    [8, 5, 9],
    [15, 1, 13],
  ]
    .map(
      ([x, y, height], index) =>
        `<rect x="${x}" y="${y}" width="4" height="${height}" rx="1" fill="currentColor" opacity="${filled > index ? 1 : 0.2}"></rect>`,
    )
    .join("") +
  `</svg>`;

const tab = (label: string, count: number, selected: boolean) =>
  `<button type="button" role="tab" aria-selected="${selected}" tabindex="${selected ? 0 : -1}"
    class="type-btn widget-tabs__tab ${selected ? "active" : ""}">${label}<span class="claims-nudge__count"
    aria-hidden="true">${count}</span><span class="sr-only">, ${count}</span></button>`;

const ACCOUNT = "0x1091aBcDeF0123456789aBcDeF0123456789B4c8";
const accountMark = renderToStaticMarkup(
  <AddressMark value={ACCOUNT} className="wallet-overview__account-mark" shape="square" />,
);

const CHAIN_MARK =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#0052ff"/></svg>`,
  );

const overviewOf = (symbols: string[]) => `
  <section class="wallet-overview" aria-label="Wallet overview"
    data-tap-target-exemption="compact-wallet-overview">
    <header class="wallet-overview__head">
      <div class="wallet-overview__account">
        ${accountMark}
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
        <span class="wallet-overview__privacy-cell">${bars(1)}<span>Public</span><strong>$1,425.74</strong></span>
        <span class="wallet-overview__privacy-cell">${bars(2)}<span>Stealth</span><button type="button">Show</button></span>
        <span class="wallet-overview__privacy-cell">${bars(3)}<span>Shielded</span><a href="https://zk.money">zk.money<span class="sr-only"> (opens in new tab)</span></a></span>
      </div>
    </header>
    <div class="wallet-overview__section-bar">
      <div class="order-type-toggle wallet-overview__tabs" role="tablist" aria-label="Wallet overview sections">
        ${tab("Tokens", 23, true)}
        ${tab("History", 6, false)}
      </div>
      <button class="wallet-overview__refresh" aria-label="Refresh wallet overview"><svg width="14" height="14"></svg></button>
    </div>
    <div class="wallet-overview__panel" role="tabpanel">
      <div class="wallet-overview__token-list">
        ${symbols
          .map(
            (symbol, index) => `<button class="wallet-overview__token-row">
              <span class="wallet-overview__token-art"><img class="wallet-overview__chain-icon" alt="" src="${CHAIN_MARK}"></span>
              <span class="wallet-overview__token-name"><strong>${symbol}</strong><span>Base</span></span>
              <span class="wallet-overview__token-amount"><strong>${index + 1}.00</strong><span>$${index + 1}.00</span></span>
            </button>`,
          )
          .join("")}
      </div>
    </div>
  </section>`;
const overview = overviewOf(["USDC", "ETH", "WETH"]);

describe.skipIf(!available)("Candidate D wallet overview", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (
    width: number,
    theme: "dim" | "light" | "dark" = "dim",
    markup: string = overview,
  ) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const themeAttr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await page.setContent(
      `<!doctype html><html data-look="candidate-d"${themeAttr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full">` +
        `<div class="widget-panel" id="trade-panel-activity" role="tabpanel">` +
        `<section class="launch-txlog">${markup}</section></div></main></body></html>`,
    );
    return { page, context };
  };

  it.each(
    [440, 390, 360, 320, 288].flatMap((width) =>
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
        privacyCells: (() => {
          const well = box(document.querySelector(".wallet-overview__privacy")!);
          return [...document.querySelectorAll<HTMLElement>(".wallet-overview__privacy-cell")].map(
            (cell) => {
              const label = box(cell.querySelector(":scope > span")!);
              const icon = cell.querySelector<SVGElement>(".privacy-bars")!;
              const shown = getComputedStyle(icon).display !== "none";
              const cellBox = box(cell);
              const value = box(cell.querySelector(":scope > :is(strong, button, a)")!);
              return {
                inside:
                  cellBox.top >= well.top &&
                  cellBox.bottom <= well.bottom &&
                  value.left >= cellBox.left &&
                  value.right <= cellBox.right &&
                  value.top >= well.top &&
                  value.bottom <= well.bottom,
                iconClearsLabel: !shown || label.left - box(icon).right >= 4,
              };
            },
          );
        })(),
        tabs: (() => {
          const bar = box(document.querySelector(".wallet-overview__section-bar")!);
          const selected = box(document.querySelector('[role="tab"][aria-selected="true"]')!);
          return {
            underlineOnBar: Math.abs(selected.bottom - bar.bottom) <= 0.5,
            firstRowBelowBar: box(rows[0]).top - bar.bottom >= 8,
          };
        })(),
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
    expect(result.rangeGaps.every((gap) => gap >= 8)).toBe(true);
    expect(result.innerScrollers).toEqual([]);
    expect(result.privacyCells).toEqual(
      Array.from({ length: 3 }, () => ({ inside: true, iconClearsLabel: true })),
    );
    expect(result.tabs).toEqual({ underlineOnBar: true, firstRowBelowBar: true });
    await context.close();
  });

  it.each([440, 375])(
    "scrolls a long token list inside the card at %i px, not the page",
    async (width) => {
      const symbols = Array.from({ length: 24 }, (_, index) => `TK${index}`);
      const { page, context } = await open(width, "dim", overviewOf(symbols));
      const result = await page.evaluate(() => {
        const panel = document.querySelector<HTMLElement>(".wallet-overview__panel")!;
        const last = [...document.querySelectorAll<HTMLElement>(".wallet-overview__token-row")].at(
          -1,
        )!;
        last.focus();
        const panelBox = panel.getBoundingClientRect();
        const lastBox = last.getBoundingClientRect();
        return {
          overview: document.querySelector(".wallet-overview")!.getBoundingClientRect().height,
          scrolls: panel.scrollHeight > panel.clientHeight,
          lastInView: lastBox.top >= panelBox.top - 0.5 && lastBox.bottom <= panelBox.bottom + 0.5,
        };
      });
      expect(result.scrolls).toBe(true);
      expect(result.lastInView).toBe(true);
      // About the Swap card: head, section bar and five and a half rows.
      expect(result.overview).toBeLessThanOrEqual(480);
      await context.close();
    },
  );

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

  // The account mark is the account's jazzicon (four flat shapes) filling the
  // 16 px box inside its hairline, and a loaded avatar covers it edge to edge.
  // The comp's placeholder (a box crossed by a diagonal hairline) read as a
  // broken image; neither state may leave an empty or partly painted box.
  it.each(["dim", "light", "dark"] as const)(
    "fills the 16 px account mark with the jazzicon, then the avatar, in %s",
    async (theme) => {
      const context = await browser.newContext({
        viewport: { width: 390, height: 900 },
        deviceScaleFactor: 4,
      });
      const page = await context.newPage();
      const themeAttr = theme === "dim" ? "" : ` data-theme="${theme}"`;
      await page.setContent(
        `<!doctype html><html data-look="candidate-d"${themeAttr}><head><style>${css}</style></head>` +
          `<body style="margin:0"><main class="launch-screen launch-screen--full">` +
          `<section class="launch-txlog">${overview}</section></main></body></html>`,
      );
      const mark = page.locator(".wallet-overview__account-mark");
      const box = () =>
        mark.evaluate((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          const border = Number.parseFloat(style.borderTopWidth);
          const fill = (selector: string) => {
            const inner = element.querySelector(selector)?.getBoundingClientRect();
            return inner && [inner.width, inner.height, inner.left - rect.left - border];
          };
          return {
            size: [rect.width, rect.height],
            border,
            jazzicon: fill(".address-mark__jazzicon"),
            avatar: fill(".address-mark__avatar"),
          };
        });
      const jazziconBox = await box();
      expect(jazziconBox.size).toEqual([16, 16]);
      const content = 16 - 2 * jazziconBox.border;
      expect(jazziconBox.jazzicon).toEqual([content, content, 0]);

      const colours = async () => {
        const png = (await mark.screenshot()).toString("base64");
        return page.evaluate(
          async ({ src, inset }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${src}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = image.width;
            canvas.height = image.height;
            const context2d = canvas.getContext("2d")!;
            context2d.drawImage(image, 0, 0);
            const seen = new Set<string>();
            for (let x = inset; x < image.width - inset; x += 2)
              for (let y = inset; y < image.height - inset; y += 2)
                seen.add([...context2d.getImageData(x, y, 1, 1).data.slice(0, 3)].join(","));
            return [...seen];
          },
          // Clear of the hairline and its antialiased inner edge.
          { src: png, inset: Math.ceil(jazziconBox.border * 4) + 2 },
        );
      };
      // Shapes plus antialiased edges: several colours, none of them the page.
      expect((await colours()).length).toBeGreaterThan(3);

      // A loaded avatar (one flat red pixel, scaled) covers the whole box.
      await mark.evaluate(async (element) => {
        const image = document.createElement("img");
        image.className = "address-mark__avatar address-mark__avatar--loaded";
        image.src =
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
        await image.decode();
        element.append(image);
      });
      expect((await box()).avatar).toEqual([content, content, 0]);
      const red = (rgb: string) => {
        const [r, g, b] = rgb.split(",").map(Number);
        return r! >= 235 && g! <= 30 && b! <= 30;
      };
      const covered = await colours();
      expect(covered.every(red), covered.join(" ")).toBe(true);
      await context.close();
    },
  );

  // Owner item 538: a token row's network logo sits on the token icon with no
  // tile behind it, as the swap and picker badges do (.cd-token__badge).
  it.each(["dim", "light", "dark"] as const)(
    "draws the chain logo without a tile in %s",
    async (theme) => {
      const { page, context } = await open(390, theme);
      const style = await page
        .locator(".wallet-overview__chain-icon")
        .first()
        .evaluate((element) => {
          const computed = getComputedStyle(element);
          return {
            background: computed.backgroundColor,
            backgroundImage: computed.backgroundImage,
            border: computed.borderTopWidth,
            padding: computed.paddingTop,
            shadow: computed.boxShadow,
            radius: computed.borderRadius,
          };
        });
      expect(style).toEqual({
        background: "rgba(0, 0, 0, 0)",
        backgroundImage: "none",
        border: "0px",
        padding: "0px",
        shadow: "none",
        radius: "50%",
      });
      await context.close();
    },
  );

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
