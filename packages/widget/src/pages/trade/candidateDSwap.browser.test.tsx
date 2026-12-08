/**
 * The Candidate D swap card in Chromium against the shipped stylesheet, on
 * the real Trade tree (`test/fixtures/candidate-d-trade-dom.json`: the
 * widget's <main> captured from the real `Widget`, staging config,
 * candidate-d, disconnected and connected; image sources dropped), at 440 and
 * 360 px and a 360 px widget at 125 % (288), in the dim and light themes:
 *   - nothing scrolls sideways, the card's parts stay inside it;
 *   - the settlement options are 44 px or more each way;
 *   - the wallet chip, Disconnect, All and the swap-direction button each take
 *     a tap 44 px tall (Disconnect and the swap button 44 px wide too);
 *   - with the wallet in Pay, the bar's account chip gives way;
 *   - a note keeps its icon and words whole beside the balance and All, the
 *     balance wrapping under it where both do not fit.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CdCardFoot, CdNote } from "./candidateDSwap.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D swap suite");
}

const TREES = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-trade-dom.json"), "utf8"),
) as Record<"disconnected" | "connected", string>;

const VIEWS = [440, 360, 288].flatMap((width) =>
  (["dim", "light"] as const).map((theme) => ({ width, theme })),
);

describe.skipIf(!available)("Candidate D swap card", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light", body: string): Promise<Page> => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    const attr = theme === "dim" ? "" : ' data-theme="light"';
    await page.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0">${body}</body></html>`,
    );
    return page;
  };

  it.each(
    (["disconnected", "connected"] as const).flatMap((state) =>
      VIEWS.map((view) => ({ ...view, state })),
    ),
  )("lays out the card at $width px ($theme, $state)", async ({ width, theme, state }) => {
    const page = await open(width, theme, TREES[state]);
    const result = await page.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const card = document.querySelector(".trade-card") as HTMLElement;
      const c = box(card);
      const outside = Array.from(card.querySelectorAll<HTMLElement>("*"))
        .filter((element) => {
          const r = box(element);
          if (r.width === 0 || r.height === 0) return false;
          if (element.closest("[hidden], .sr-only")) return false;
          return r.left < c.left - 0.5 || r.right > c.right + 0.5;
        })
        .map((element) => element.className);
      /** Whether a tap at (x, y) lands on `element` (or inside it). */
      const hits = (element: HTMLElement, x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && (hit === element || element.contains(hit));
      };
      /** The longest run of taps on `element`, 1 px apart, through its centre. */
      const run = (element: HTMLElement, axis: "x" | "y") => {
        const r = box(element);
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        let best = 0;
        let current = 0;
        for (let d = -40; d <= 40; d += 1) {
          const ok = axis === "y" ? hits(element, cx, cy + d) : hits(element, cx + d, cy);
          current = ok ? current + 1 : 0;
          best = Math.max(best, current);
        }
        return best;
      };
      const tall = (element: HTMLElement) => run(element, "y") >= 44;
      const wide = (element: HTMLElement) => run(element, "x") >= 44;
      const one = (selector: string) => document.querySelector<HTMLElement>(selector);
      const radios = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'));
      const chip = one(".cd-wallet__chip");
      const off = one(".cd-wallet__off");
      const all = one(".cd-card-foot .balance-max");
      const swap = one(".swap-btn") as HTMLElement;
      const accountChip = one(".launch-screen > .widget-bar > .account-chip");
      return {
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        outside,
        radios: radios.map((r) => [Math.round(box(r).width), Math.round(box(r).height)]),
        chip: chip === null ? null : tall(chip),
        off: off === null ? null : tall(off) && wide(off),
        all: all === null ? null : tall(all),
        swap: tall(swap) && wide(swap),
        accountChip: accountChip === null ? null : getComputedStyle(accountChip).display,
        minFont: Math.min(
          ...Array.from(
            card.querySelectorAll<HTMLElement>(".cd-card-foot, .cd-wallet, [role=radio]"),
          ).map((element) => parseFloat(getComputedStyle(element).fontSize)),
        ),
      };
    });
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.outside).toEqual([]);
    expect(result.radios).toHaveLength(3);
    for (const [w, h] of result.radios) {
      expect(w).toBeGreaterThanOrEqual(44);
      expect(h).toBeGreaterThanOrEqual(44);
    }
    expect(result.swap).toBe(true);
    expect(result.minFont).toBeGreaterThanOrEqual(11);
    if (state === "connected") {
      expect(result.chip).toBe(true);
      expect(result.off).toBe(true);
      expect(result.all).toBe(true);
      expect(result.accountChip).toBe("none");
    } else {
      expect(result.chip).toBeNull();
    }
  });

  const foot = renderToStaticMarkup(
    <main className="launch-screen launch-screen--full">
      <div className="widget-panel">
        <div className="trade-card">
          <div className="input-group">
            <CdCardFoot
              note={<CdNote kind="balance" />}
              live="Exceeds balance"
              end={
                <span className="balance-display balance-display--static">
                  <span className="cd-balance">Balance 1,234,567.89 USDC</span>
                  <button type="button" className="balance-max">
                    All
                  </button>
                </span>
              }
            />
            <CdCardFoot note={<CdNote kind="quote" seconds={27} />} />
          </div>
        </div>
      </div>
    </main>,
  );

  it.each(VIEWS)(
    "keeps a note's icon and words whole beside the balance at $width px ($theme)",
    async ({ width, theme }) => {
      const page = await open(width, theme, foot);
      const result = await page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>(".cd-card-foot")).map((row) => {
          const r = row.getBoundingClientRect();
          const note = row.querySelector<HTMLElement>(".cd-note") as HTMLElement;
          const icon = note.querySelector("svg")?.getBoundingClientRect();
          const parts = Array.from(row.querySelectorAll<HTMLElement>(".cd-note, .balance-display"));
          return {
            words: note.textContent,
            icon: icon !== undefined && icon.width > 0,
            colour: getComputedStyle(note).color,
            // The balance never sits left of the note on the same line.
            ordered:
              parts.length < 2 ||
              (() => {
                const [n, b] = parts.map((part) => part.getBoundingClientRect()) as [
                  DOMRect,
                  DOMRect,
                ];
                return b.left >= n.right || b.top >= n.bottom - 1;
              })(),
            inside: parts.every((part) => part.getBoundingClientRect().right <= r.right + 0.5),
            clipped: note.scrollWidth > note.clientWidth + 0.5,
          };
        }),
      );
      expect(result.map((row) => row.words)).toEqual(["Exceeds balance", "New quote in 27s"]);
      for (const row of result) {
        expect(row.icon).toBe(true);
        expect(row.ordered).toBe(true);
        expect(row.inside).toBe(true);
        expect(row.clipped).toBe(false);
      }
      // The warning's tone is the look's warn token, not the balance's grey.
      expect(result[0]?.colour).toBe(theme === "light" ? "rgb(122, 88, 0)" : "rgb(230, 184, 92)");
    },
  );
});
