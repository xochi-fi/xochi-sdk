/**
 * The credential section with every choice on (two proofs, two jurisdictions,
 * both testnets) in a real browser (Playwright Chromium, the shipped
 * stylesheet), at the hosted panel's 440 px and 360 px viewports: the proof
 * row and the section never overflow sideways, and the confirm step names the
 * provider. With `CREDENTIAL_SCREENSHOTS=<dir>` each layout is saved there as
 * a PNG for review.
 *
 * `npm run test:browser`; needs Playwright's Chromium (`npx playwright install
 * chromium`). Skips locally without it; fails in CI.
 */

import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright";
import { renderToStaticMarkup } from "react-dom/server";
import { baseSepolia, sepolia } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import DEPLOYMENT from "../../../sdk/test/fixtures/erc8262-deployment-84532.anvil.json";
import { CredentialProofView } from "./CredentialProofPanel.js";
import { TEST_CREDENTIAL_ATTRIBUTE } from "./request.js";
import { forChain, parseCredentialProofSettings } from "./settings.js";
import type { CredentialProofState } from "./useCredentialProof.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHOTS = process.env.CREDENTIAL_SCREENSHOTS;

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
  throw new Error("Playwright's Chromium is missing; CI must run the chain-choice suite");
}

const HOLDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const HASH = `0x${"ab".repeat(32)}` as const;
const NOW_S = 1_800_000_000;

const settings = parseCredentialProofSettings({
  live: true,
  chains: [
    {
      chainId: 84532,
      rpcUrl: "https://sepolia.base.org",
      issuerUrl: "https://issuer.example.test/",
      deployment: DEPLOYMENT,
    },
    {
      chainId: 11155111,
      rpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
      issuerUrl: "https://issuer-sepolia.example.test/",
    },
  ],
  proofTypes: [4, 9],
  jurisdictionIds: [0, 1],
  providerNames: Object.fromEntries(
    ["84532", "11155111"].map((chain) => [
      chain,
      { "1": "Xochi test issuer", "2": "Test signer B", "3": "Test signer C" },
    ]),
  ),
});

function state(change: Partial<CredentialProofState> = {}): CredentialProofState {
  return {
    holder: HOLDER,
    refused: false,
    status: {
      state: "valid",
      recordedAt: NOW_S - 3_600,
      expiresAt: NOW_S - 3_600 + 86_400,
      publicInputsHash: HASH,
      proofHash: HASH,
      renewDue: false,
    },
    statusError: null,
    phase: "idle",
    phaseStartedMs: NOW_S * 1000,
    error: null,
    refusal: null,
    retryAtMs: null,
    waiting: false,
    nowMs: NOW_S * 1000,
    lastProveMs: null,
    checkedAt: NOW_S,
    checkedAtMs: NOW_S * 1000,
    refreshing: false,
    prove: async () => ({ kind: "skipped" }),
    refresh: () => undefined,
    pending: null,
    answerSubmit: () => undefined,
    unsent: null,
    lastCredential: null,
    lastSignals: null,
    record: {
      proofType: 4,
      txHash: `0x6055${"0".repeat(56)}22f5`,
      providerId: 1n,
      credentialType: 1,
      credentialRoot: HASH,
    },
    recordError: false,
    retryRecord: () => undefined,
    refusalAt: () => ({ refusal: null, retryAtMs: null, waiting: false }),
    ...change,
  };
}

const confirming = state({
  phase: "confirming",
  pending: {
    proofType: 4,
    proofTimestamp: NOW_S,
    sendBy: NOW_S + 2_400,
    credential: {
      providerId: 1n,
      submitter: HOLDER,
      credentialType: 1,
      credentialAttribute: BigInt(TEST_CREDENTIAL_ATTRIBUTE),
      expiryTimestamp: 0n,
      credentialRoot: HASH,
      merkleIndex: 0n,
      merklePath: [],
    },
  },
});

const LAYOUTS = {
  "base-sepolia-valid": { chainId: 84532, hook: state(), chain: baseSepolia },
  "sepolia-renew-confirm": { chainId: 11155111, hook: confirming, chain: sepolia },
} as const;

function markup(layout: keyof typeof LAYOUTS): string {
  const { chainId, hook, chain } = LAYOUTS[layout];
  return renderToStaticMarkup(
    <div className="widget-panel">
      <CredentialProofView
        settings={forChain(settings, chainId)}
        choice={{ proofType: 4, jurisdictionId: 0 }}
        onChoice={() => undefined}
        onChain={() => undefined}
        state={hook}
        nowMs={NOW_S * 1000}
        chain={chain}
      />
    </div>,
  );
}

describe.skipIf(!available)("credential section with every choice", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
    if (SHOTS !== undefined) mkdirSync(SHOTS, { recursive: true });
  });
  afterAll(async () => {
    await browser?.close();
  });

  const cases = (["base-sepolia-valid", "sepolia-renew-confirm"] as const).flatMap((layout) => [
    { layout, width: 440, panel: 400 },
    { layout, width: 360, panel: 320 },
  ]);

  it.each(cases)("$layout fits at $width px", async ({ layout, width, panel }) => {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0;padding:20px"><div style="width:${String(panel)}px">${markup(layout)}</div></body></html>`,
    );
    const fit = await page.evaluate(() => {
      const section = document.querySelector<HTMLElement>(".credential-proof");
      const row = document.querySelector<HTMLElement>(".credential-proof-choice");
      const header = document.querySelector<HTMLElement>(".section-header");
      const menu = document.querySelector<HTMLElement>(".credential-proof-network");
      if (section === null || row === null || header === null || menu === null)
        throw new Error("not rendered");
      const box = (element: HTMLElement) => element.getBoundingClientRect();
      const segments = [...row.children].map((child) => box(child as HTMLElement).top);
      return {
        section: section.scrollWidth - section.clientWidth,
        row: row.scrollWidth - row.clientWidth,
        // The menu is in the header line, inside it; the proof row stays one line.
        menuInHeader: box(menu).right <= box(header).right + 0.5 && box(menu).top < box(row).top,
        rowOneLine: new Set(segments.map(Math.round)).size === 1,
        page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(fit).toEqual({ section: 0, row: 0, menuInHeader: true, rowOneLine: true, page: 0 });
    if (layout === "sepolia-renew-confirm") {
      const text = await page.locator(".credential-proof-notice").innerText();
      expect(text).toContain(
        "Adds a permanent public record on Ethereum Sepolia testnet; costs gas.",
      );
    }
    if (SHOTS !== undefined) {
      await page.locator("details.credential-proof-details").evaluateAll((all) => {
        for (const details of all) (details as HTMLDetailsElement).open = true;
      });
      await page.locator(".widget-panel").screenshot({
        path: join(SHOTS, `${layout}-${String(width)}.png`),
      });
    }
    await context.close();
  });
});
