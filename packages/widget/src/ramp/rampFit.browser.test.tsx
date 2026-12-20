/**
 * No scrolling inside the widget on Ramp (Playwright Chromium, the shipped
 * stylesheet, Candidate D). Every Buy and Cash out state captured in
 * `test/fixtures/ramp-fit-dom.json` and `ramp-fit-buy-dom.json`
 * (rampFitDom.test.tsx, rampFitBuyDom.test.tsx) must fit the frame
 * a host gives the widget: staging.xochi.fi/trade's column at a 390x844
 * phone (a 44 px header and 8 px padding: 390x784) and a 1280x800 desktop
 * (an 800 px column under a 60 px header: 800x724), the widths Ramp is
 * smoked at. At each, the frame's document neither scrolls down nor
 * sideways.
 *
 * Buy's states are BuyOnramp's own section placed in the Buy page (from the
 * Candidate D sweep fixture) under the amount and app row, as BuyPanel
 * renders it; Cash out's are whole pages.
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
  { name: "390x844 phone", width: 390, height: 784 },
  { name: "1280x800 desktop", width: 800, height: 724 },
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
        "cashoutSetup",
        "cashoutConnect",
        "cashoutOrder",
      ].sort(),
    );
  });

  it.each(Object.keys(STATES).flatMap((state) => FRAMES.map((frame) => ({ state, ...frame }))))(
    "$state fits a $name frame with no scroll",
    async ({ state, width, height }) => {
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
          // A connected wallet: the page's Connect wallet action is not there.
          rails.querySelector(".ramp-bottom-action")?.remove();
          rails.insertAdjacentHTML("beforeend", section);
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
      expect(size.scrollWidth, "scrolls sideways").toBeLessThanOrEqual(size.width);
      expect(size.scrollHeight, "scrolls down").toBeLessThanOrEqual(size.height);
    },
  );
});
