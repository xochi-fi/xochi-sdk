/**
 * The Candidate D swap card in Playwright Chromium with the shipped
 * stylesheet, on the real SwapPanel's form (`candidate-d-swap-dom.json`, kept
 * current by candidateDSwapDom.test.tsx) inside the look's frame, at 440 and
 * 360 px and a 360 px widget at 125 % (288 CSS px), dim and light, in every
 * captured state (disconnected, quoted, over the balance, under the minimum,
 * Transfer possible):
 *   - nothing scrolls sideways; the settlement labels fit their segments; a
 *     token's symbol is never cut (its network may be);
 *   - every control in the form takes a 44 px tap down its centre and across
 *     its middle, and no control's tap reaches another control;
 *   - text is 11 px or more; each note shows its icon beside its words.
 * Classic is held unchanged by candidateDShell.browser.test.tsx (computed
 * styles with and without the look's sheets, swap.css included).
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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D swap suite");
}

const FORMS = JSON.parse(
  readFileSync(resolve(SRC, "test/fixtures/candidate-d-swap-dom.json"), "utf8"),
) as Record<string, string>;
const STATES = ["disconnected", "quoted", "exceeds", "limits", "transfer"] as const;

/** The controls the card draws, plus the classic ones it keeps (How it works). */
const CONTROLS = [
  ".cd-segment",
  "button.cd-wallet",
  ".cd-recipient",
  "button.cd-token",
  ".cd-chip",
  ".cd-note--transfer",
  ".swap-btn",
  ".info-btn, .header-actions button",
].join(", ");

describe.skipIf(!available)("Candidate D swap card", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  const open = async (width: number, theme: "dim" | "light", form: string) => {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    const attr = theme === "dim" ? "" : ` data-theme="${theme}"`;
    await tab.setContent(
      `<!doctype html><html data-look="candidate-d"${attr}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full">` +
        `<div class="widget-panel" role="tabpanel"><div class="trade-card">` +
        `<div class="trade-card__body">${form}</div></div></div></main></body></html>`,
    );
    return { tab, context };
  };

  it("has every state captured", () => {
    expect(Object.keys(FORMS).sort()).toEqual([...STATES].sort());
  });

  it.each(
    STATES.flatMap((state) =>
      [440, 360, 288].flatMap((width) =>
        (["dim", "light"] as const).map((theme) => ({ state, width, theme })),
      ),
    ),
  )("fits and takes 44 px taps ($state, $width px, $theme)", async ({ state, width, theme }) => {
    const { tab, context } = await open(width, theme, FORMS[state] ?? "");
    const result = await tab.evaluate((selector) => {
      const box = (element: Element) => element.getBoundingClientRect();
      const hits = (element: Element, x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && (hit === element || element.contains(hit));
      };
      const controls = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
        (element) => box(element).width > 0,
      );
      const short: string[] = [];
      for (const control of controls) {
        const r = box(control);
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const name = `${control.className} ${control.textContent?.trim() ?? ""}`;
        // 44 px down the centre and across the middle: 21 px each way (hit
        // testing snaps to whole pixels, so the strip's last half pixel is not
        // probed).
        const down = [-21, -15, -8, 0, 8, 15, 21].every((d) => hits(control, cx, cy + d));
        const across = [-21, -11, 0, 11, 21].every((d) => hits(control, cx + d, cy));
        if (!down || !across) short.push(`${name} down=${down} across=${across}`);
      }
      const clipped = Array.from(
        document.querySelectorAll<HTMLElement>(
          ".cd-segment > span:not(.sr-only), .cd-token__symbol",
        ),
      )
        .filter((element) => element.scrollWidth > element.clientWidth + 0.5)
        .map((element) => element.textContent);
      const segmentsOut = Array.from(document.querySelectorAll<HTMLElement>(".cd-segment")).filter(
        (segment) => segment.scrollWidth > segment.clientWidth + 0.5,
      ).length;
      const small = Array.from(
        document.querySelectorAll<HTMLElement>(".cd-field *, .cd-segments *, .trust-order-row *"),
      )
        .filter((element) => element.closest(".sr-only") === null)
        .filter((element) =>
          Array.from(element.childNodes).some((n) => n.nodeType === 3 && n.textContent?.trim()),
        )
        .filter((element) => parseFloat(getComputedStyle(element).fontSize) < 11)
        .map((element) => element.className);
      const notes = Array.from(document.querySelectorAll<HTMLElement>(".cd-note")).map(
        (note) => note.querySelector("svg") !== null && (note.textContent ?? "").trim().length > 0,
      );
      return {
        count: controls.length,
        short,
        clipped,
        segmentsOut,
        small,
        notes,
        pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    }, CONTROLS);
    await context.close();
    expect(result.count).toBeGreaterThan(6);
    expect(result.short).toEqual([]);
    expect(result.clipped).toEqual([]);
    expect(result.segmentsOut).toBe(0);
    expect(result.small).toEqual([]);
    expect(result.notes).toEqual(result.notes.map(() => true));
    if (state !== "disconnected") expect(result.notes.length).toBeGreaterThan(0);
    expect(result.pageOverflow).toBeLessThanOrEqual(0);
  });

  it("puts the warning notes in words beside their icon, not colour alone", async () => {
    const { tab, context } = await open(440, "dim", FORMS.exceeds ?? "");
    const note = await tab.evaluate(() => {
      const element = document.querySelector(".cd-note--warn") as HTMLElement;
      return {
        text: element.textContent,
        icon: element.querySelector("svg")?.getBoundingClientRect().width ?? 0,
      };
    });
    await context.close();
    expect(note.text).toBe("Exceeds balance");
    expect(note.icon).toBeGreaterThanOrEqual(12);
  });
});
