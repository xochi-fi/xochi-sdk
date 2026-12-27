// @vitest-environment jsdom

/**
 * Candidate D's recipient menu, sub-pages and quote rows as the real
 * SwapPanel and QuoteDetails render them, kept in
 * `test/fixtures/candidate-d-sheets-dom.json` for the Chromium layout suite
 * (candidateDSheets.browser.test.tsx). Fails when the fixture is stale (React
 * ids canonicalised); `UPDATE_FIXTURES=1 npx vitest run
 * src/pages/trade/candidateDSheetsDom.test.tsx` rewrites the states that ran
 * and keeps the others.
 *
 * States: the To card's form with the recipient menu open; the menu with a
 * recipient set and no wallet (Use my wallet); the recipient
 * sub-page, empty and with five recent recipients; the zk.money sub-page with its QR scan; the wallet sheet's
 * network list (an unsupported network); the wallet sheet; its Disconnect
 * question; the quote rows with the served fee layers open.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { intentAPI } from "../../lib/intentAPI.js";
import { renderTrade, apiStub, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";
import { RecipientSheet } from "./RecipientSheet.js";
import { RecipientMenu } from "./RecipientMenu.js";
import { QuoteDetails } from "../../components/QuoteDetails.js";
import type { FeeBreakdown, QuoteResponse } from "../../types/intent.js";
import { WAIT, testBudget } from "../../test/waitBudget.js";

vi.setConfig({ testTimeout: testBudget({ renders: 1, waits: 3 }) });

// ScanRecipient offers its button only where the browser can scan (read at
// import): a QR detector and a camera, defined before the modules load.
vi.hoisted(() => {
  Object.assign(globalThis, {
    BarcodeDetector: class {
      async detect() {
        return [];
      }
    },
  });
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: () => new Promise(() => undefined) },
  });
});

// jsdom serves import.meta.url over http, so resolve from the package root.
const FIXTURE = join(process.cwd(), "src/test/fixtures/candidate-d-sheets-dom.json");
type State =
  | "menu"
  | "menuWallet"
  | "menuStealth"
  | "recipient"
  | "recipientRecents"
  | "scan"
  | "scanConsent"
  | "network"
  | "wallet"
  | "confirm"
  | "quote";
const stored = JSON.parse(readFileSync(FIXTURE, "utf8")) as Partial<Record<State, string>>;
const captured: Partial<Record<State, string>> = {};
const update = process.env.UPDATE_FIXTURES === "1";

beforeEach(() => intentAPI.clearQuoteCache());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
afterAll(() => {
  if (update) writeFileSync(FIXTURE, `${JSON.stringify({ ...stored, ...captured }, null, 2)}\n`);
});

/** React's ids renumbered by first appearance (they count every useId). */
const withIds = (html: string): string => {
  const ids = new Map<string, string>();
  return html.replace(/_r_[0-9a-z]+_/g, (id) => {
    if (!ids.has(id)) ids.set(id, `id${ids.size}`);
    return ids.get(id) ?? id;
  });
};

const check = (state: State, element: Element | null): void => {
  if (!element) throw new Error(`nothing to capture for ${state}`);
  captured[state] = element.outerHTML;
  if (!update) expect(withIds(captured[state])).toBe(withIds(stored[state] ?? ""));
};

const panel = async ({ receive = false }: { receive?: boolean } = {}): Promise<void> => {
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(
    <SwapPanel look="candidate-d" onStealthReceive={receive ? () => undefined : undefined} />,
    {
      connected: true,
      walletChainId: 8453,
      tokenBalance: 125_430_000n,
    },
  );
  await screen.findAllByText(
    // The balance line's word is its own span (a phone shows the coin and the amount).
    (_, el) =>
      el?.matches(".cd-balance > span") === true && el.textContent === "Balance: 125.43 USDC",
    {},
    WAIT,
  );
};
const recipientButton = (): HTMLElement => screen.getByRole("button", { name: /^To:/ });

