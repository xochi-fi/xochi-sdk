/**
 * The credential section's touch hit areas in a real browser (Playwright
 * Chromium, the shipped stylesheet): the 44 px strips that small text actions
 * get on touch and at 360 px must not reach a neighbouring control. The
 * confirm step is the tight one: Not now sits right under Send proof.
 *
 * `npm run test:browser`; needs Playwright's Chromium (`npx playwright install
 * chromium`). Skips locally without it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CredentialRefusalAlert } from "./CredentialProofPanel.js";
import { CredentialSubmitNotice } from "./CredentialSubmitNotice.js";
import { submitNotice } from "./disclosure.js";
import { TEST_CREDENTIAL_ATTRIBUTE } from "./request.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** `index.css` with its `@import`s inlined (fonts and images fall back). */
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
  throw new Error("Playwright's Chromium is missing; CI must run the hit-area suite");
}

const notice = submitNotice({
  network: "Base Sepolia",
  testnet: true,
  jurisdictionId: 0,
  proofTimestamp: 1_800_000_000,
  sendBy: 1_800_002_400,
  formatTime: () => "1:08 AM",
  credential: {
    providerId: 1n,
    submitter: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
    credentialType: 1,
    credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
  },
});

/** The confirm step in each look (Candidate D opens its reveal list). */
const markups = {
  classic: renderToStaticMarkup(
    <section className="credential-proof" aria-label="Credential proof">
      <CredentialSubmitNotice
        notice={notice}
        onConfirm={() => undefined}
        onDecline={() => undefined}
      />
    </section>,
  ),
  "candidate-d": renderToStaticMarkup(
    <section className="credential-proof" aria-label="Credential proof" data-style="candidate-d">
      <CredentialSubmitNotice
        notice={notice}
        onConfirm={() => undefined}
        onDecline={() => undefined}
        revealOpen
      />
    </section>,
  ),
};

describe.skipIf(!available)("confirm step hit areas", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  // 360 px viewport (320 px panel: the container query), and touch at 440 px.
  it.each(
    (["classic", "candidate-d"] as const).flatMap((look) =>
      [
        { name: "360 px, mouse", width: 360, panel: 320, touch: false },
        { name: "360 px, touch", width: 360, panel: 320, touch: true },
        { name: "440 px, touch", width: 440, panel: 400, touch: true },
      ].map((view) => ({ ...view, look, name: `${look}, ${view.name}` })),
    ),
  )("never lets Not now's strip take a tap on Send proof ($name)", async (view) => {
    const context = await browser.newContext({
      viewport: { width: view.width, height: 800 },
      hasTouch: view.touch,
      isMobile: view.touch,
    });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html${view.look === "candidate-d" ? ' data-look="candidate-d"' : ""}><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:20px"><div style="width:${String(view.panel)}px">${markups[view.look]}</div></body></html>`,
    );
    const result = await page.evaluate(() => {
      const send = document.querySelector<HTMLElement>(".credential-proof-send");
      const later = document.querySelector<HTMLElement>(".credential-proof-link");
      if (send === null || later === null) throw new Error("confirm step not rendered");
      const box = send.getBoundingClientRect();
      const misses: string[] = [];
      // Every 2 px across Send proof's box, inset 1 px from its sub-pixel edges.
      for (let y = Math.ceil(box.top) + 1; y < box.bottom - 1; y += 2) {
        for (let x = Math.ceil(box.left) + 1; x < box.right - 1; x += 8) {
          const hit = document.elementFromPoint(x, y);
          if (hit === null || !send.contains(hit)) {
            misses.push(`${String(x)},${String(y)}: ${hit?.className ?? "null"}`);
          }
        }
      }
      // Not now's own strip still works just above and below its text.
      const own = later.getBoundingClientRect();
      const cx = own.left + own.width / 2;
      const strip = [own.top - 8, own.bottom + 8].map((y) => {
        const hit = document.elementFromPoint(cx, y);
        return hit !== null && later.contains(hit);
      });
      const coarse = matchMedia("(pointer: coarse)").matches;
      return { misses, strip, coarse };
    });
    expect(result.coarse).toBe(view.touch);
    expect(result.misses).toEqual([]);
    expect(result.strip).toEqual([true, true]);
    await context.close();
  });

  // A refusal's Details: a small line, a 44 px tap (classic and Candidate D).
  it.each(["classic", "candidate-d"] as const)(
    "gives a refusal's Details a 44 px tap that does not grow its line (%s)",
    async (look) => {
      const context = await browser.newContext({ viewport: { width: 440, height: 600 } });
      const page = await context.newPage();
      const alert = renderToStaticMarkup(
        <section
          className="credential-proof"
          aria-label="Credential proof"
          data-style={look === "candidate-d" ? "candidate-d" : undefined}
        >
          <CredentialRefusalAlert
            notice={{
              message: "Too many new credentials from your network today; try again after 8:31 PM.",
              detail: "Daily limit · RATE_LIMITED_IP_DAILY_NEW_HOLDER · HTTP 429",
              tone: "wait",
              retry: "after 8:31 PM",
            }}
          />
        </section>,
      );
      await page.setContent(
        `<!doctype html><html${look === "candidate-d" ? ' data-look="candidate-d"' : ""}><head><style>${css}</style></head>` +
          `<body style="margin:0;padding:40px 20px"><div style="width:400px">${alert}</div></body></html>`,
      );
      const result = await page.evaluate(() => {
        const summary = document.querySelector<HTMLElement>(".credential-proof-detail summary");
        if (summary === null) throw new Error("no Details");
        const box = summary.getBoundingClientRect();
        const cx = box.left + box.width / 2;
        const cy = box.top + box.height / 2;
        const hits = [cy - 21, cy, cy + 21].map((y) => {
          const hit = document.elementFromPoint(cx, y);
          return hit !== null && summary.contains(hit);
        });
        return { hits, height: box.height, raw: document.body.textContent ?? "" };
      });
      expect(result.hits).toEqual([true, true, true]);
      expect(result.height).toBeLessThan(24);
      // Closed, the line shows no code.
      expect(await page.locator(".credential-proof-detail").isVisible()).toBe(true);
      expect(
        await page
          .locator(".credential-proof-refusal-box")
          .evaluate((el) => (el as HTMLElement).innerText),
      ).not.toContain("RATE_LIMITED");
      if (process.env.CREDENTIAL_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.CREDENTIAL_SCREENSHOTS}/refusal-details-${look}.png`,
        });
      await context.close();
    },
  );
});
