/**
 * The Trust row's widest states beside the order type (Playwright Chromium,
 * the shipped stylesheet): at 440 and 360 px the key ("Trust:", owner rule),
 * the tier, the time left while expiring and the testnet tag fit on one line
 * next to `Market`, the signers' marks giving way (the picker names every
 * signer); zoomed to 125 % the key gives way too. Nothing clips or overlaps.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { parseCredentialProofSettings } from "./settings.js";
import { TrustRowButton } from "./TrustRow.js";
import { pickTrust, trustRowView, type UnlocksScope } from "./trustRowState.js";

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

const settings = parseCredentialProofSettings({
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
});

const NOW = 1_800_000_000;
/**
 * Layout only: a scope naming these readings (a 0x09 on EU rules), so the
 * tier renders and the widest words are measured.
 */
const SCOPE: UnlocksScope = { proofType: 9, jurisdictionId: 0 };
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
  scope: SCOPE,
  offer: "two",
  saving: null,
});

/** A row's markup beside Market, for a view. */
const rowMarkup = (rowView: typeof view) =>
  renderToStaticMarkup(
    <div className="trust-order-row" role="group" aria-label="Order">
      <span className="trust-order-row__type">Market</span>
      <span className="trust-row-wrap" data-marks={rowView.badges.length}>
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
  tier: { tier: "Institutional", fee: null },
  scope: SCOPE,
  offer: "two",
  saving: null,
});

const proveRate = trustRowView({
  pick: { kind: "none" },
  record: null,
  providers: settings.providers,
  tier: { tier: "Verified", fee: "0.125%" },
  scope: SCOPE,
  offer: "two",
  saving: { fromBps: 22, toBps: 12.5, diffBps: 9.5 },
});

const CASES = [
  { name: "the widest expiring row", rowView: view, keeps: ".trust-row__left" },
  { name: "its tier", rowView: view, keeps: ".trust-row__word" },
  { name: "the longest tier, valid", rowView: validWidest, keeps: ".trust-row__word" },
  { name: "Prove with a rate", rowView: proveRate, keeps: ".trust-row__rate" },
];

/** Where each part of the row sits, and what a tap at each mark's edges lands on. */
async function measure(page: Page, kept: string) {
  return page.evaluate((keeps) => {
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
    const wrap = rect(".trust-row-wrap");
    // Each shown mark: a tap 21 px either side of its centre, and 21 px above
    // and below, lands on that mark and no other.
    const marks = Array.from(document.querySelectorAll<HTMLElement>(".trust-mark"))
      .filter((mark) => mark.getBoundingClientRect().width > 0)
      .map((mark) => {
        const r = mark.getBoundingClientRect();
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        return [
          [x - 21, y],
          [x + 21, y],
          [x, y - 21],
          [x, y + 21],
        ].every(([px, py]) => {
          const hit = document.elementFromPoint(px ?? 0, py ?? 0);
          return hit !== null && (hit === mark || mark.contains(hit));
        });
      });
    return {
      row: rect(".trust-order-row"),
      market: rect(".trust-order-row__type"),
      button: rect(".trust-row"),
      wrap: { ...wrap, scroll: document.querySelector(".trust-row-wrap")?.scrollWidth ?? 0 },
      kept: rect(keeps),
      testnet:
        document.querySelector(".trust-row__testnet") === null ? null : rect(".trust-row__testnet"),
      key: rect(".trust-row__key").shown,
      marks,
    };
  }, kept);
}

describe.skipIf(!available)("Trust row, widest states", () => {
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
    expect(view.left).toBe("1h");
  });

  // The swap card's content width at a 360 and a 440 px widget, and a 360 px
  // widget at 125 % (288 CSS px, 228 px of card).
  it.each(
    [
      // The key ("Trust:") stays at 440 (owner rule): the marks give way.
      { width: 440, content: 380, marks: false },
      { width: 360, content: 300, marks: false },
      { width: 288, content: 228, marks: false },
    ].flatMap((size) => CASES.map((rowCase) => ({ ...size, ...rowCase }))),
  )(
    "fits $name beside Market at $content px",
    async ({ width, content, marks, rowView, keeps, name }) => {
      const page = await browser.newPage({ viewport: { width, height: 300 } });
      await page.setContent(
        `<!doctype html><html data-look="candidate-d"><head><style>${css}</style></head>` +
          `<body style="margin:0;padding:30px"><div style="width:${String(content)}px">${rowMarkup(rowView)}</div></body></html>`,
      );
      const box = await measure(page, keeps);
      expect(box.button.height).toBe(32);
      expect(box.button.scroll).toBeLessThanOrEqual(box.button.client);
      expect(box.wrap.right).toBeLessThanOrEqual(box.row.right + 0.5);
      expect(box.wrap.left).toBeGreaterThanOrEqual(box.market.right);
      // What the row is for stays whole: the tier, the time left, the rate.
      expect(box.kept.shown).toBe(true);
      // Whole, but for the longest tier name zoomed to 125 %, which may take an
      // ellipsis (its accessible name keeps it whole).
      if (!(content === 228 && name === "the longest tier, valid"))
        expect(box.kept.scroll).toBeLessThanOrEqual(box.kept.client);
      expect(box.kept.right).toBeLessThanOrEqual(box.button.right);
      // "Trust:" stays beside the seal on the card (owner rule); only zoomed
      // to 125 % does it give way.
      expect(box.key).toBe(content > 228);
      // The testnet tag stays at every width.
      if (rowView.badges.length > 0) expect(box.testnet?.shown).toBe(true);
      if (rowView.badges.length > 0)
        expect(box.testnet?.right).toBeLessThanOrEqual(box.row.right + 0.5);
      // The marks show where they fit, each its own 44 px of taps.
      expect(box.marks.length).toBe(marks ? rowView.badges.length : 0);
      expect(box.marks.every(Boolean)).toBe(true);
      await page.close();
    },
  );
});
