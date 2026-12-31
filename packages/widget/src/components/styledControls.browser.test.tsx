/**
 * The high-fee review card in Playwright Chromium with
 * the shipped stylesheet, Candidate D and classic, dark and light: every
 * button carries the theme's own surface and ink, never the
 * browser's default white control.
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
import { HighFeeReviewCard } from "../pages/trade/HighFeeReviewCard.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the styled controls suite");
}

type CardProps = Parameters<typeof HighFeeReviewCard>[0];
const card = (look: string | null) =>
  renderToStaticMarkup(
    <HighFeeReviewCard
      candidateD={look !== null}
      highFeeReview={{ needsSignIn: true } as CardProps["highFeeReview"]}
      reviewedTerms={{
        pay: "1.2 USDC",
        feeUsd: "$0.01",
        receive: "1.1869 USDC",
        minimum: "1.1809 USDC",
        receiveField: "1.1869",
      }}
      acknowledge={() => {}}
      signIn={() => Promise.resolve(true)}
      loading={false}
      dismiss={() => {}}
    />,
  );

const LOOKS = [
  { look: "candidate-d", theme: "dim" },
  { look: "candidate-d", theme: "light" },
  { look: null, theme: "dim" },
  { look: null, theme: "light" },
] as const;

describe.skipIf(!available)("high-fee card controls", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(LOOKS)("use theme surfaces ($look, $theme)", async ({ look, theme }) => {
    const tab = await browser.newPage({ viewport: { width: 440, height: 800 } });
    const names = ["Sign in to review high fees", "Not now"];
    const attrs = `${look ? ` data-look="${look}"` : ""}${theme === "light" ? ' data-theme="light"' : ""}`;
    await tab.setContent(
      `<!doctype html><html${attrs}><head><style>${css}</style></head>` +
        `<body style="margin:0"><main style="width:420px">${card(look)}</main></body></html>`,
    );
    const controls = await tab.evaluate(() =>
      [...document.querySelectorAll("main button, main input")].map((element) => {
        const style = getComputedStyle(element);
        return {
          name: element.textContent || element.getAttribute("aria-label"),
          background: style.backgroundColor,
          image: style.backgroundImage,
          color: style.color,
          border: style.borderTopStyle,
        };
      }),
    );
    await tab.close();
    expect(controls.map((control) => control.name)).toEqual(look ? names.reverse() : names);
    const userAgentFace = ["rgb(239, 239, 239)", "rgb(255, 255, 255)"];
    for (const control of controls) {
      expect(
        userAgentFace.includes(control.background) && control.image === "none",
        `${control.name} keeps the browser's default face`,
      ).toBe(false);
    }
  });

  it.each(["candidate-d", null])(
    "gives the high-fee card one centred primary (%s)",
    async (look) => {
      const tab = await browser.newPage({ viewport: { width: 440, height: 800 } });
      await tab.setContent(
        `<!doctype html><html${look ? ` data-look="${look}"` : ""}><head><style>${css}</style></head>` +
          `<body style="margin:0"><main style="width:420px">${card(look)}</main></body></html>`,
      );
      const layout = await tab.evaluate(() => {
        const box = (element: Element) => element.getBoundingClientRect();
        const card = document.querySelector(".decline-guidance")!;
        const style = getComputedStyle(card);
        const inner = {
          left: box(card).left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth),
          right:
            box(card).right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth),
        };
        return {
          primaries: document.querySelectorAll(".decline-guidance .btn--primary").length,
          actions: [...document.querySelectorAll(".decline-guidance button")].map((button) => ({
            left: Math.round(box(button).left - inner.left),
            right: Math.round(inner.right - box(button).right),
            top: Math.round(box(button).top - box(card).top),
            height: box(button).height,
            justify: getComputedStyle(button).justifyContent,
          })),
        };
      });
      await tab.close();
      expect(layout.primaries).toBe(1);
      const [first, second] = layout.actions;
      for (const action of layout.actions) {
        expect(action.justify).toBe("center");
        expect(action.height).toBeGreaterThanOrEqual(44);
      }
      expect([first?.left, second?.right]).toEqual([0, 0]);
      // Candidate D: side by side, the primary the wider. Classic: each the full width.
      expect(first?.top === second?.top).toBe(look !== null);
      if (look) expect(second?.left).toBeLessThan(first?.right ?? 0);
      else expect([first?.right, second?.left]).toEqual([0, 0]);
    },
  );
});
