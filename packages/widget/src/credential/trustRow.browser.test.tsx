/**
 * The Trust row in the real Candidate D swap-card grid, inside a host frame
 * (Playwright Chromium, the shipped stylesheet). A valid EU proof keeps the
 * visible `Trust:` key at the owner's desktop and phone review sizes, without
 * clipping the row. This deliberately measures the production
 * `.trade-settlement` layout: its second grid column is narrower than a
 * standalone order row.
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
import { TrustRowButton } from "./TrustRow.js";
import { pickTrust, trustRowView, type UnlocksScope } from "./trustRowState.js";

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

/** The production settlement children and their order inside SwapPanel. */
const card = renderToStaticMarkup(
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
                <span className="trust-row-wrap" data-marks={view.badges.length}>
                  <TrustRowButton view={view} onOpen={() => undefined} />
                </span>
              </div>
              <p className="type-btn__meta" role="status">
                Recipient and amount visible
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

  const open = async (size: (typeof SIZES)[number]): Promise<Frame> => {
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
        `<body style="margin:0">${card}</body></html>`,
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
        row: rect(".trust-row-wrap"),
        key: rect(".trust-row__key"),
        word: rect(".trust-row__word"),
        text: document.querySelector<HTMLElement>(".trust-row")?.innerText ?? "",
      };
    });
    expect(box.card.width).toBeLessThanOrEqual(440);
    expect(box.order.width).toBeLessThanOrEqual(box.settlement.width * 0.78);
    expect(box.key.display).not.toBe("none");
    expect(box.word.display).not.toBe("none");
    expect(box.text.replace(/\s+/g, " ")).toContain("Trust: Institutional");
    expect(box.row.scroll).toBeLessThanOrEqual(box.row.client);
    expect(box.row.right).toBeLessThanOrEqual(box.order.right + 0.5);
    await frame.page().close();
  });
});
