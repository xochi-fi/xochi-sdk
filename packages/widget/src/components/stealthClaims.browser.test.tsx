/**
 * Stealth funds, item 416 stage 0, in Playwright Chromium with the shipped stylesheet,
 * at a phone (390x844) and a desktop (1366x768) viewport, for a connected mock wallet:
 *
 * - the payment list with the destination choice (Private address checked) and
 *   "Claim all (N)" with its "Claim all now" opt-in;
 * - both opt-ins taken, so both one-line warnings show ("My wallet", "Claim all now");
 * - a spaced claim-all in progress ("Claiming privately…", "N left", Stop);
 * - an empty scan with a payment arriving, and funds held privately.
 *
 * Held rows keep Send beside a one-line amount, in both looks; at double text Send may
 * drop below it, and the amount takes two lines at most.
 *
 * Each must fit the column: no horizontal overflow, every control inside the section,
 * each warning on at most two lines, and the destination and opt-in choices at least
 * 44 px tall to tap. The opt-in states are the component's own markup with the two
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
import { WidgetTabs } from "../pages/trade/WidgetTabs.js";
import { StealthList } from "../pages/send/stealth/StealthList.js";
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
const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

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
        arriving={[
          {
            chainId: 42161,
            id: "pending",
            status: "waiting",
            checkedAt: Date.now(),
            token: ARBITRUM_USDC,
            amount: "25000000",
          },
        ]}
        held={[
          {
            chainId: 8453,
            address: "0x41e58ab515f12a484b8ceeb72abff056f61a8042",
            source: "0x41e58ab515f12a484b8ceeb72abff056f61a8042",
            token: BASE_USDC,
            amount: 1_000_000n,
          },
        ]}
      />
    ),
    optIns: false,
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

  it.each([320, 1024])("arrival status fits Claim and Send at %i px", async (width) => {
    const tab = await browser.newPage({ viewport: { width, height: 640 }, hasTouch: width < 500 });
    const asset = (path: string) => {
      const ext = path.endsWith(".woff2")
        ? "font/woff2"
        : path.endsWith(".png")
          ? "image/png"
          : "image/svg+xml";
      return `data:${ext};base64,${readFileSync(resolve(SRC, "assets", path)).toString("base64")}`;
    };
    const styles = css.replace(
      /\.\.\/assets\/(fonts\/[\w.-]+\.woff2)\?no-inline/g,
      (_, file: string) => asset(file),
    );
    const payout = { ...payment(1, "25000000"), chainId: 42161, tokenAddress: ARBITRUM_USDC };
    const info = { symbol: "USDC", decimals: 6 };
    for (const status of ["waiting", "stale", "failed", "confirmed", "ready"] as const) {
      const row = {
        id: "arrival",
        chainId: 42161,
        token: ARBITRUM_USDC,
        amount: payout.amount,
        status,
        checkedAt: Date.now() - (status === "stale" || status === "failed" ? 600_000 : 0),
      };
      const ready = status === "ready";
      for (const view of ["claims", "send"] as const) {
        const content = renderToStaticMarkup(
          <main className="launch-screen launch-screen--full">
            <div className="widget-bar">
              <WidgetTabs
                baseId="test"
                active={view}
                onSelect={() => {}}
                tabs={[
                  { id: "trade", label: "Swap" },
                  { id: "ramp", label: "Ramp" },
                  { id: "send", label: "Transfer" },
                  { id: "claims", label: "Claim" },
                  { id: "activity", label: "Activity" },
                ]}
              />
            </div>
            <div className="widget-panel" role="tabpanel" id={`test-panel-${view}`}>
              {view === "claims" ? (
                <section className="launch-stealth">
                  <StealthClaims
                    {...base}
                    payments={ready ? [payout] : []}
                    arriving={ready ? [] : [row]}
                    arrivalFor={() => row}
                  />
                </section>
              ) : (
                <div className="send-card">
                  <StealthList
                    locked={false}
                    scanning={false}
                    status={() => null}
                    onUnlock={() => {}}
                    onSend={() => {}}
                    arrivalFor={() => row}
                    rows={
                      ready
                        ? [
                            {
                              kind: "payout",
                              id: row.id,
                              payment: payout,
                              amount: 25000000n,
                              token: ARBITRUM_USDC,
                              chainId: 42161,
                              info,
                            },
                          ]
                        : [{ kind: "arriving", id: row.id, arrival: row, info }]
                    }
                  />
                </div>
              )}
            </div>
          </main>,
        ).replace(
          /src="[^"]*?\/assets\/([\w./-]+)(?:\?[^"]*)?"/g,
          (_, file: string) => `src="${asset(file)}"`,
        );
        await tab.setContent(
          `<!doctype html><html data-look="candidate-d"><head><style>${styles}</style></head><body style="margin:0">${content}</body></html>`,
        );
        await tab.evaluate(() => document.fonts.ready);
        const arrival = tab.locator(".stealth-arrival");
        const titles = {
          waiting: "Waiting for Ethereum",
          stale: "Status out of date",
          failed: "Couldn’t check status",
          confirmed: "Payment not yet verified",
          ready: view === "claims" ? "Ready to claim" : "Ready to send",
        };
        expect(await arrival.innerText()).toContain(titles[status]);
        expect(await arrival.locator("button").innerText()).toBe(
          ready
            ? view === "claims"
              ? "Claim"
              : "Send"
            : status === "failed"
              ? "Retry"
              : "Check again",
        );
        expect((await arrival.locator("button").boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const shots = process.env.STEALTH_CLAIMS_SHOTS;
        if (shots) await tab.screenshot({ path: resolve(shots, `${view}-${status}-${width}.png`) });
        await arrival.locator("summary").click();
        expect(await arrival.locator("details").evaluate((el) => el.hasAttribute("open"))).toBe(
          true,
        );
        expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        expect(await arrival.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
    }
    await tab.close();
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
          warnings: [...section.querySelectorAll(".stealth-claim-warning")].map((el) => ({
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
        expect(layout.warnings).toEqual([]);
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
        expect(layout.text).toContain("Waiting for Ethereum");
        expect(layout.text).not.toContain("No stealth payments found");
        expect(layout.text).toContain(CLAIM_COPY.held);
      }

      await context.close();
    },
  );

  it.each(
    (["classic", "candidate-d"] as const).flatMap((look) => [
      // Classic nests the claims in Receive's card: 344 px leaves them this much.
      { look, width: 260, scale: 2 },
      ...[344, 390, 1366].flatMap((width) => [1, 2].map((scale) => ({ look, width, scale }))),
    ]),
  )("held rows fit ($look, $width px, text x$scale)", async ({ look, width, scale }) => {
    const context = await browser.newContext({
      viewport: { width, height: 640 },
      hasTouch: width < 1000,
    });
    const tab = await context.newPage();
    const held = [
      { chainId: 8453, token: BASE_USDC, amount: 20_000_000n },
      { chainId: 42161, token: ARBITRUM_USDC, amount: 1_234_567_891n },
    ].map((row, index) => ({
      ...row,
      address: `0x${String(index + 1).repeat(40)}`,
      source: WALLET,
    }));
    await tab.setContent(
      `<!doctype html><html${look === "candidate-d" ? ` data-look="candidate-d"` : ""} style="font-size:${16 * scale}px"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head>` +
        `<body style="margin:0"><main class="launch-screen launch-screen--full"><div class="widget-panel" role="tabpanel" id="t-panel-claims"><section class="launch-stealth">` +
        `${renderToStaticMarkup(<StealthClaims {...base} payments={[]} held={held} heldSendable={() => ({ status: null })} onSendHeld={() => {}} />)}</section></div></main></body></html>`,
    );
    const rows = await tab.evaluate(() => {
      const lines = (el: Element) => {
        const tops = new Set<number>();
        const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (text.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(text.currentNode);
          for (const r of range.getClientRects()) if (r.width > 0) tops.add(Math.round(r.top));
        }
        return tops.size;
      };
      return [...document.querySelectorAll(".stealth-send__row")].map((item) => {
        const row = item.getBoundingClientRect();
        const lead = item.querySelector(".stealth-send__lead")!;
        const button = item.querySelector(".stealth-send__row-send")!;
        const a = lead.getBoundingClientRect();
        const b = button.getBoundingClientRect();
        return {
          label: button.textContent,
          lines: lines(button),
          value: lines(item.querySelector(".stealth-send__value")!),
          network: lines(item.querySelector(".stealth-send__chain")!),
          address: lines(item.querySelector(".stealth-addr")!),
          addressWhole:
            item.querySelector(".stealth-addr")!.scrollWidth <=
            item.querySelector(".stealth-addr")!.clientWidth,
          beside: b.left >= a.right && b.top < a.bottom && a.top < b.bottom,
          inside: b.left >= row.left && b.right <= row.right + 0.5 && b.bottom <= row.bottom,
          height: b.height,
        };
      });
    });
    const shots = process.env.STEALTH_CLAIMS_SHOTS;
    if (shots)
      await tab.screenshot({
        path: resolve(shots, `claims-held-send-${look}-${width}-x${scale}.png`),
      });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({
        label: "Send",
        lines: 1,
        network: 1,
        address: 1,
        addressWhole: true,
        inside: true,
      });
      expect(row.height).toBeGreaterThanOrEqual(44);
      if (scale === 1) expect(row).toMatchObject({ value: 1, beside: true });
      else expect(row.value).toBeLessThanOrEqual(2);
    }
    await context.close();
  });
});
