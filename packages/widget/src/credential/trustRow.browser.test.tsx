/**
 * The Trust row's widest state beside the order type (Playwright Chromium,
 * the shipped stylesheet): three signers' marks, the test tag and the time
 * left while expiring must fit on one 32 px line next to `Market` at 360 and
 * 440 px, without clipping or overlap.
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
import { parseCredentialProofSettings } from "./settings.js";
import { TrustRowButton } from "./TrustRow.js";
import { pickTrust, trustRowView } from "./trustRowState.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the Trust row suite");
}

const settings = parseCredentialProofSettings(
  {
    live: true,
    chainId: 84532,
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example.test/",
    deployment: DEPLOYMENT,
    proofTypes: [9],
    providerNames: {
      "84532": {
        "1": { catalog: "human-passport", testSigner: true },
        "2": { catalog: "zkpassport", testSigner: true },
        "3": { catalog: "world-id", testSigner: true },
      },
    },
  },
  { staging: true },
);

const NOW = 1_800_000_000;
const view = trustRowView({
  pick: pickTrust(
    [
      {
        proofType: 9,
        jurisdictionId: 0,
        status: {
          state: "valid",
          recordedAt: NOW - 3600,
          expiresAt: NOW + 3600 + 12 * 60,
          publicInputsHash: `0x${"ab".repeat(32)}`,
          proofHash: `0x${"ab".repeat(32)}`,
          renewDue: true,
        },
        checkedAt: NOW,
        checkedAtMs: 1_000,
        failed: false,
      },
    ],
    1_000,
    60_000,
  ),
  record: { proofType: 9, txHash: `0x${"cd".repeat(32)}`, signers: [1n, 2n, 3n], thresholdM: 2 },
  providers: settings.providers,
  tier: { tier: "Verified", fee: null },
  offer: "two",
  saving: null,
  network: "Base Sepolia",
});

const markup = renderToStaticMarkup(
  <div className="trust-order-row" role="group" aria-label="Order">
    <span className="trust-order-row__type">Market</span>
    <span className="trust-row-wrap">
      <TrustRowButton view={view} onOpen={() => undefined} />
    </span>
  </div>,
);

describe.skipIf(!available)("Trust row, widest state", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("is the expiring row with three marks and the test tag", () => {
    expect(view.state).toBe("expiring");
    expect(view.badges).toHaveLength(3);
  });

  // The swap card's content width at a 360 and a 440 px widget.
  it.each([
    { width: 360, content: 300 },
    { width: 440, content: 380 },
  ])("fits beside Market at $width px", async ({ width, content }) => {
    const page = await browser.newPage({ viewport: { width, height: 300 } });
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:30px"><div style="width:${String(content)}px">${markup}</div></body></html>`,
    );
    const box = await page.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (element === null) throw new Error(`no ${selector}`);
        return {
          ...element.getBoundingClientRect().toJSON(),
          scroll: element.scrollWidth,
          client: element.clientWidth,
        };
      };
      return {
        row: rect(".trust-order-row"),
        market: rect(".trust-order-row__type"),
        button: rect(".trust-row"),
        left: rect(".trust-row__left"),
        word: rect(".trust-row__word"),
      };
    });
    expect(box.button.height).toBe(32);
    // The tier is whole: the ellipsis is for the narrowest step only.
    expect(box.word.scroll).toBeLessThanOrEqual(box.word.client);
    expect(box.button.scroll).toBeLessThanOrEqual(box.button.client);
    expect(box.button.right).toBeLessThanOrEqual(box.row.right + 0.5);
    expect(box.button.left).toBeGreaterThanOrEqual(box.market.right);
    expect(box.left.right).toBeLessThanOrEqual(box.button.right);
    await page.close();
  });
});

/** A row's markup beside Market, for a view. */
const rowMarkup = (rowView: typeof view) =>
  renderToStaticMarkup(
    <div className="trust-order-row" role="group" aria-label="Order">
      <span className="trust-order-row__type">Market</span>
      <span className="trust-row-wrap">
        <TrustRowButton view={rowView} onOpen={() => undefined} />
      </span>
    </div>,
  );

const validWidest = trustRowView({
  pick: pickTrust(
    [
      {
        proofType: 9,
        jurisdictionId: 0,
        status: {
          state: "valid",
          recordedAt: NOW - 3600,
          expiresAt: NOW + 20 * 3600,
          publicInputsHash: `0x${"ab".repeat(32)}`,
          proofHash: `0x${"ab".repeat(32)}`,
          renewDue: false,
        },
        checkedAt: NOW,
        checkedAtMs: 1_000,
        failed: false,
      },
    ],
    1_000,
    60_000,
  ),
  record: { proofType: 9, txHash: `0x${"cd".repeat(32)}`, signers: [1n, 2n, 3n], thresholdM: 2 },
  providers: settings.providers,
  tier: { tier: "Verified", fee: null },
  offer: "two",
  saving: null,
  network: "Base Sepolia",
});

const bigSaving = trustRowView({
  pick: { kind: "none" },
  record: null,
  providers: settings.providers,
  tier: { tier: "Verified", fee: "0.15%" },
  offer: "two",
  saving: { fromBps: 22, toBps: 15, diffBps: 7, usd: 12_345.67 },
  network: "Base Sepolia",
});

describe.skipIf(!available)("Trust row, zoomed to 125 %", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  // A 360 px widget at 125 % is 288 CSS px; its swap card leaves 228 px.
  it.each([
    { name: "the widest valid row", rowView: validWidest, keeps: ".trust-row__more" },
    { name: "Prove to save $12,345.67", rowView: bigSaving, keeps: ".trust-row__save" },
    { name: "the widest expiring row", rowView: view, keeps: ".trust-row__left" },
  ])("keeps $name on one line inside the row", async ({ rowView, keeps }) => {
    const page = await browser.newPage({ viewport: { width: 288, height: 300 } });
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:30px"><div style="width:228px">${rowMarkup(rowView)}</div></body></html>`,
    );
    const box = await page.evaluate((kept) => {
      const rect = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (element === null) throw new Error(`no ${selector}`);
        return {
          ...element.getBoundingClientRect().toJSON(),
          scroll: element.scrollWidth,
          client: element.clientWidth,
          shown: getComputedStyle(element).display !== "none",
        };
      };
      return {
        row: rect(".trust-order-row"),
        market: rect(".trust-order-row__type"),
        button: rect(".trust-row"),
        kept: rect(kept),
      };
    }, keeps);
    expect(box.button.height).toBe(32);
    expect(box.button.scroll).toBeLessThanOrEqual(box.button.client);
    expect(box.button.right).toBeLessThanOrEqual(box.row.right + 0.5);
    expect(box.button.left).toBeGreaterThanOrEqual(box.market.right);
    // What the row is for stays whole: the count, the saving, the time left.
    expect(box.kept.shown).toBe(true);
    expect(box.kept.right).toBeLessThanOrEqual(box.button.right);
    await page.close();
  });
});