describe("Candidate D sheets fixture", () => {
  it("matches the recipient menu", async () => {
    await panel();
    fireEvent.click(recipientButton());
    await screen.findByRole("menu", {}, WAIT);
    check("menu", document.querySelector(".trade-card__form"));
  });

  it("matches the Stealth recipient menu", async () => {
    await panel({ receive: true });
    fireEvent.click(screen.getByRole("radio", { name: /^Stealth/ }));
    fireEvent.click(recipientButton());
    await screen.findByRole("menuitemradio", { name: "New Stealth address" }, WAIT);
    check("menuStealth", document.querySelector(".trade-card__form"));
  });

  it("matches the menu with a recipient set and no wallet", async () => {
    render(
      <div className="trade-card__form">
        <div className="cd-field">
          <div className="cd-field__head">
            <span className="cd-field__lead">
              <span className="cd-field__label">To</span>
            </span>
            <RecipientMenu
              label="0x2222…2222"
              mode="public"
              current="enter"
              connected={false}
              recipientSet
              disabled={false}
              onChoose={() => undefined}
              triggerRef={{ current: null }}
            />
          </div>
        </div>
      </div>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^To:/ }));
    await screen.findByRole("menuitemradio", { name: "Your wallet" }, WAIT);
    check("menuWallet", document.querySelector(".trade-card__form"));
  });

  it("matches the recipient sub-page", async () => {
    await panel();
    fireEvent.click(recipientButton());
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Enter name or address" }));
    await screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
    check("recipient", document.querySelector(".cd-sheet"));
  });

  it("matches the recipient sub-page with five recent recipients", async () => {
    localStorage.setItem(
      "xochi.swap.recentRecipients",
      JSON.stringify(
        // As a sent payment stores them: a name keeps its address.
        [
          ["contractor-invoices.studio.eth", "7"],
          ["a-very-long-recipient-name.with-subdomain.mismatch.eth", "6"],
          ["0x2222222222222222222222222222222222222222"],
          ["other.eth", "3"],
          ["mira.gwei", "4"],
        ].map(([input, digit]) =>
          digit ? { input, name: input, address: `0x${digit.repeat(40)}` } : { input },
        ),
      ),
    );
    try {
      await panel();
      fireEvent.click(recipientButton());
      fireEvent.click(await screen.findByRole("menuitemradio", { name: "Enter name or address" }));
      const sheet = await screen.findByRole("dialog", { name: "Recipient, To" }, WAIT);
      const recents = within(sheet).getByRole("region", { name: "Recent recipients" });
      expect(within(recents).getAllByRole("button")).toHaveLength(5);
      check("recipientRecents", document.querySelector(".cd-sheet"));
    } finally {
      localStorage.removeItem("xochi.swap.recentRecipients");
    }
  });

  it("matches the zk.money sub-page with its QR scan and camera disclosure", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(
      <RecipientSheet
        selected={null}
        mode="shielded"
        look="candidate-d"
        onSelect={() => undefined}
        onClose={() => undefined}
      />,
    );
    const scan = await screen.findByRole(
      "button",
      { name: "Scan recipient QR code with camera" },
      WAIT,
    );
    check("scan", document.querySelector(".cd-sheet"));
    fireEvent.click(scan);
    await screen.findByText("Scan the recipient's QR code.", {}, WAIT);
    check("scanConsent", document.querySelector(".cd-sheet"));
  });

  it("matches the wallet sheet's network list", async () => {
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<SwapPanel look="candidate-d" />, { connected: true, walletChainId: 31337 });
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: `Wallet ${short} on an unsupported network, details` },
        WAIT,
      ),
    );
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    fireEvent.click(within(sheet).getByRole("button", { name: "Switch network" }));
    await screen.findByRole("dialog", { name: /^Select Network, / }, WAIT);
    check("network", document.querySelector(".cd-sheet"));
  });

  it("matches the wallet sheet and its Disconnect question", async () => {
    await panel();
    const short = `${TEST_ACCOUNT.slice(0, 6)}…${TEST_ACCOUNT.slice(-4)}`;
    fireEvent.click(screen.getByRole("button", { name: `Wallet ${short}, details` }));
    const sheet = await screen.findByRole("dialog", { name: /^Connected Wallet, / }, WAIT);
    check("wallet", document.querySelector(".cd-sheet"));
    fireEvent.click(within(sheet).getByRole("button", { name: "Disconnect" }));
    await screen.findByRole("dialog", { name: /^Disconnect, / }, WAIT);
    check("confirm", document.querySelector(".cd-sheet"));
  });

  it("matches the quote rows with the served layers open", async () => {
    const breakdown: FeeBreakdown = {
      tier: "standard" as FeeBreakdown["tier"],
      assetClass: "stable",
      gasFloor: { amount: "0", usd: "0" },
      solverFeeBps: 10,
      solverFee: "10000",
      priceImpactBps: 0,
      priceImpact: "0",
      venueFeeBps: 12,
      venueFee: "12000",
      routingFeeBps: 0,
      routingFee: "0",
      totalBps: 22,
      totalFee: "22000",
      totalUsd: "0.02",
      surplusSharePct: 15,
    };
    const client = new QueryClient({ defaultOptions: { queries: { enabled: false, gcTime: 0 } } });
    render(
      <QueryClientProvider client={client}>
        <div className="trade-card">
          <QuoteDetails
            quote={
              {
                success: true,
                canSolve: true,
                intentId: "intent",
                quoteId: "quote",
                toAmount: "9978000",
                minToAmount: "9978000",
                xochiFee: "",
                xochiFeeRate: "",
                estimatedGasCost: "",
                expiry: "",
                gasless: true,
                paymentMethod: "permit2",
                costBps: 22,
                settlementOptions: [],
                feeBreakdown: breakdown,
              } as QuoteResponse
            }
            fromAmount="10000000"
            fromSymbol="USDC"
            fromDecimals={6}
            toSymbol="USDT"
            toDecimals={6}
            fromChainId={8453}
            toChainId={42161}
            approval="none"
            settlement="public"
            trustScore={0}
            look="candidate-d"
          />
        </div>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Fee breakdown" }));
    await waitFor(() => expect(document.querySelector(".cd-quote__lines[hidden]")).toBeNull());
    check("quote", document.querySelector(".trade-card"));
  });
});
