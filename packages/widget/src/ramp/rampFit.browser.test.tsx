/**
 * No scrolling inside the widget on Ramp (Playwright Chromium, the shipped
 * stylesheet, Candidate D). Every Buy and Cash out state captured in
 * `test/fixtures/ramp-fit-dom.json` and `ramp-fit-buy-dom.json`
 * (rampFitDom.test.tsx, rampFitBuyDom.test.tsx) must fit the frame
 * a host gives the widget, measured on staging.xochi.fi/trade: a 390x844
 * phone (the frame starts 53 px down with 8 px under it: 390x783) and a
 * 1280x800 desktop (an 800 px column 100 px down, 8 px under it: 800x692),
 * the widths Ramp is smoked at. At each, the frame's document neither
 * scrolls down nor sideways. On a first visit the host also keeps 147 px
 * for its consent sheet on a phone (390x636): Buy's quote, where Ramp
 * opens, fits that too.
 *
 * Buy's states are a connected wallet's rails with the purchase under them,
 * in place of the Candidate D Buy page's rails (sweep fixture); Cash out's
 * are whole pages.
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
  throw new Error("Playwright's Chromium is missing; CI must run the ramp fit check");
}

const fixture = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;

const STATES = { ...fixture("ramp-fit-dom"), ...fixture("ramp-fit-buy-dom") };
const BUY_PAGE = fixture("candidate-d-sweep-dom").buy;

/** Each state as the frame's body: Buy's section inside the Buy page. */
function body(name: string): { html: string; inject?: string } {
  return name.startsWith("buy") ? { html: BUY_PAGE, inject: STATES[name] } : { html: STATES[name] };
}

const FRAMES = [
  // staging.xochi.fi/trade measured: the frame starts 53 px down on a phone with
  // 8 px under it; on a desktop it starts 100 px down with 8 px under it.
  { name: "390x844 phone", width: 390, height: 844 - 53 - 8 },
  { name: "1280x800 desktop", width: 800, height: 800 - 100 - 8 },
] as const;

describe.skipIf(!available)("Ramp fits its frame", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it("has every state captured", () => {
    expect(Object.keys(STATES).sort()).toEqual(
      [
        "buyReview",
        "buyCheckout",
        "buyPay",
        "cashoutReview",
        "cashoutReviewMinimum",
        "cashoutSetup",
        "cashoutSetupWise",
        "cashoutConnect",
        "cashoutOrder",
      ].sort(),
    );
  });

  async function measure(state: string, width: number, height: number) {
    const { html, inject } = body(state);
    const context = await browser.newContext({ viewport: { width, height } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0">${html}</body></html>`,
    );
    const size = await page.evaluate((section) => {
      if (section !== undefined) {
        const rails = document.querySelector("section.ramp-rails");
        if (rails === null) throw new Error("no Buy rails");
        // A connected wallet's rails, with the purchase under them, in place of the page's.
        rails.outerHTML = section;
      }
      const root = document.scrollingElement ?? document.documentElement;
      return {
        scrollHeight: root.scrollHeight,
        scrollWidth: root.scrollWidth,
        height: window.innerHeight,
        width: window.innerWidth,
      };
    }, inject);
    await context.close();
    return size;
  }

  it.each(Object.keys(STATES).flatMap((state) => FRAMES.map((frame) => ({ state, ...frame }))))(
    "$state fits a $name frame with no scroll",
    async ({ state, width, height }) => {
      const size = await measure(state, width, height);
      expect(size.scrollWidth, "scrolls sideways").toBeLessThanOrEqual(size.width);
      expect(size.scrollHeight, "scrolls down").toBeLessThanOrEqual(size.height);
    },
  );

  it("Buy's quote fits a 390x844 phone under the first-visit consent sheet", async () => {
    const size = await measure("buyReview", 390, 844 - 53 - 8 - 147);
    expect(size.scrollHeight, "scrolls down").toBeLessThanOrEqual(size.height);
  });

  // The payout shares the amount's line whenever the two fit there, by width and
  // not by a count of characters: only the shortest and the longest are known.
  it.each(
    (["candidate-d", "classic"] as const).flatMap((look) =>
      [344, 360, 390].flatMap((width) =>
        (
          [
            ["25", "≈ 23.32", true],
            ["250", "≈ 233.28"],
            ["9999", "≈ 9,330.37"],
            ["25.50", "≈ 23.79"],
            ["25000", "≈ 23,320.55"],
            ["25000.50", "≈ 23,321.01", false],
          ] as const
        ).map(([amount, gets, one]) => ({ look, width, amount, gets, one })),
      ),
    ),
  )("$look: $amount to $gets shares a line at $width px only if it fits", async (state) => {
    const context = await browser.newContext({ viewport: { width: state.width, height: 700 } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html data-look="${state.look}" data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0">${STATES.cashoutReviewMinimum}</body></html>`,
    );
    const seen = await page.evaluate(({ amount, gets }) => {
      const line = document.querySelector(".cash-line")!;
      const input = line.querySelector("input")!;
      input.value = amount;
      input.style.width = `calc(${amount.length}ch + 2px)`;
      line.querySelector(".cash-line__get")!.textContent = gets;
      const box = (selector: string) => line.querySelector(selector)!.getBoundingClientRect();
      return {
        one: box(".cash-line__pay").top === box(".cash-line__out").top,
        fits:
          box("input").right - box(".cash-line__pay").left + 8 + box(".cash-line__out").width <=
          line.getBoundingClientRect().width,
        spill:
          Math.max(box(".cash-line__currency").right, box("input").right) -
          line.getBoundingClientRect().right,
        apart: box(".cash-line__currency").left - box(".cash-line__get").right,
        sideways: document.documentElement.scrollWidth - window.innerWidth,
      };
    }, state);
    await context.close();
    expect(seen.one).toBe(seen.fits);
    if (state.one !== undefined) expect(seen.one).toBe(state.one);
    expect(seen.spill, "past the card's edge").toBeLessThanOrEqual(0);
    expect(seen.apart, "overlaps").toBeGreaterThanOrEqual(0);
    expect(seen.sideways, "scrolls sideways").toBeLessThanOrEqual(0);
  });
});
