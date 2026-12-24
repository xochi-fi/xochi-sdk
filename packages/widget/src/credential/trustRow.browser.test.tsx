/**
 * The Trust row and the mode caption in the real Candidate D swap-card grid,
 * inside a host frame (Playwright Chromium, the shipped stylesheet). A valid
 * EU proof keeps the visible `Trust:` key at the owner's desktop and phone
 * review sizes, without clipping the row. Beside "Trust: Prove", each mode's
 * caption holds one line on the 440 px card where it fits (Public and
 * Stealth), and otherwise breaks into even lines; Trust ends at the card's
 * right edge (audit P2-7: it floated mid-card).
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Frame } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { parseCredentialProofSettings } from "./settings.js";
import { MODE_META } from "../pages/trade/settlementCopy.js";
import type { SettlementType } from "../types/index.js";
import { TrustRowButton } from "./TrustRow.js";
import { pickTrust, trustRowView, type TrustRowView, type UnlocksScope } from "./trustRowState.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function stylesheet(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/@import\s+"([^"]+)";/g, (_, path: string) => stylesheet(resolve(dirname(file), path)))
    .replace(/url\("([^"]+\.woff2)(?:\?[^"]*)?"\)/g, (_, path: string) => {
      const font = readFileSync(resolve(dirname(file), path)).toString("base64");
      return `url("data:font/woff2;base64,${font}")`;
    });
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
    },
  },
});

const NOW = 1_800_000_000;
/** A 0x09 proof under EU rules, as the real owner review used. */
const SCOPE: UnlocksScope = { proofType: 9, jurisdictionId: 0 };
const view = trustRowView({
  pick: pickTrust(
    [
      {
        proofType: 9,
        jurisdictionId: 0,
        status: {
          state: "valid",
          recordedAt: NOW - 6 * 3600,
          expiresAt: NOW + 18 * 3600,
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
  record: { proofType: 9, txHash: `0x${"cd".repeat(32)}`, signers: [1n, 2n], thresholdM: 2 },
  providers: settings.providers,
  tier: { tier: "Institutional", fee: null },
  scope: SCOPE,
  offer: "two",
  saving: null,
});

/** No proof held: the row offers Prove. */
const prove = trustRowView({
  pick: { kind: "none" },
  record: null,
  providers: settings.providers,
  tier: { tier: null, fee: null },
  scope: null,
  offer: null,
  saving: null,
});

/** The production settlement children and their order inside SwapPanel. */
const card = (trust: TrustRowView, caption: string, metaClass = "type-btn__meta") =>
  renderToStaticMarkup(
    <main className="launch-screen launch-screen--full">
      <div className="widget-panel" role="tabpanel">
        <div className="trade-card">
          <div className="trade-card__body">
            <div className="trade-card__form">
              <div className="trade-settlement">
                <div className="trade-header">
                  <div className="cd-segments" role="radiogroup" aria-label="Settlement privacy">
                    {(["Public", "Stealth", "Shielded"] as const).map((label, index) => (
                      <button
                        key={label}
                        type="button"
                        className="cd-segment"
                        role="radio"
                        aria-checked={index === 0}
                      >
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="trust-order-row" role="group" aria-label="Order">
                  <span className="trust-order-row__type">Market</span>
                  <span className="trust-row-wrap" data-marks={trust.badges.length}>
                    <TrustRowButton view={trust} onOpen={() => undefined} />
                  </span>
                </div>
                <p className={metaClass} role="status">
                  {caption}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </main>,
  );

const SIZES = [
  { name: "1440x760", width: 1440, height: 760, frame: 800 },
  { name: "390x720", width: 390, height: 720, frame: 390 },
  { name: "288x720", width: 288, height: 720, frame: 288 },
] as const;

describe.skipIf(!available)("Trust row in the Candidate D frame", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  const open = async (
    size: (typeof SIZES)[number],
    trust: TrustRowView = view,
    caption: string = MODE_META.public,
    metaClass?: string,
  ): Promise<Frame> => {
    const page = await browser.newPage({
      viewport: { width: size.width, height: size.height },
      reducedMotion: "reduce",
    });
    await page.setContent(
      `<!doctype html><html><head><style>body{margin:0}main{display:flex;justify-content:center}` +
        `iframe{display:block;width:min(100%,${String(size.frame)}px);height:600px;border:0}</style>` +
        `</head><body><main><iframe title="Xochi"></iframe></main></body></html>`,
    );
    const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
    if (frame === undefined) throw new Error("no widget frame");
    await frame.setContent(
      `<!doctype html><html data-look="candidate-d"><head><style>${css}</style></head>` +
        `<body style="margin:0">${card(trust, caption, metaClass)}</body></html>`,
    );
    await frame.evaluate(() => document.fonts.ready.then(() => undefined));
    return frame;
  };

  it.each(SIZES)("keeps the full Trust state visible at $name", async (size) => {
    const frame = await open(size);
    const box = await frame.evaluate(() => {
      const rect = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector);
        if (element === null) throw new Error(`no ${selector}`);
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          width: bounds.width,
          client: element.clientWidth,
          scroll: element.scrollWidth,
          display: getComputedStyle(element).display,
        };
      };
      return {
        card: rect(".trade-card"),
        settlement: rect(".trade-settlement"),
        order: rect(".trust-order-row"),
        caption: rect(".type-btn__meta"),
        row: rect(".trust-row-wrap"),
        key: rect(".trust-row__key"),
        word: rect(".trust-row__word"),
        text: document.querySelector<HTMLElement>(".trust-row")?.innerText ?? "",
      };
    });
    expect(box.card.width).toBeLessThanOrEqual(440);
    // Trust ends at the card's edge, and the caption keeps a share of the
    // line beside it (or, under 300 px, the line under it). A phone frame (400
    // px or less) reads the caption without showing it (phone.css): there the
    // Trust row has the line to itself.
    expect(Math.abs(box.order.right - box.settlement.right)).toBeLessThanOrEqual(0.5);
    if (size.frame <= 400) {
      expect(box.caption.width).toBeLessThanOrEqual(1);
      expect(box.order.left - box.settlement.left).toBeLessThanOrEqual(0.5);
    } else expect(box.caption.width).toBeGreaterThanOrEqual(128);
    expect(box.key.display).not.toBe("none");
    expect(box.word.display).not.toBe("none");
    expect(box.text.replace(/\s+/g, " ")).toContain("Trust: Institutional");
    expect(box.row.scroll).toBeLessThanOrEqual(box.row.client);
    expect(box.row.right).toBeLessThanOrEqual(box.order.right + 0.5);
    await frame.page().close();
  });

  // A Stealth fix ("Try another route") stays on screen on phones, on its own
  // line under the Trust row, never over it.
  it.each(SIZES)("keeps a fix caption clear of the Trust row at $name", async (size) => {
    const frame = await open(
      size,
      prove,
      "Try another route",
      "type-btn__meta type-btn__meta--fix",
    );
    const box = await frame.evaluate(() => {
      const c = document.querySelector<HTMLElement>(".type-btn__meta")!.getBoundingClientRect();
      const t = document.querySelector<HTMLElement>(".trust-order-row")!.getBoundingClientRect();
      return {
        c: { top: c.top, bottom: c.bottom, left: c.left, right: c.right, width: c.width },
        t: { top: t.top, bottom: t.bottom, left: t.left, right: t.right },
      };
    });
    expect(box.c.width).toBeGreaterThan(40);
    const overlap =
      Math.max(0, Math.min(box.c.right, box.t.right) - Math.max(box.c.left, box.t.left)) *
      Math.max(0, Math.min(box.c.bottom, box.t.bottom) - Math.max(box.c.top, box.t.top));
    expect(overlap).toBe(0);
    await frame.page().close();
  });

  const MODES = Object.keys(MODE_META) as SettlementType[];

  it.each(SIZES.flatMap((size) => MODES.map((mode) => ({ ...size, mode }))))(
    "shows the $mode caption beside Prove at $name",
    async ({ mode, ...size }) => {
      const frame = await open(size, prove, MODE_META[mode]);
      const box = await frame.evaluate(() => {
        const caption = document.querySelector<HTMLElement>(".type-btn__meta");
        const trust = document.querySelector<HTMLElement>(".trust-row");
        const settlement = document.querySelector<HTMLElement>(".trade-settlement");
        if (!caption || !trust || !settlement) throw new Error("no settlement line");
        // One rect per line box of the caption's text.
        const range = document.createRange();
        range.selectNodeContents(caption);
        const lines = new Map<number, number>();
        for (const rect of Array.from(range.getClientRects())) {
          const top = Math.round(rect.top);
          lines.set(top, (lines.get(top) ?? 0) + rect.width);
        }
        const c = caption.getBoundingClientRect();
        const t = trust.getBoundingClientRect();
        return {
          text: caption.textContent,
          widths: [...lines.entries()].sort(([a], [b]) => a - b).map(([, width]) => width),
          caption: { left: c.left, right: c.right, top: c.top, bottom: c.bottom },
          trust: { left: t.left, right: t.right, top: t.top, bottom: t.bottom },
          edge: settlement.getBoundingClientRect().right,
          trustText: trust.innerText.replace(/\s+/g, " "),
        };
      });
      expect(box.text).toBe(MODE_META[mode]);
      expect(box.trustText).toBe("Trust: Prove");
      // Prove sits at the card's right edge, clear of the caption.
      expect(Math.abs(box.trust.right - box.edge)).toBeLessThanOrEqual(4.5);
      const beside = box.caption.top < box.trust.bottom && box.trust.top < box.caption.bottom;
      if (beside) expect(box.caption.right).toBeLessThanOrEqual(box.trust.left);
      // One line where it fits beside Prove on the 440 px card.
      if (size.frame === 800 && mode !== "shielded") expect(box.widths).toHaveLength(1);
      // A caption that wraps breaks into even lines: no short orphan.
      const [first = 0, ...rest] = box.widths;
      for (const width of rest) expect(width).toBeGreaterThanOrEqual(first * 0.5);
      await frame.page().close();
    },
  );
});
