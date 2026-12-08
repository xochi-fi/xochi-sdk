/**
 * The other tabs in the Candidate D look (D9, tokens only) in Playwright
 * Chromium with the shipped stylesheet, on the real markup
 * (`candidate-d-other-dom.json`, kept current by candidateDOtherDom.test.tsx):
 * Ramp's Buy and Cash out, Transfer, Claim, Activity, a swap receipt and
 * toasts, at 440 and 360 px and a 360 px widget at 125 % (288 CSS px), in
 * the dim, light and dark (high contrast) themes:
 *   - nothing scrolls sideways;
 *   - no text under 11 px, nothing in uppercase;
 *   - every button, link and field takes a 44 px tap down its centre and
 *     across its middle (a strip counts, as in tap-targets.css);
 *   - the surface's main action, where one is live, is the look's coral.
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D other-tabs suite");
}

const OTHER = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-other-dom.json"), "utf8"),
) as Record<string, string>;
const STATES = ["buy", "cashout", "transfer", "claim", "activity", "receipt", "toast"] as const;
/** Portaled over the widget rather than a tab panel inside its frame. */
const OVER = new Set(["receipt", "toast"]);

const TARGETS = 'button, a[href], input:not([type="hidden"]), select, [role="tab"]';

describe.skipIf(!available)("Candidate D other tabs", () => {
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
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    const html = OTHER[state] ?? "";
    const body = OVER.has(state)
      ? `<main class="launch-screen launch-screen--full"></main>${html}`
      : `<main class="launch-screen launch-screen--full">${html}</main>`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style>` +
        `<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>` +
        `</head><body style="margin:0">${body}</body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(OTHER).sort()).toEqual([...STATES].sort());
  });

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 288].flatMap((width) =>
        (["dim", "light", "dark"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )(
    "fits, keeps 11 px and 44 px taps ($state, $width px, $theme)",
    async ({ state, width, theme }) => {
      const { tab, context } = await open(width, theme, state);
      const result = await tab.evaluate((selector) => {
        const box = (element: Element) => element.getBoundingClientRect();
        const visible = (element: Element): boolean => {
          const r = box(element);
          const style = getComputedStyle(element);
          return r.width > 0 && r.height > 0 && style.visibility !== "hidden";
        };
        const hits = (element: Element, x: number, y: number) => {
          const hit = document.elementFromPoint(x, y);
          // The control or something inside it; an ancestor is not a hit.
          return hit !== null && (hit === element || element.contains(hit));
        };
        const short = Array.from(document.querySelectorAll<HTMLElement>(selector))
          .filter(visible)
          .filter((element) => element.closest(".sr-only") === null)
          .filter((element) => {
            const r = box(element);
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const down = [-21, 0, 21].every((d) => hits(element, cx, cy + d));
            const across = [-21, 0, 21].every((d) => hits(element, cx + d, cy));
            return !(down && across);
          })
          .map(
            (element) =>
              `${element.tagName.toLowerCase()}.${element.className} "${(element.textContent ?? element.getAttribute("aria-label") ?? "").trim().slice(0, 24)}" ${Math.round(box(element).width)}x${Math.round(box(element).height)}`,
          );
        const tiny = Array.from(document.querySelectorAll<HTMLElement>("body *"))
          .filter(visible)
          .filter((element) => element.closest(".sr-only") === null)
          .filter((element) =>
            Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
          )
          .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
          .map((element) => `${element.className} ${getComputedStyle(element).fontSize}`);
        const cta = Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            ".send-cta, .modal-btn--confirm, .btn--primary",
          ),
        )
          .filter(visible)
          .filter((button) => !button.disabled)
          .map((button) => getComputedStyle(button).backgroundColor);
        const upper = Array.from(document.querySelectorAll<HTMLElement>("body *"))
          .filter(visible)
          .filter((element) => getComputedStyle(element).textTransform === "uppercase")
          .map((element) => element.className);
        // The theme's coral, as the look paints it (high contrast has its own).
        const probe = document.createElement("span");
        probe.style.background = "var(--cd-cta)";
        document.body.appendChild(probe);
        const coral = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return {
          upper,
          coral,
          short,
          tiny,
          cta,
          pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      }, TARGETS);
      await context.close();
      expect(result.pageOverflow).toBeLessThanOrEqual(0);
      expect(result.tiny).toEqual([]);
      expect(result.upper).toEqual([]);
      expect(result.short).toEqual([]);
      expect(result.cta).toEqual(result.cta.map(() => result.coral));
    },
  );
});
