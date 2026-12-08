/**
 * The Candidate D proof choice at 440 and 360 px (Playwright Chromium, the
 * shipped stylesheet): with an (i) after each label, every segment's label
 * and note fit inside the segment, and the row fits the section.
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

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { ProofChoiceRow } from "./CredentialProofPanel.js";
import { parseCredentialProofSettings } from "./settings.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the Candidate D choice suite");
}

const settings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [4, 9],
    jurisdictionIds: [1, 0],
    panelStyle: "candidate-d",
  },
  { staging: true },
);

const markup = renderToStaticMarkup(
  <div className="widget-panel">
    <section className="credential-proof" aria-label="Credential proof" data-style="candidate-d">
      <ProofChoiceRow
        settings={settings}
        choice={{ proofType: 4, jurisdictionId: 1 }}
        disabled={false}
        onChange={() => undefined}
        tips
      />
    </section>
  </div>,
);

describe.skipIf(!available)("Candidate D proof choice", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it.each([
    { width: 440, panel: 400 },
    { width: 360, panel: 320 },
  ])("fits each label and its (i) at $width px", async (view) => {
    const context = await browser.newContext({ viewport: { width: view.width, height: 600 } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:20px"><div style="width:${String(view.panel)}px">${markup}</div></body></html>`,
    );
    const result = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>(".credential-proof-choice");
      const section = document.querySelector<HTMLElement>(".credential-proof");
      if (row === null || section === null) throw new Error("choice not rendered");
      const segments = Array.from(
        document.querySelectorAll<HTMLElement>(".credential-proof-segment"),
        (segment) => {
          const box = segment.getBoundingClientRect();
          const info = segment.querySelector(".credential-info")?.getBoundingClientRect();
          return {
            overflow: segment.scrollWidth - segment.clientWidth,
            infoInside: info !== undefined && info.left >= box.left && info.right <= box.right,
          };
        },
      );
      return {
        segments,
        rowInside: row.getBoundingClientRect().right <= section.getBoundingClientRect().right,
      };
    });
    expect(result.segments).toHaveLength(2);
    for (const segment of result.segments) {
      expect(segment.overflow).toBeLessThanOrEqual(0);
      expect(segment.infoInside).toBe(true);
    }
    expect(result.rowInside).toBe(true);
    await context.close();
  });
});
