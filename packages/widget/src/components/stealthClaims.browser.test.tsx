/**
 * Stealth funds, item 416 stage 0, in Playwright Chromium with the shipped stylesheet,
 * at a phone (390x844) and a desktop (1366x768) viewport, for a connected mock wallet:
 *
 * - the payment list with the destination choice (Private address checked) and
 *   "Claim all (N)" with its "Claim all now" opt-in;
 * - both opt-ins taken, so both one-line warnings show ("My wallet", "Claim all now");
 * - a spaced claim-all in progress ("Claiming privately…", "N left", Stop);
 * - an empty scan with a payment arriving, and funds held privately;
 * - funds held privately only, and a held row's "Move to my wallet" opened, with its
 *   one line before the move.
 *
 * Each must fit the column: no horizontal overflow, every control inside the section,
 * each warning on at most two lines, and the destination and opt-in choices at least
 * 44 px tall to tap. The opt-in and move states are the component's own markup with the two
 * controls switched on in the page, as a click would.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without it;
 * fails in CI. Set STEALTH_CLAIMS_SHOTS to a directory to save screenshots.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChainStealthPayment } from "../hooks/useStealthScanner.js";
import { CLAIM_COPY, StealthClaims } from "./StealthClaims.js";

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
  throw new Error("Playwright's Chromium is missing; CI must run the stealth claims suite");
}

const VIEWPORTS = [
  { name: "phone", width: 390, height: 844 },
  { name: "desktop", width: 1366, height: 768 },
] as const;

/** The mock wallet's address. */
const WALLET = "0x1111111111111111111111111111111111111111";
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const payment = (logIndex: number, amount: string): ChainStealthPayment => ({
  chainId: 1,
  tokenAddress: USDC,
  amount,
  stealthPrivKey: new Uint8Array(32),
  accountScheme: "eip7702",
  announcement: {
    stealthAddress: `0x${String(logIndex + 1).repeat(40)}`,
    blockNumber: 10,
    txHash: `0x${"10".repeat(32)}`,
    logIndex,
    schemeId: 1,
    caller: WALLET,
    ephemeralPubKey: "0x",
    metadata: "0x",
  },
});

const base = {
  isClaiming: false,
  action: "scan" as const,
  busy: null,
  onAction: () => {},
  walletAddress: WALLET,
  authority: {},
  waiting: [],
  error: null,
  scanError: null,
  hasScanned: true,
  onClaim: () => Promise.resolve({ success: true }),
  onClaimAll: () => Promise.resolve({ claimed: 0, failed: 0, pending: 0 }),
  onStopClaimAll: () => {},
};
const list = [payment(0, "1250000"), payment(1, "20000000"), payment(2, "333000000")];

const heldRow = (n: number) => ({
  chainId: 8453,
  address: `0x${String(n).repeat(40)}`,
  source: `0x${String(n + 1).repeat(40)}`,
  token: BASE_USDC,
  amount: BigInt(n) * 1_000_000n,
});
const moving = {
  onMoveHeld: () => Promise.resolve({ moved: false, reason: "busy" }) as never,
  walletChainId: 8453,
};

const STATES = [
  { name: "list", markup: <StealthClaims {...base} payments={list} />, optIns: false },
  { name: "opt-ins", markup: <StealthClaims {...base} payments={list} />, optIns: true },
  {
    name: "claiming-privately",
    markup: (
      <StealthClaims {...base} payments={list} claimAllProgress={{ spaced: true, remaining: 2 }} />
    ),
    optIns: false,
  },
  {
    name: "arriving-and-held",
    markup: (
      <StealthClaims
        {...base}
        payments={[]}
        arriving={[{ chainId: 42161 }]}
        held={[heldRow(1)]}
        {...moving}
      />
    ),
    optIns: false,
  },
  {
    name: "held-only",
    markup: <StealthClaims {...base} payments={[]} held={[heldRow(1), heldRow(2)]} {...moving} />,
    optIns: false,
  },
  {
    name: "held-move",
    markup: <StealthClaims {...base} payments={[]} held={[heldRow(1), heldRow(2)]} {...moving} />,
    optIns: false,
    moveOpen: true,
  },
] as const;

