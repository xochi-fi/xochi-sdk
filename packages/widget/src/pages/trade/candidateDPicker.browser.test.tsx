/**
 * The Candidate D token picker in Playwright Chromium with the shipped
 * stylesheet, on the real picker markup (`candidate-d-picker-dom.json`, kept
 * current by candidateDPickerDom.test.tsx): the From token step, its network
 * step, the To network step with Transfer possible, and the network-only
 * step, at 440 and 360 px and a 360 px widget at 125 % (288 CSS px), in the
 * dim, light and dark (high contrast) themes, plus a long variant (PYUSD on
 * Robinhood, a long balance):
 *   - the frame fits the viewport, at most 440 px wide; nothing scrolls
 *     sideways; a short viewport scrolls the list, never the page;
 *   - Back, the Popular chips, the search and every row are at least 44 px
 *     in both directions;
 *   - no symbol or network name is cut, the title included; text is 11 px or
 *     more;
 *   - a row that can't be picked has a dashed edge, not only a colour, and
 *     its reason wraps rather than being cut;
 *     Transfer possible shows its icon beside its words.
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D picker suite");
}

const PICKERS = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-picker-dom.json"), "utf8"),
) as Record<string, string>;
const CAPTURED = ["from-token", "from-network", "to-network", "chain"] as const;
const STATES = [...CAPTURED, "long"] as const;

/** The network step at its longest: PYUSD on Robinhood with a large balance. */
const long = (html: string): string =>
  html
    .replace(/class="cd-picker__symbol">Ethereum</, 'class="cd-picker__symbol">Robinhood<')
    .replaceAll("USDC", "PYUSD")
    .replace(/Balance 125\.43/g, "Balance 1,234,567");

const picker = (state: (typeof STATES)[number]): string =>
  state === "long" ? long(PICKERS["from-network"] ?? "") : (PICKERS[state] ?? "");

const TARGETS = [
  ".cd-picker__back",
  ".cd-picker__chip",
  ".cd-picker__search",
  '.cd-picker__list [role="option"]',
].join(", ");

describe.skipIf(!available)("Candidate D picker", () => {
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
    height: number,
    theme: "dim" | "light" | "dark",
    html: string,
  ) => {
    const context = await browser.newContext({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full"></main>${html}</body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(PICKERS).sort()).toEqual([...CAPTURED].sort());
    expect(picker("long")).toContain(">Robinhood<");
    expect(picker("to-network")).toContain("Transfer possible");
  });

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 288].flatMap((width) =>
        (["dim", "light", "dark"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )("fits and takes 44 px targets ($state, $width px, $theme)", async ({ state, width, theme }) => {
    const { tab, context } = await open(width, 800, theme, picker(state));
    const result = await tab.evaluate((selector) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const panel = document.querySelector(".cd-picker__panel") as HTMLElement;
      const list = document.querySelector(".cd-picker__list") as HTMLElement;
      const small = Array.from(document.querySelectorAll(selector))
        .filter((element) => box(element).width < 44 || box(element).height < 44)
        .map(
          (element) =>
            `${element.className} ${Math.round(box(element).width)}x${Math.round(box(element).height)}`,
        );
      const clipped = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-picker__symbol, .cd-picker__title"),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const tiny = Array.from(document.querySelectorAll<HTMLElement>(".cd-picker *"))
        .filter((element) => element.closest(".sr-only") === null)
        .filter((element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
        .map((element) => element.className);
      const reasonsCut = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="option"][aria-disabled="true"] .cd-picker__muted',
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const disabled = Array.from(
        document.querySelectorAll<HTMLElement>('[role="option"][aria-disabled="true"]'),
      ).map((row) => getComputedStyle(row).borderTopStyle);
      const transfer = document.querySelector(".cd-picker__transfer");
      return {
        panelWidth: box(panel).width,
        panelInside: box(panel).left >= 0 && box(panel).right <= window.innerWidth,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        listOverflow: list.scrollWidth - list.clientWidth,
        small,
        clipped,
        tiny,
        disabled,
        reasonsCut,
        transfer:
          transfer === null
            ? null
            : {
                icon: transfer.querySelector("svg") !== null,
                text: transfer.textContent,
              },
      };
    }, TARGETS);
    await context.close();
    expect(result.panelWidth).toBeLessThanOrEqual(440);
    expect(result.panelInside).toBe(true);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.listOverflow).toBeLessThanOrEqual(0);
    expect(result.small).toEqual([]);
    expect(result.clipped).toEqual([]);
    expect(result.tiny).toEqual([]);
    expect(result.disabled).toEqual(result.disabled.map(() => "dashed"));
    expect(result.reasonsCut).toEqual([]);
    if (state === "chain") expect(result.disabled.length).toBeGreaterThan(0);
    if (state === "to-network")
      expect(result.transfer).toEqual({ icon: true, text: "Transfer possible" });
  });

  it.each([440, 288])("scrolls the list, not the page, in a short frame (%i px)", async (width) => {
    const { tab, context } = await open(width, 320, "dim", picker("from-network"));
    const result = await tab.evaluate(() => {
      const panel = document.querySelector(".cd-picker__panel") as HTMLElement;
      const list = document.querySelector(".cd-picker__list") as HTMLElement;
      return {
        panelBottom: panel.getBoundingClientRect().bottom,
        listScrolls: list.scrollHeight > list.clientHeight,
        pageScroll: document.documentElement.scrollHeight - window.innerHeight,
      };
    });
    await context.close();
    expect(result.panelBottom).toBeLessThanOrEqual(320);
    expect(result.listScrolls).toBe(true);
    expect(result.pageScroll).toBeLessThanOrEqual(0);
  });
});
