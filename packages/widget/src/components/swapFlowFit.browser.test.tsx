/**
 * The swap flow's confirm sheet fits the frame it is portaled into (item 461),
 * in Playwright Chromium with the shipped stylesheet, on the real markup
 * (`swap-flow-confirm-dom.json`, kept current by swapFlowFitDom.test.tsx).
 * xochi.fi/trade sizes its widget iframe to the card: staging measured a
 * 646 px frame on desktop and 711 px on a phone against a 728 / 859 px sheet,
 * with the title and Close above the frame and the actions below it. At
 * those heights, and a short 480 px frame, embedded in both looks:
 *   - the sheet stays inside the frame, its header (title and Close) and
 *     its Cancel / Confirm swap actions fully visible;
 *   - the document never scrolls (the host page must not scroll either);
 *   - what does not fit scrolls inside the sheet; scrolled to its end, the
 *     header has not moved and the actions are still in view.
 * `SWAP_FLOW_FIT_SHOTS=<dir>` saves a screenshot of each case.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
  throw new Error("Playwright's Chromium is missing; CI must run the swap flow fit suite");
}

const { confirm } = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/swap-flow-confirm-dom.json"), "utf8"),
) as { confirm: string };
const shots = process.env.SWAP_FLOW_FIT_SHOTS;

const FRAMES = [
  { name: "desktop", width: 420, height: 646 },
  { name: "mobile", width: 390, height: 711 },
  { name: "short", width: 390, height: 480 },
] as const;
const LOOKS = ["classic", "candidate-d"] as const;

describe.skipIf(!available)("swap flow confirm sheet in a host frame", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(LOOKS.flatMap((look) => FRAMES.map((frame) => ({ look, ...frame }))))(
    "fits a $height px frame ($look, $name)",
    async ({ look, name, width, height }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: "reduce",
      });
      const tab = await context.newPage();
      const lookAttr = look === "candidate-d" ? ' data-look="candidate-d"' : "";
      await tab.setContent(
        `<!doctype html><html data-embedded${lookAttr}><head><style>${css}</style></head>` +
          `<body style="margin:0"><main class="launch-screen launch-screen--full"></main>` +
          `${confirm}</body></html>`,
      );
      // The sheet's entrance (modalIn) and the rows' fade settle first.
      await tab.evaluate(() =>
        Promise.all(document.getAnimations().map((animation) => animation.finished)),
      );
      const measure = () =>
        tab.evaluate(() => {
          const box = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) throw new Error(`${selector} missing`);
            const { top, bottom } = element.getBoundingClientRect();
            return { top, bottom };
          };
          const sheet = document.querySelector<HTMLElement>(".swap-flow-modal")!;
          return {
            frame: window.innerHeight,
            sheet: box(".swap-flow-modal"),
            title: box(".modal-title"),
            close: box(".modal-close"),
            confirm: box(".modal-btn--confirm"),
            cancel: box(".modal-btn--cancel"),
            sheetScroll: sheet.scrollHeight - sheet.clientHeight,
            pageScroll: document.documentElement.scrollHeight - window.innerHeight,
          };
        });
      const inside = (m: Awaited<ReturnType<typeof measure>>) => {
        expect(m.sheet.top).toBeGreaterThanOrEqual(0);
        expect(m.sheet.bottom).toBeLessThanOrEqual(m.frame);
        for (const part of [m.title, m.close, m.confirm, m.cancel]) {
          expect(part.top).toBeGreaterThanOrEqual(m.sheet.top);
          expect(part.bottom).toBeLessThanOrEqual(m.sheet.bottom);
        }
        expect(m.pageScroll).toBeLessThanOrEqual(0);
      };

      const before = await measure();
      inside(before);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await tab.screenshot({ path: join(shots, `confirm-${look}-${name}-${height}.png`) });
      }
      if (before.sheetScroll > 0) {
        // Scrolled to the end: the header has not moved, the actions are
        // still in view (pinned until their own place comes up).
        await tab.evaluate(() => {
          const sheet = document.querySelector<HTMLElement>(".swap-flow-modal")!;
          sheet.scrollTop = sheet.scrollHeight;
        });
        const after = await measure();
        inside(after);
        expect(after.title).toEqual(before.title);
        expect(after.close).toEqual(before.close);
        if (shots) {
          await tab.screenshot({
            path: join(shots, `confirm-${look}-${name}-${height}-scrolled.png`),
          });
        }
      }
      // The short frame cannot hold the whole sheet: it must scroll inside.
      if (name === "short") expect(before.sheetScroll).toBeGreaterThan(0);
      await context.close();
    },
  );
});