describe.skipIf(!available)("stealth funds (item 416) in Chromium", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each(VIEWPORTS.flatMap((viewport) => STATES.map((state) => ({ ...viewport, state }))))(
    "$state.name fits ($name)",
    async ({ name, width, height, state }) => {
      const context = await browser.newContext({
        viewport: { width, height },
        reducedMotion: "reduce",
      });
      const tab = await context.newPage();
      await tab.setContent(
        `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
          `<body><main style="max-width:480px;margin:0 auto;padding:16px">` +
          `${renderToStaticMarkup(state.markup)}</main></body></html>`,
      );
      if (state.optIns) {
        // What the two clicks render: the wallet radio and the checkbox on, each
        // followed by its one warning line (StealthClaims markup).
        await tab.evaluate(
          ({ walletWarning, nowWarning }) => {
            const [priv, wallet] = document.querySelectorAll(".stealth-claim-destination button");
            priv!.setAttribute("aria-checked", "false");
            wallet!.setAttribute("aria-checked", "true");
            document.querySelector(".stealth-claim-note")!.remove();
            const warn = (text: string) => {
              const p = document.createElement("p");
              p.className = "stealth-claim-warning";
              p.textContent = text;
              return p;
            };
            document.querySelector(".stealth-claim-destination")!.append(warn(walletWarning));
            document.querySelector(".stealth-claim-now")!.setAttribute("aria-checked", "true");
            document.querySelector(".stealth-claim-all-row")!.append(warn(nowWarning));
          },
          { walletWarning: CLAIM_COPY.walletWarning, nowWarning: CLAIM_COPY.claimAllNowWarning },
        );
      }

      if ("moveOpen" in state) {
        // What a tap on the first "Move to my wallet" renders (HeldFunds markup).
        await tab.evaluate(
          ({ moveWarning, move }) => {
            const open = document.querySelector<HTMLButtonElement>(
              "[aria-label='Held privately'] .stealth-claim-action button",
            )!;
            open.setAttribute("aria-expanded", "true");
            const p = document.createElement("p");
            p.className = "stealth-claim-warning";
            p.textContent = moveWarning;
            const confirm = document.createElement("button");
            confirm.type = "button";
            confirm.className = "btn btn--primary btn--sm";
            confirm.textContent = move;
            open.after(p, confirm);
          },
          { moveWarning: CLAIM_COPY.moveWarning, move: CLAIM_COPY.move },
        );
      }

      const layout = await tab.evaluate(() => {
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
        };
        const section = document.querySelector(".stealth-claims")!;
        const lines = (el: Element) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
        };
        return {
          docWidth: document.documentElement.scrollWidth,
          viewport: window.innerWidth,
          section: rect(section),
          text: section.textContent ?? "",
          controls: [...section.querySelectorAll("button")].map((el) => ({
            text: el.textContent ?? "",
            choice: el.classList.contains("stealth-claim-choice"),
            ...rect(el),
          })),
          warnings: [
            ...section.querySelectorAll(".stealth-claim-warning, .stealth-claim-note"),
          ].map((el) => ({
            text: el.textContent ?? "",
            lines: lines(el),
            ...rect(el),
          })),
        };
      });

      const shots = process.env.STEALTH_CLAIMS_SHOTS;
      if (shots) await tab.screenshot({ path: resolve(shots, `claims-${state.name}-${name}.png`) });

      expect(layout.docWidth).toBeLessThanOrEqual(layout.viewport);
      expect(layout.section.right).toBeLessThanOrEqual(width);
      for (const control of layout.controls) {
        expect(control.left, control.text).toBeGreaterThanOrEqual(layout.section.left);
        expect(control.right, control.text).toBeLessThanOrEqual(layout.section.right);
        if (control.choice) expect(control.height, control.text).toBeGreaterThanOrEqual(44);
      }
      for (const warning of layout.warnings) {
        expect(warning.right).toBeLessThanOrEqual(layout.section.right);
        expect(warning.lines, warning.text).toBeLessThanOrEqual(2);
      }

      if (state.name === "list") {
        expect(layout.text).toContain(CLAIM_COPY.private);
        expect(layout.text).toContain(CLAIM_COPY.claimAll(3));
        expect(layout.warnings.map((w) => w.text)).toEqual([CLAIM_COPY.privateGoesTo]);
      }
      if (state.name === "opt-ins") {
        expect(layout.warnings.map((w) => w.text)).toEqual([
          CLAIM_COPY.walletWarning,
          CLAIM_COPY.claimAllNowWarning,
        ]);
      }
      if (state.name === "claiming-privately") {
        expect(layout.text).toContain(CLAIM_COPY.claimingPrivately);
        expect(layout.text).toContain(CLAIM_COPY.left(2));
      }
      if (state.name === "arriving-and-held") {
        expect(layout.text).toContain("Payment arriving");
        expect(layout.text).not.toContain("No stealth payments found");
        expect(layout.text).toContain(CLAIM_COPY.held);
        expect(layout.text).toContain(CLAIM_COPY.moveToWallet);
      }
      if (state.name === "held-only") {
        expect(layout.text).not.toContain("No stealth payments found");
        expect(layout.text).toContain("Scan complete for supported Stealth networks.");
      }
      if (state.name === "held-move") {
        expect(layout.warnings.map((w) => w.text)).toEqual([CLAIM_COPY.moveWarning]);
        expect(layout.text).toContain(CLAIM_COPY.move);
      }

      await context.close();
    },
  );
});
