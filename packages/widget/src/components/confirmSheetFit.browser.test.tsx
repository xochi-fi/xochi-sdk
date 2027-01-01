/**
 * The swap confirm sheet (SwapFlowModal, confirm phase) in Playwright
 * Chromium with the shipped stylesheet, at a short phone viewport (375x667),
 * carrying a firm long-tail quote's sale rows on top of the tallest confirm
 * content: a Permit2 approval choice that may need a reset and the expiry
 * line. The sheet scrolls inside itself with its header (title, Close) and
 * actions (Cancel, Confirm) pinned (swap-flow.css), so both stay on screen at
 * every scroll position, the sale rows can be scrolled into view, and the page
 * itself never scrolls. The ordinary two-signature approval must fit the
 * 304 × 495 Candidate D card even before its web fonts arrive (item 939).
 * swapFlowFit.browser.test.tsx covers the host frames.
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
import { isQuoteResponseWire, mapQuoteResponse, QuoteResponseSchema } from "@xochi/client";
import {
  computeIntentIdHash,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
  XOCHI_TYPES,
  type VerifiedLongTailQuote,
} from "@xochi/signer";
import { findTokenBySymbol } from "../pages/trade/config.js";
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
  const quote = mapQuoteResponse(QuoteResponseSchema.parse(quoteWire()));
  if (payout) Object.assign(quote, { delivery: "at_least", toAmount: payout });
  return render(confirmIntent(quote), paid);
}

function confirmIntent(quote: NonNullable<IntentView["quote"]>): IntentView {
  return {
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
  };
}

type Route = Partial<
  Pick<
    React.ComponentProps<typeof SwapFlowModal>,
    | "compactApproval"
    | "fromSymbol"
    | "fromChainId"
    | "toSymbol"
    | "toDecimals"
    | "receivedAmount"
    | "isCrossChain"
  >
>;

function render(intent: IntentView, paid?: string, route: Route = {}): string {
  // The modal renders only where a document exists (its portal target).
  vi.stubGlobal("document", { body: {} });
  try {
    return markup(intent, paid, route);
  } finally {
    vi.unstubAllGlobals();
  }
}

function markup(intent: IntentView, paid: string | undefined, route: Route): string {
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
        {...route}
      />
    </QueryClientProvider>,
  );
}

describe.skipIf(!available)("swap confirm sheet", () => {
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
    { fonts: true, state: "ready" },
    { fonts: true, state: "wrong chain" },
    { fonts: false, state: "expired" },
  ])(
    "fits the $state approval in the 304 × 495 card (fonts loaded: $fonts)",
    async ({ fonts, state }) => {
      const paid = "123456789123456789123456789";
      // Synthetic full-precision stress order, with a matching firm payout floor.
      const deadline = Math.floor(Date.now() / 1000) + 60;
      const token = findTokenBySymbol(4663, "RAXOL")!.address;
      const wallet = "0x0000000000000000000000000000000000000001";
      const wire = quoteWire({
        quote_kind: "firm",
        expires_at: deadline,
        expiry: new Date(deadline * 1000).toISOString(),
        eip712: {
          domain: { name: "Xochi", version: "3", chainId: 4663 },
          types: XOCHI_TYPES,
          primaryType: "XochiIntent",
          message: {
            quoteId: "22222222-2222-2222-2222-222222222222",
            wallet,
            fromChainId: 4663,
            toChainId: 42161,
            fromToken: token,
            toToken: findTokenBySymbol(42161, "USDC")!.address,
            fromAmount: paid,
            toAmount: "19951200",
            recipient: wallet,
            settlementPreference: "public",
            deadline,
          },
        },
        payment_method: "permit2",
        market_impact: {
          status: "ok",
          bps: 900,
          prices_observed_at: Math.floor(Date.now() / 1000),
        },
        cost_bps: 150,
        delivery: "at_least",
        expected_to_amount: "20000000",
        guaranteed_to_amount: "19951200",
        to_amount: "19951200",
        min_to_amount: "19951200",
      });
      const firm = QuoteResponseSchema.parse({
        ...wire,
        pull_authorization: {
          primaryType: "PermitWitnessTransferFrom",
          types: PERMIT2_TYPES,
          domain: { name: "Permit2", chainId: 4663, verifyingContract: PERMIT2_ADDRESS },
          message: {
            permitted: { token, amount: paid },
            spender: SELLER,
            nonce: "1",
            deadline,
            witness: { orderId: computeIntentIdHash(String(wire.intent_id)) },
          },
        },
      });
      expect(isQuoteResponseWire(firm)).toBe(true);
      const quote = mapQuoteResponse(firm);
      const approval = render(
        {
          ...confirmIntent(quote),
          ...(state === "wrong chain" && {
            receipt: {
              phase: "confirm",
              signing: { kind: "refused", refusal: { kind: "wrong_chain", chainId: 4663 } },
            } as const,
          }),
          ...(state === "expired" && ({ status: "expired", quoteExpiresIn: 0 } as const)),
          longTailTerms: null,
          approvalMayNeedReset: false,
          unlimitedApproval: true,
        },
        paid,
        {
          compactApproval: true,
          fromSymbol: "RAXOL",
          fromChainId: 4663,
          toSymbol: "USDC",
          toDecimals: 6,
          receivedAmount: "19.9512",
          isCrossChain: true,
        },
      );
      const page = await browser.newPage({
        viewport: { width: 304, height: 495 },
        reducedMotion: "reduce",
      });
      try {
        await page.route("**/*", (route) =>
          fonts && route.request().url().startsWith("https://widget.test/assets/fonts/")
            ? route.fulfill({ path: resolve(SRC, "." + new URL(route.request().url()).pathname) })
            : route.abort(),
        );
        await page.setContent(
          `<!doctype html><html data-look="candidate-d" data-embedded><base href="https://widget.test/"><style>${css}</style><body>${approval}</body></html>`,
        );
        expect(await page.locator(".tx-preview-amount-value").allTextContents()).toEqual([
          "123,456,789.123456789123456789",
          "19.9512",
        ]);
        expect(await page.locator(".tx-preview-approval-choice input").isChecked()).toBe(true);
        expect(await page.locator(".flow-line__word").allTextContents()).toEqual(["at least"]);
        expect(await page.locator(".quote-gap").allTextContents()).toEqual([
          expect.stringContaining("Market impact 9.00%"),
        ]);
        expect(await page.locator(".modal-note").textContent()).toBe(
          "Next: approve RAXOL (gas), sign twice.",
        );
        if (state !== "ready") {
          expect(await page.locator(".swap-flow-notice").innerText()).toContain(
            state === "expired" ? "Quote expired." : "Switch to Robinhood, then confirm.",
          );
        }
        const fit = await page.locator(".swap-flow-modal").evaluate(async (panel) => {
          await document.fonts.ready;
          return {
            fonts: Array.from(document.fonts).some((font) => font.status === "loaded"),
            note: getComputedStyle(panel.querySelector(".modal-note")!).fontSize,
            x: panel.scrollWidth - panel.clientWidth,
            y: panel.scrollHeight - panel.clientHeight,
            targets: Array.from(
              panel.querySelectorAll(".modal-close,.tx-preview-approval-choice,.modal-btn"),
              (el) => el.getBoundingClientRect().height,
            ),
          };
        });
        expect(fit).toEqual({ fonts, note: "12px", x: 0, y: 0, targets: [44, 44, 44, 44] });
      } finally {
        await page.close();
      }
    },
  );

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
