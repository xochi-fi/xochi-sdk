/**
 * Candidate D's recipient menu (also with a recipient set and no wallet: Use
 * my wallet), sub-pages (recipient, the zk.money one with
 * its QR scan, the wallet sheet, its network list and its Disconnect
 * question) and quote rows in
 * Playwright Chromium with the shipped stylesheet, on the real markup
 * (`candidate-d-sheets-dom.json`, kept current by candidateDSheetsDom.test.tsx),
 * at 440 and 360 px and a 360 px widget at 125 % (288 CSS px), in the dim,
 * light and dark (high contrast) themes:
 *   - every button, menu item, field, link and row is at least 44 px tall
 *     (and 44 px wide where it is a button);
 *   - nothing scrolls sideways; the menu stays inside the viewport; the
 *     address and a sub-page's title wrap rather than being cut;
 *   - text is 11 px or more; Disconnect says so in words, and the fee
 *     warning and the settlement promise keep their icons.
 * Classic is held unchanged by candidateDShell.browser.test.tsx.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D sheets suite");
}

const SHEETS = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-sheets-dom.json"), "utf8"),
) as Record<string, string>;
const STATES = [
  "menu",
  "menuWallet",
  "menuStealth",
  "recipient",
  "recipientRecents",
  "scan",
  "scanConsent",
  "network",
  "wallet",
  "confirm",
  "quote",
] as const;
/** In the widget's frame (a card's markup), not a sub-page over it. */
const FRAMED = new Set(["menu", "menuWallet", "menuStealth", "quote"]);

const TALL = [
  ".cd-picker__back",
  ".cd-sheet__button",
  ".cd-sheet__action",
  ".cd-sheet__field",
  ".cd-sheet .send-icon-button",
  ".cd-menu__item",
  // The fee's (i): an 18 px mark whose ::after strip makes the 44 px tap.
  ".cd-info",
  ".cd-sheet .cd-picker__row",
].join(", ");

