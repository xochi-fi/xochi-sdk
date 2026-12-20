/**
 * The Report a bug sheet (item 531) in Playwright Chromium with the shipped
 * stylesheet, Candidate D and classic, dark and light: with three failures to
 * choose from it fits a 375 x 528 frame (the host's idle phone frame) with
 * its title, close, note and actions on screen and nothing clipped or
 * scrolling sideways; every target is at least 44 px tall; the note and the
 * kind toggle carry the theme's surface, never the browser's white control.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ReportDialog } from "./BugReport.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the bug report sheet suite");
}

const sheet = renderToStaticMarkup(
  <ReportDialog
    choices={[
      { screen: "quote_failed", code: "af0c360eb393b12557b9957940494d8f" },
      { screen: "intent_failed" },
      { screen: "quote_failed", code: "0123456789abcdef0123456789abcdef" },
      { screen: "swap" },
    ]}
    onClose={() => {}}
    onSend={() => {}}
  />,
);

const LOOKS = [
  { look: "candidate-d", theme: "dim" },
  { look: "candidate-d", theme: "light" },
  { look: null, theme: "dim" },
  { look: null, theme: "light" },
] as const;

describe.skipIf(!available)("Report a bug sheet", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(LOOKS)("fits a 375 x 528 frame, themed ($look, $theme)", async ({ look, theme }) => {
    const tab = await browser.newPage({ viewport: { width: 375, height: 528 } });
    const attrs = `${look ? ` data-look="${look}"` : ""}${theme === "light" ? ' data-theme="light"' : ""}`;
    await tab.setContent(
      `<!doctype html><html${attrs}><head><style>${css}</style></head>` +
        `<body style="margin:0">${sheet}</body></html>`,
    );
    const layout = await tab.evaluate(() => {
      // Measure the settled sheet, not its entry animation.
      for (const animation of document.getAnimations()) animation.finish();
      const content = document.querySelector(".bug-report-sheet")!;
      const box = (element: Element) => element.getBoundingClientRect();
      const visible = (element: Element) => {
        const { top, bottom, left, right } = box(element);
        return top >= 0 && left >= 0 && bottom <= innerHeight && right <= innerWidth;
      };
      const pick = (selector: string) => [...content.querySelectorAll(selector)];
      const note = content.querySelector("textarea")!;
      return {
        page: document.documentElement.scrollWidth <= innerWidth,
        clipped: content.scrollHeight > content.clientHeight + 1,
        shown: [
          ".modal-title",
          ".modal-close",
          "textarea",
          ".modal-btn--cancel",
          ".modal-btn--confirm",
        ].map((selector) => [selector, visible(content.querySelector(selector)!)]),
        short: pick(".bug-report-sheet__choice, .type-btn, .modal-btn")
          .filter((element) => box(element).height < 44)
          .map((element) => element.textContent),
        surfaces: [note, ...pick(".type-btn")].map((element) => ({
          name: element.textContent || element.getAttribute("aria-label"),
          background: getComputedStyle(element).backgroundColor,
          image: getComputedStyle(element).backgroundImage,
        })),
        // Left and right insets of each block, against the title's and the actions'.
        insets: [
          ".modal-title",
          ".bug-report-sheet__choices",
          ".bug-report-sheet__kind",
          "textarea",
        ].map((selector) => {
          const inner = box(content.querySelector(selector)!);
          return [
            selector,
            Math.round(inner.left - box(content).left),
            selector === ".modal-title"
              ? Math.round(
                  box(content).right - box(content.querySelector(".modal-btn--confirm")!).right,
                )
              : Math.round(box(content).right - inner.right),
          ];
        }),
        noteFont: parseFloat(getComputedStyle(note).fontSize),
        upper: pick("button").filter((b) => getComputedStyle(b).textTransform === "uppercase")
          .length,
        // The look's own colours, resolved through a probe element.
        tokens: (() => {
          const probe = document.createElement("span");
          probe.style.cssText = "color: var(--cd-t3); background: var(--cd-cta)";
          content.append(probe);
          const style = getComputedStyle(probe);
          const out = { ink: style.color, cta: style.backgroundColor };
          probe.remove();
          return out;
        })(),
        send: getComputedStyle(content.querySelector(".modal-btn--confirm")!).backgroundColor,
        kindInk: pick(".type-btn").map((b) => getComputedStyle(b).color),
        noteBorder: getComputedStyle(note).borderTopStyle,
        noteColor: getComputedStyle(note).color,
      };
    });
    await tab.close();
    expect(layout.page).toBe(true);
    expect(layout.clipped).toBe(false);
    for (const [selector, shown] of layout.shown) expect(shown, `${selector} on screen`).toBe(true);
    expect(layout.short).toEqual([]);
    const [, left, right] = layout.insets[0]!;
    for (const [selector, l, r] of layout.insets.slice(1)) {
      expect([selector, l, r], `${String(selector)} lines up with the title and actions`).toEqual([
        selector,
        left,
        right,
      ]);
    }
    expect(layout.surfaces.map((s) => s.name)).toEqual(["Note", "Bug", "Feedback"]);
    const userAgentFace = ["rgb(239, 239, 239)", "rgb(255, 255, 255)"];
    for (const surface of layout.surfaces) {
      expect(
        userAgentFace.includes(surface.background) && surface.image === "none",
        `${surface.name} keeps the browser's default face`,
      ).toBe(false);
    }
    // iOS Safari zooms the page into a focused field under 16 px.
    expect(layout.noteFont).toBeGreaterThanOrEqual(16);
    if (look === "candidate-d") {
      // The look's sheet buttons: sentence case, Send on the coral action.
      expect(layout.upper).toBe(0);
      expect(layout.send).toBe(layout.tokens.cta);
      expect(layout.kindInk).toEqual([layout.tokens.ink, layout.tokens.ink]);
    }
    expect(layout.noteBorder).toBe("solid");
    expect(layout.noteColor).not.toBe("rgb(0, 0, 0)");
  });
});
