/**
 * An amount the venue refuses as too small, in Playwright Chromium with the
 * shipped stylesheet and font: each of the three answers the Worker sends (the
 * solver refuses, the Worker holds the fee, no figure at all) fits the frame on
 * Swap, with the Trust line and without, and on Transfer, and so does
 * Transfer's quote page, in both wallet modes; each state must show the
 * control it is recorded for. "Sign in to review high fees" stays on one line
 * at 344 px. At 374 and 390 px, where the frame has height to spare, the fee
 * and the main button have room around them.
 * The pages are recorded by `refusedFitDom.test.tsx`.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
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
  throw new Error("Playwright's Chromium is missing; CI must run the refused amount's fit check");
}

const fixture = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(SRC, `test/fixtures/${name}.json`), "utf8")) as Record<
    string,
    string
  >;
const REFUSED = fixture("refused-fit-dom");
const SWEEP = fixture("candidate-d-sweep-dom");

/** A frame's width, and the height a host leaves it. */
const FRAMES = [
  [344, 542],
  [374, 746],
  [390, 844],
  [401, 629],
  [402, 629],
  [460, 629],
  [1280, 629],
] as const;

const INCREASE = "Increase to at least $15.00";
const SEND = "Send 10 USDC with Stealth";
const REFUSAL = "Amount too small for this route.";
const FLOOR = `${REFUSAL}Live minimum: about $0.22.`;

describe.skipIf(!available)("an amount refused as too small fits the frame", () => {
  let browser: Browser;
  let tab: Page;
  const fonts = readFileSync(resolve(SRC, "styles/fonts.css"), "utf8").replace(
    /url\("(\.\.\/assets\/fonts\/[^"?]+)[^"]*"\)/g,
    (_, file: string) =>
      `url(data:font/woff2;base64,${readFileSync(resolve(SRC, "styles", file), "base64")})`,
  );
  const css = stylesheet(resolve(SRC, "index.css")) + fonts;
  beforeAll(async () => {
    browser = await chromium.launch();
    tab = await browser.newPage({ reducedMotion: "reduce" });
  });
  afterAll(async () => {
    await browser?.close();
  });

  /** `body` in a frame `width` px wide; `trust` adds the recorded Trust line. */
  async function show(body: string, width: number, trust = false): Promise<void> {
    if (body === undefined) throw new Error("not recorded");
    // Tall, so nothing is floored at the window: the frame takes its content's height.
    await tab.setViewportSize({ width, height: 1600 });
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d" data-embedded=""><head><style>${css}</style>` +
        `</head><body style="margin:0"><div id="root">${body}</div></body></html>`,
    );
    await tab.evaluate(
      async (recorded) => {
        if (recorded !== null) {
          const row = new DOMParser()
            .parseFromString(recorded, "text/html")
            .querySelector(".trust-order-row");
          const header = document.querySelector(".trade-settlement > .trade-header");
          if (row === null || header === null) throw new Error("no place for the Trust line");
          header.after(row);
        }
        document.getElementById("root")?.getBoundingClientRect();
        await document.fonts.ready;
      },
      trust ? SWEEP.trustRows : null,
    );
  }

  const measured = () =>
    tab.evaluate(() => {
      const shown = (selector: string) =>
        Array.from(document.querySelectorAll<HTMLElement>(selector)).filter((element) => {
          const box = element.getBoundingClientRect();
          return box.width > 2 && box.height > 2 && element.checkVisibility();
        });
      return {
        height: Math.ceil(document.getElementById("root")!.getBoundingClientRect().height),
        wide: document.documentElement.scrollWidth > innerWidth,
        main: shown(".trade-card .submit-btn").map((button) => button.textContent?.trim()),
        says: shown(".decline-guidance").map((box) => box.textContent?.trim()),
        wallets: shown(".trade-card .cd-wallet-group, .account-chip").length,
      };
    });

  it.each([
    ["swap:solverRefuses:own", false, [INCREASE], [FLOOR], 1],
    ["swap:solverRefuses:own", true, [INCREASE], [FLOOR], 1],
    ["swap:solverRefuses:host", false, [INCREASE], [FLOOR], 1],
    ["swap:solverRefuses:host", true, [INCREASE], [FLOOR], 1],
    // No wallet yet: the main button connects one, and the message holds the increase.
    [
      "swap:solverRefuses:none",
      false,
      ["Connect wallet"],
      [`${REFUSAL}${INCREASE}Live minimum: about $0.22.`],
      0,
    ],
    ["swap:feeHeld:own", true, [INCREASE], [REFUSAL], 1],
    ["swap:noFigure:own", true, ["Quote failed"], [REFUSAL], 1],
    ["transfer:solverRefuses:own", false, ["Quote failed"], [FLOOR], 1],
    ["transfer:solverRefuses:host", false, ["Quote failed"], [FLOOR], 0],
    ["transfer:feeHeld:own", false, ["Quote failed"], [REFUSAL], 1],
    ["transfer:noFigure:own", false, ["Quote failed"], [REFUSAL], 1],
    ["quote:own", false, [SEND], [], 1],
    ["quote:host", false, [SEND], [], 0],
  ] as const)("%s, Trust line %s", async (name, trust, main, says, wallets) => {
    const over: string[] = [];
    for (const [width, limit] of FRAMES) {
      await show(REFUSED[name], width, trust);
      const { height, wide, ...state } = await measured();
      expect(state, `${name} at ${width} px`).toEqual({ main, says, wallets });
      if (height > limit) over.push(`${width} px: ${height} over ${limit}`);
      if (wide) over.push(`${width} px: scrolls sideways`);
    }
    expect(over).toEqual([]);
  });

  it("keeps the fee button's words on one line at 344 px", async () => {
    await show(REFUSED.highFee, 344);
    const button = await tab.evaluate(() => {
      const main = document.querySelector(".high-fee-review__action.btn--primary")!;
      const words = document.createRange();
      words.selectNodeContents(main);
      return {
        text: main.textContent,
        lines: new Set(Array.from(words.getClientRects(), (r) => Math.round(r.top))).size,
      };
    });
    expect(button).toEqual({ text: "Sign in to review high fees", lines: 1 });
  });

  it.each([
    [344, { above: 2, inside: 3, button: 4 }],
    [374, { above: 6, inside: 9, button: 10 }],
    [390, { above: 6, inside: 9, button: 10 }],
  ])("gives the fee its room at %i px", async (width, room) => {
    await show(SWEEP.swapQuoted, width);
    const found = await tab.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      const quote = document.querySelector(".trade-card .cd-quote")!;
      const [card, rows] = [quote.getBoundingClientRect(), box(".cd-quote__rows")];
      return {
        above: parseFloat(getComputedStyle(quote).marginTop),
        inside: Math.min(Math.round(rows.top - card.top), Math.round(card.bottom - rows.bottom)),
        button: parseFloat(getComputedStyle(document.querySelector(".submit-btn")!).marginTop),
      };
    });
    expect(found).toEqual(room);
  });
});