describe.skipIf(!available)("Candidate D sheets", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light" | "dark", state: string) => {
    const context = await browser.newContext({
      viewport: { width, height: 800 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    const html = SHEETS[state] ?? "";
    const body = FRAMED.has(state)
      ? `<main class="launch-screen launch-screen--full"><div class="widget-panel" role="tabpanel">` +
        (state.startsWith("menu")
          ? `<div class="trade-card"><div class="trade-card__body">${html}</div></div>`
          : html) +
        `</div></main>`
      : `<main class="launch-screen launch-screen--full"></main>${html}`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0">${body}</body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(SHEETS).sort()).toEqual([...STATES].sort());
  });

  it.each(
    STATES.flatMap((state) =>
      (state === "menuStealth" ? [1280, 440, 360, 288] : [440, 360, 288]).flatMap((width) =>
        (["dim", "light", "dark"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )("fits and takes 44 px targets ($state, $width px, $theme)", async ({ state, width, theme }) => {
    const { tab, context } = await open(width, theme, state);
    const result = await tab.evaluate((selector) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const targets = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        (element) => box(element).width > 0,
      );
      // The tap: the box, or for an (i) its ::after strip (inset -10 px).
      const reach = (element: Element) => {
        if (!element.classList.contains("cd-info")) return box(element);
        const after = getComputedStyle(element, "::after");
        const grow = (side: string) => -parseFloat(after.getPropertyValue(side) || "0");
        return {
          height: box(element).height + grow("top") + grow("bottom"),
          width: box(element).width + grow("left") + grow("right"),
        };
      };
      const short = targets
        .filter(
          (element) =>
            reach(element).height < 44 ||
            (element.tagName === "BUTTON" && reach(element).width < 44),
        )
        .map(
          (element) =>
            `${element.className} ${Math.round(box(element).width)}x${Math.round(box(element).height)}`,
        );
      const menu = document.querySelector(".cd-menu");
      const tiny = Array.from(document.querySelectorAll<HTMLElement>("body *"))
        .filter((element) => element.closest(".sr-only") === null)
        .filter((element) => element.closest(".cd-sheet, .cd-menu, .cd-quote") !== null)
        .filter((element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
        .map((element) => element.className);
      const address = document.querySelector<HTMLElement>(".cd-sheet__address");
      const titleCut = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-sheet .cd-picker__title"),
      ).some((title) => title.scrollWidth > title.clientWidth + 0.5);
      return {
        count: targets.length,
        short,
        tiny,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        menuInside:
          menu === null || (box(menu).left >= 0 && box(menu).right <= window.innerWidth + 0.5),
        addressCut: address !== null && address.scrollWidth > address.clientWidth + 0.5,
        titleCut,
        danger: document.querySelector(".cd-sheet__button--danger")?.textContent ?? null,
        icons: Array.from(document.querySelectorAll(".cd-quote__warn")).map(
          (line) => line.querySelector("svg") !== null,
        ),
        settled: document.querySelectorAll(".cd-quote__settled").length,
      };
    }, TALL);
    await context.close();
    expect(result.count).toBeGreaterThan(0);
    expect(result.short).toEqual([]);
    expect(result.tiny).toEqual([]);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.menuInside).toBe(true);
    expect(result.addressCut).toBe(false);
    expect(result.titleCut).toBe(false);
    if (state === "confirm") expect(result.danger).toBe("Disconnect");
    expect(result.icons).toEqual(result.icons.map(() => true));
    // No settlement line under the quote rows (item 527).
    expect(result.settled).toBe(0);
  });

  it("keeps Cancel and Done in a phone's frame, unscrolled, under five recent recipients", async () => {
    const { tab, context } = await open(344, "dark", "recipientRecents");
    await tab.setViewportSize({ width: 344, height: 542 });
    const bottoms = await tab
      .locator(".cd-sheet__buttons > button")
      .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().bottom));
    const over = await tab
      .locator(".cd-sheet")
      .evaluate((sheet) =>
        [sheet, ...sheet.querySelectorAll("*")]
          .filter((part) => /auto|scroll/.test(getComputedStyle(part).overflowY))
          .map((part) => part.scrollHeight - part.clientHeight),
      );
    await context.close();
    expect(Math.max(0, ...over)).toBe(0);
    expect(bottoms).toHaveLength(2);
    expect(Math.max(...bottoms)).toBeLessThanOrEqual(542);
  });

  // One focus outline per field, as on the picker search: the recipient field
  // (Public; Stealth shares its markup) and the zk.money field with its QR
  // scan button. Counts every outline or box-shadow ring the field, its input
  // and its button paint.
  it.each(
    (["recipient", "scan"] as const).flatMap((state) =>
      (["dim", "light", "dark"] as const).map((theme) => ({ state, theme })),
    ),
  )("draws one focus outline on the recipient field ($state, $theme)", async ({ state, theme }) => {
    const { tab, context } = await open(360, theme, state);
    await tab.emulateMedia({ reducedMotion: "no-preference" });
    const field = tab.locator(".cd-sheet__field");
    const rings = () =>
      field.evaluate((wrapper) => {
        const ring = (element: Element) => {
          const style = getComputedStyle(element);
          if (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) {
            return `outline ${style.outlineWidth} ${style.outlineColor}`;
          }
          const spread = style.boxShadow
            .split(/,(?![^(]*\))/)
            .filter((layer) => !layer.includes("inset"))
            .some(
              (layer) => parseFloat(layer.replace(/rgba?\([^)]*\)/, "").split(/\s+/)[4] ?? "0") > 0,
            );
          return spread ? "shadow" : null;
        };
        return [wrapper, ...wrapper.querySelectorAll("input, button")].flatMap((element) => {
          const painted = ring(element);
          return painted ? [`${element.tagName.toLowerCase()} ${painted}`] : [];
        });
      });

    await field.locator("input").click();
    expect(await rings()).toEqual([expect.stringMatching(/^div outline 2px /)]);
    if (state === "scan") {
      await tab.keyboard.press("Tab");
      expect(await rings()).toEqual(["button shadow"]);
      await tab.keyboard.press("Shift+Tab");
    }
    await tab.keyboard.press("Shift+Tab");
    expect(await rings()).toEqual([]);

    await tab.emulateMedia({ forcedColors: "active" });
    const highlight = await field.evaluate((element) => {
      const sample = element.ownerDocument.createElement("span");
      sample.style.color = "Highlight";
      element.ownerDocument.body.append(sample);
      const color = getComputedStyle(sample).color;
      sample.remove();
      return color;
    });
    await tab.keyboard.press("Tab");
    expect(await rings()).toEqual([`div outline 2px ${highlight}`]);
    if (state === "scan") {
      await tab.keyboard.press("Tab");
      expect(await rings()).toEqual([`button outline 2px ${highlight}`]);
    }
    await context.close();
  });
});
