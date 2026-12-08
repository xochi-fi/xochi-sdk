/**
 * Candidate D's section bar, frame and main action (Playwright Chromium, the
 * shipped stylesheet), at 440 and 360 px and a 360 px widget at 125 % (288
 * CSS px), in the dim and light themes, with the widest bar (Claim's count):
 *   - every label fits its tab, the bar fits the frame, nothing scrolls
 *     sideways;
 *   - the bar is the frame's width and the chosen tab sits on the frame,
 *     covering its top border;
 *   - an unchosen tab takes a tap 44 px tall (its strip reaches up, never
 *     into the frame);
 *   - the main action is 44 px tall and coral; disabled, it is a well.
 * Without `data-look` the same markup keeps classic's tabs (the gate).
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { candidateDNav } from "./candidateDNav.js";
import { WidgetTabs } from "./WidgetTabs.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D shell suite");
}

const tabs = candidateDNav({
  tabs: [
    { id: "trade", label: "Trade" },
    { id: "send", label: "Send" },
    { id: "activity", label: "Activity" },
    { id: "claims", label: "Claims", count: 3, countLabel: "ready to claim" },
  ],
  modes: ["swap", "onramp", "offramp"],
});

const page = (active: "swap" | "activity" | "send", disabled = false): string =>
  renderToStaticMarkup(
    <main className="launch-screen launch-screen--full">
      <div className="widget-bar">
        <WidgetTabs baseId="w" tabs={tabs} active={active} onSelect={() => undefined} />
      </div>
      <div className="widget-panel" role="tabpanel">
        <div className="trade-card">
          <p>From</p>
          <button type="button" className="submit-btn" disabled={disabled}>
            Connect wallet
          </button>
        </div>
      </div>
    </main>,
  );

describe.skipIf(!available)("Candidate D shell", () => {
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
    body: string,
    attrs = ' data-look="candidate-d"',
  ): Promise<import("playwright").Page> => {
    const context = await browser.newContext({ viewport: { width, height: 500 } });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html${attrs}><head><style>${css}</style></head>` +
        `<body style="margin:0">${body}</body></html>`,
    );
    return tab;
  };

  it.each(
    [440, 360, 288].flatMap((width) =>
      (["dim", "light"] as const).flatMap((theme) =>
        (["swap", "activity", "send"] as const).map((active) => ({ width, theme, active })),
      ),
    ),
  )("fits and sits on the frame at $width px ($theme, $active)", async (view) => {
    const theme = view.theme === "dim" ? "" : ` data-theme="${view.theme}"`;
    const tab = await open(view.width, page(view.active), ` data-look="candidate-d"${theme}`);
    const result = await tab.evaluate(() => {
      const box = (element: Element) => element.getBoundingClientRect();
      const bar = document.querySelector(".widget-tabs") as HTMLElement;
      const frame = document.querySelector(".launch-screen > .widget-panel") as HTMLElement;
      const all = Array.from(bar.querySelectorAll<HTMLElement>("[role=tab]"));
      const chosen = all.find((t) => t.getAttribute("aria-selected") === "true") as HTMLElement;
      const strips = all
        .filter((t) => t !== chosen)
        .map((t) => {
          const r = box(t);
          const x = r.left + r.width / 2;
          // 43 px above the tab's bottom edge, and 1 px above it.
          return [r.bottom - 43, r.bottom - 1].every((y) => document.elementFromPoint(x, y) === t);
        });
      const cta = document.querySelector(".submit-btn") as HTMLElement;
      // The label's own box inside the tab's content box (scrollWidth would
      // count the chosen tab's corners, which sit outside it on purpose).
      const clipped = all.filter((t) => {
        const label = document.createRange();
        label.selectNodeContents(t.firstChild as Node);
        const text = label.getBoundingClientRect();
        const r = box(t);
        const style = getComputedStyle(t);
        return (
          text.left < r.left + parseFloat(style.paddingLeft) - 0.5 ||
          text.right > r.right - parseFloat(style.paddingRight) + 0.5
        );
      });
      return {
        clipped: clipped.map((t) => t.textContent),
        barOverflow: bar.scrollWidth - bar.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
        bar: { left: box(bar).left, right: box(bar).right, bottom: box(bar).bottom },
        frame: { left: box(frame).left, right: box(frame).right, top: box(frame).top },
        chosenBottom: box(chosen).bottom,
        strips,
        cta: { height: box(cta).height, background: getComputedStyle(cta).backgroundColor },
        minFont: Math.min(...all.map((t) => parseFloat(getComputedStyle(t).fontSize))),
      };
    });
    expect(result.clipped).toEqual([]);
    expect(result.barOverflow).toBeLessThanOrEqual(0);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
    expect(result.minFont).toBeGreaterThanOrEqual(11);
    expect(result.bar.left).toBeCloseTo(result.frame.left, 0);
    expect(result.bar.right).toBeCloseTo(result.frame.right, 0);
    // The chosen tab covers the frame's 1 px top border.
    expect(result.chosenBottom).toBeCloseTo(result.frame.top + 1, 0);
    expect(result.strips.every(Boolean)).toBe(true);
    expect(result.cta.height).toBeGreaterThanOrEqual(44);
    expect(result.cta.background).toBe(
      view.theme === "light" ? "rgb(196, 98, 28)" : "rgb(255, 205, 156)",
    );
  });

  it("keeps a disabled main action off coral, at full opacity", async () => {
    const tab = await open(440, page("swap", true));
    const cta = await tab.evaluate(() => {
      const style = getComputedStyle(document.querySelector(".submit-btn") as HTMLElement);
      return { background: style.backgroundColor, opacity: style.opacity };
    });
    expect(cta.opacity).toBe("1");
    expect(cta.background).not.toBe("rgb(255, 205, 156)");
  });

  it("leaves the markup classic without data-look", async () => {
    const tab = await open(440, page("swap"), "");
    const styles = await tab.evaluate(() => {
      const chosen = document.querySelector("[role=tab][aria-selected=true]") as HTMLElement;
      const frame = document.querySelector(".launch-screen > .widget-panel") as HTMLElement;
      const cta = document.querySelector(".submit-btn") as HTMLElement;
      return {
        tabRadius: getComputedStyle(chosen).borderTopLeftRadius,
        tabFont: getComputedStyle(chosen).fontSize,
        frameBorder: getComputedStyle(frame).borderTopWidth,
        cta: getComputedStyle(cta).backgroundColor,
      };
    });
    // Classic: no tab on a frame, the panel has no frame, and the action is
    // the classic gradient (no solid coral).
    expect(styles.tabRadius).not.toBe("8px 8px 0px 0px");
    expect(styles.tabFont).not.toBe("12px");
    expect(styles.frameBorder).toBe("0px");
    expect(styles.cta).not.toBe("rgb(255, 205, 156)");
  });
});
