/**
 * The swap confirm sheet (SwapFlowModal, confirm phase) in Playwright
 * Chromium with the shipped stylesheet, at a short phone viewport (375x667),
 * carrying a firm long-tail quote's sale rows on top of the tallest confirm
 * content: a Permit2 approval choice that may need a reset and the expiry
 * line. The sheet scrolls inside itself with its header (title, Close) and
 * actions (Cancel, Confirm) pinned (swap-flow.css), so both stay on screen at
 * every scroll position, the sale rows can be scrolled into view, and the page
 * itself never scrolls. swapFlowFit.browser.test.tsx covers the host frames.
 *
 * `npm run test:browser`; needs Playwright's Chromium. Skips locally without
 * it; fails in CI.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mapQuoteResponse, type QuoteResponseWire } from "@xochi/client";
import type { VerifiedLongTailQuote } from "@xochi/signer";
import { quoteWire } from "../test/intentHarness.js";
import { DEFAULT_DESTINATION } from "../types/intent.js";
import { SwapFlowModal, type IntentView } from "./SwapFlowModal.js";

// Server rendering has no portal target; render the modal in place.
vi.mock("react-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-dom")>()),
  createPortal: (children: unknown) => children,
}));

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
  throw new Error("Playwright's Chromium is missing; CI must run the confirm sheet suite");
}

const WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const SELLER = "0x2e234DAe75C793f67A35089C9d99245E1C58470b";
const TERMS: VerifiedLongTailQuote = {
  seller: SELLER,
  executionOrder: "atomic_sale",
  minSaleProceeds: { chain_id: 42161, asset_id: WETH, decimals: 18, amount: "2100000000000000" },
  proceedsFloor: {
    symbol: "WETH",
    payout: "2000000000000000",
    payoutDecimals: 18,
    minOutInPayoutUnits: "2100000000000000",
  },
  pull: { key: "42161:0xabc:1", deadline: 1_900_000_000 },
  atomicSale: {
    orderId: `0x${"11".repeat(32)}`,
    seller: SELLER,
    tokenOut: WETH,
    minOut: "2100000000000000",
    recipient: "0x00000000000000000000000000000000BEeFbEef",
    payout: "2000000000000000",
  },
};

function sheet(paid?: string, payout?: string): string {
  const quote = mapQuoteResponse(quoteWire() as unknown as QuoteResponseWire);
  if (payout) Object.assign(quote, { delivery: "at_least", toAmount: payout });
  const intent: IntentView = {
    status: "quoted",
    error: null,
    refundReason: null,
    intentId: quote.intentId ?? null,
    quoteId: quote.quoteId ?? null,
    txHash: null,
    receivingTxHash: null,
    settlementTxHash: null,
    settlementChainId: null,
    substatus: null,
    quote,
    longTailTerms: TERMS,
    permitType: "permit2",
    approval: "required",
    approvalMayNeedReset: true,
    unlimitedApproval: false,
    setUnlimitedApproval: () => {},
    notExecuted: false,
    awaitingPull: false,
    isSigningPull: false,
    quoteExpiresIn: 40,
    raceEvents: [],
    fillMs: null,
    attestedDeposit: null,
    pollExhausted: false,
    receipt: { phase: "confirm", signing: { kind: "ready", signatures: 2 } },
  } as IntentView;
  // The modal renders only where a document exists (its portal target).
  vi.stubGlobal("document", { body: {} });
  try {
    return render(intent, paid);
  } finally {
    vi.unstubAllGlobals();
  }
}

function render(intent: IntentView, paid?: string): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SwapFlowModal
        open
        intent={intent}
        fromAmount={paid ?? "1000000"}
        fromSymbol={paid ? "DAI" : "USDC"}
        fromDecimals={paid ? 18 : 6}
        toSymbol="WETH"
        toDecimals={18}
        receivedAmount="0.002"
        fromChainId={42161}
        toChainId={42161}
        destination={DEFAULT_DESTINATION}
        isCrossChain={false}
        onConfirm={() => {}}
        onCancelSign={() => {}}
        onRetry={() => {}}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
}

describe.skipIf(!available)("confirm sheet with long-tail sale rows at 375x667", () => {
  let browser: Browser;
  const css = stylesheet(resolve(SRC, "index.css"));
  const html = sheet();

  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser.close();
  });

  it.each([
    [288, "10,000"],
    [304, "1,000,000"],
    [344, "1,000,000,000"],
  ] as const)("keeps every paid digit inside the %i px dialog", async (width, whole) => {
    const page = await browser.newPage({
      viewport: { width, height: 545 },
      reducedMotion: "reduce",
    });
    await page.route("https://widget.test/assets/fonts/**", (route) =>
      route.fulfill({ path: resolve(SRC, "." + new URL(route.request().url()).pathname) }),
    );
    for (const lines of [1, 2]) {
      const length = width === 288 ? 24 : width === 304 ? 26 : 30;
      const fraction = "1".repeat(length + lines - 2 - whole.length);
      const paid = whole.replaceAll(",", "") + fraction.padEnd(18, "0");
      await page.setContent(
        `<!doctype html><base href="https://widget.test/"><style>${css}</style>${sheet(paid)}`,
      );
      const number = page.locator(".tx-preview-amount-value").first();
      expect(await number.textContent()).toBe(whole + "." + fraction);
      expect(await page.locator(".modal-btn--confirm").isEnabled()).toBe(true);
      const result = await number.evaluate(async (el) => {
        await document.fonts.ready;
        const modal = el.closest<HTMLElement>(".swap-flow-modal")!;
        const box = modal.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const fragments = Array.from(range.getClientRects());
        return {
          loaded: Array.from(document.fonts).some((font) => font.status === "loaded"),
          lines: fragments.length,
          inside: fragments.every((r) => r.left >= box.left + 1 && r.right <= box.right - 1),
          scroll: modal.scrollWidth - modal.clientWidth,
        };
      });
      expect(result).toEqual({ loaded: true, lines, inside: true, scroll: 0 });
    }
    await page.close();
  });

  it.each([288, 304, 344])("keeps the payout with its icon at %i px", async (width) => {
    const page = await browser.newPage({
      viewport: { width, height: 545 },
      reducedMotion: "reduce",
    });
    for (const whole of ["848", "73419280654321"]) {
      const review = sheet("1000000000000000000000001", whole + "920200000000000000");
      await page.setContent(`<!doctype html><style>${css}</style>${review}`);
      const amount = page.locator(".tx-preview-amount-value").last();
      expect(await amount.innerText()).toBe(whole === "848" ? "848.9202" : "73,419,280,654,321.92");
      const fits = await amount.evaluate((el) => {
        const modal = el.closest<HTMLElement>(".swap-flow-modal")!;
        const icon = el.nextElementSibling!.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(el);
        const box = modal.getBoundingClientRect();
        return (
          modal.scrollWidth === modal.clientWidth &&
          icon.right <= box.right &&
          Array.from(range.getClientRects()).every(
            (r) => r.left >= box.left && r.right <= icon.left,
          ) &&
          el.getBoundingClientRect().top < icon.bottom &&
          el.getBoundingClientRect().bottom > icon.top
        );
      });
      expect(fits).toBe(true);
    }
    await page.close();
  });

  it("renders the confirm phase with both sale rows", () => {
    expect(html).toContain("swap-flow-modal--confirm");
    expect(html).toContain("Paid in sale");
    expect(html).toContain("At least ");
    expect(html).toContain("modal-actions");
  });

  it("keeps the header, both sale rows and the actions on screen; the page never scrolls", async () => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 667 },
      reducedMotion: "reduce",
    });
    const tab = await context.newPage();
    await tab.setContent(
      `<!doctype html><html><head><style>${css}</style></head>` +
        `<body style="margin:0"><main style="height:667px"></main>${html}</body></html>`,
    );
    const result = await tab.evaluate(() => {
      const box = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      };
      const sheet = document.querySelector(".swap-flow-modal") as HTMLElement;
      const at = (scrollTop: number) => {
        sheet.scrollTop = scrollTop;
        return {
          header: box(".swap-flow-modal > .modal-header"),
          actions: box(".swap-flow-modal > .modal-actions"),
          confirm: box(".modal-btn--confirm"),
        };
      };
      const top = at(0);
      const bottom = at(sheet.scrollHeight);
      const rows = Array.from(document.querySelectorAll(".tx-preview-fee-row"));
      const paid = rows.find((row) => row.textContent?.startsWith("Paid in sale"))!;
      paid.scrollIntoView({ block: "center" });
      const row = paid.getBoundingClientRect();
      const header = box(".swap-flow-modal > .modal-header");
      const actions = box(".swap-flow-modal > .modal-actions");
      return {
        positions: [top, bottom],
        paidVisible: row.top >= header.bottom - 0.5 && row.bottom <= actions.top + 0.5,
        pageScroll: document.documentElement.scrollHeight - window.innerHeight,
        windowScrollY: window.scrollY,
      };
    });
    const inView = (edge: { top: number; bottom: number }) =>
      edge.top >= -0.5 && edge.bottom <= 667.5;

    for (const position of result.positions) {
      expect(inView(position.header)).toBe(true);
      expect(inView(position.actions)).toBe(true);
      expect(inView(position.confirm)).toBe(true);
    }
    expect(result.paidVisible).toBe(true);
    expect(result.pageScroll).toBeLessThanOrEqual(0);
    expect(result.windowScrollY).toBe(0);
    await context.close();
  });
});
