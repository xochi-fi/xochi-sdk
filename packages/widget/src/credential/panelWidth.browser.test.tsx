/**
 * The credential section's width inside the hosted panel (Playwright Chromium,
 * the shipped stylesheet). `.widget-panel` is a flex column that centres its
 * children, and `.credential-proof` is an inline-size container, so without
 * its own stretch it shrinks to its padding (26 px) and every line wraps word
 * by word. It must fill the panel.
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
  throw new Error("Playwright's Chromium is missing; CI must run the panel-width suite");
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

const markup = renderToStaticMarkup(
  <div className="widget-panel">
    <section className="credential-proof" aria-label="Credential proof">
      <div className="section-header">
        <div className="section-title">Credential</div>
      </div>
      <CredentialSubmitNotice
        notice={notice}
        onConfirm={() => undefined}
        onDecline={() => undefined}
      />
    </section>
  </div>,
);

describe.skipIf(!available)("credential section in the widget panel", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  // The hosted shell's panel at a 440 px and a 360 px viewport.
  it.each([
    { width: 440, panel: 400 },
    { width: 360, panel: 320 },
  ])("fills the panel at $width px", async (view) => {
    const context = await browser.newContext({ viewport: { width: view.width, height: 800 } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:20px"><div style="width:${String(view.panel)}px">${markup}</div></body></html>`,
    );
    const widths = await page.evaluate(() => {
      const panel = document.querySelector<HTMLElement>(".widget-panel");
      const section = document.querySelector<HTMLElement>(".credential-proof");
      if (panel === null || section === null) throw new Error("panel not rendered");
      return {
        panel: panel.getBoundingClientRect().width,
        section: section.getBoundingClientRect().width,
      };
    });
    expect(widths.panel).toBe(view.panel);
    expect(widths.section).toBe(view.panel);
    await context.close();
  });
});
