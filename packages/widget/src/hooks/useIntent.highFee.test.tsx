// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect } from "wagmi/actions";
import { getAddress } from "viem";
import { createSiweMessage } from "viem/siwe";
import { TRON_CHAIN_ID, TRON_USDC } from "@xochi/client";
import { arbitrum, base } from "wagmi/chains";
import { HighFeeReviewCard, highFeeTerms } from "../pages/trade/HighFeeReviewCard.js";
import { findTokenBySymbol } from "../pages/trade/config.js";
import { PreferencesChip } from "../components/preferences/PreferencesChip.js";
import { ResetHighFee } from "../components/preferences/ResetHighFee.js";
import { WalletChip } from "../pages/trade/CandidateDSwap.js";
import { useIntent, type UseIntentParams } from "./useIntent.js";
import { STORAGE_KEYS } from "../constants.js";
import { intentAPI } from "../lib/intentAPI.js";
import { clearWalletSession } from "../lib/walletSession.js";
import {
  createTestWagmiConfig,
  quoteWire,
  stubApi,
  testWrapper,
  TEST_WALLET,
  USDC_BASE,
  type ApiHandler,
} from "../test/intentHarness.js";

const OTHER_WALLET = "0x2222222222222222222222222222222222222222";
const FIRST_TOKEN = "A".repeat(43);
const CHANGED_TOKEN = "B".repeat(43);
const dai = findTokenBySymbol(arbitrum.id, "DAI");
if (!dai) throw new Error("Missing Arbitrum DAI test token");
const DAI_ARBITRUM = dai;

function review(over: Record<string, unknown> = {}) {
  return {
    success: true,
    can_solve: false,
    intent_id: "xi_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    quote_id: "xq_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    expiry: new Date(Date.now() + 30_000).toISOString(),
    error: "Amount too small for this route.",
    error_category: "amount_too_small",
    minimum_amount_usd: 4,
    from_amount: "2000000",
    to_amount: "1950000000000000000",
    min_to_amount: "1940250000000000000",
    estimated_gas_cost: "0.05",
    cost_bps: 250,
    fee_breakdown: {
      tier: "standard",
      asset_class: "stable",
      gas_floor: { amount: "10000", usd: "0.01" },
      solver_fee_bps: 8,
      solver_fee: "1600",
      price_impact_bps: 0,
      price_impact: "0",
      venue_fee_bps: 0,
      venue_fee: "0",
      routing_fee_bps: 0,
      routing_fee: "0",
      total_fee: "50000",
      total_bps: 250,
      total_usd: "0.05",
      surplus_share_pct: 0,
    },
    fee_denomination: "origin",
    settlement_options: [],
    high_fee_acknowledgement_required: true,
    high_fee_acknowledgement_token: FIRST_TOKEN,
    high_fee_acknowledgement_expires_at: Math.floor(Date.now() / 1000) + 300,
    high_fee_policy_version: 1,
    ...over,
  };
}

function walletSession(wallet = TEST_WALLET as string) {
  sessionStorage.setItem(
    STORAGE_KEYS.walletSession,
    JSON.stringify({ wallet, token: "wallet.session.jwt" }),
  );
}

async function setup(
  handler: ApiHandler,
  enableHighFeeAcknowledgement = true,
  authenticated = true,
  route?: Pick<UseIntentParams, "fromChainId" | "fromToken">,
) {
  const config = createTestWagmiConfig();
  const api = stubApi(handler);
  const { result, rerender } = renderHook(
    (over: Partial<UseIntentParams>) =>
      useIntent({
        fromChainId: base.id,
        toChainId: arbitrum.id,
        fromToken: USDC_BASE,
        toToken: DAI_ARBITRUM.address,
        settlementPreference: "public",
        settlementAuthorized: true,
        enableHighFeeAcknowledgement,
        ...route,
        ...over,
      }),
    { wrapper: testWrapper(config), initialProps: {} },
  );
  await act(async () => {
    await connect(config, { connector: config.connectors[0] });
  });
  const provider = (await config.connectors[0].getProvider()) as {
    request: (...args: unknown[]) => unknown;
  };
  const walletRequest = vi.spyOn(provider, "request");
  if (authenticated) walletSession();
  act(() => result.current.requestQuote("2000000"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(600);
  });
  const accept = async () => {
    const currentReview = result.current.highFeeReview;
    if (!currentReview) throw new Error("Missing high-fee review");
    await act(async () => {
      result.current.acknowledgeHighFee(currentReview);
    });
  };
  return { api, config, result, rerender, accept, walletRequest };
}

beforeEach(() => {
  intentAPI.clearQuoteCache();
  sessionStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("wallet high-fee preference", () => {
  it("keeps authenticated preview economics without prompting for an acknowledgement", async () => {
    const {
      intent_id,
      quote_id,
      high_fee_acknowledgement_token,
      high_fee_acknowledgement_expires_at,
      high_fee_policy_version,
      ...economics
    } = review();
    const { api, result, walletRequest } = await setup(
      () => ({ ...economics, preview: true }),
      true,
      true,
      { fromChainId: TRON_CHAIN_ID, fromToken: TRON_USDC.address },
    );
    expect(api.quotes).toHaveLength(1);
    expect(api.quotes[0]).toMatchObject({
      body: { preview: true },
      headers: { authorization: "Bearer wallet.session.jwt" },
    });
    expect(api.quotes[0].body).not.toHaveProperty("high_fee_acknowledgement_token");
    expect(result.current.quote).toMatchObject({
      preview: true,
      canSolve: false,
      fromAmount: "2000000",
      toAmount: "1950000000000000000",
      minToAmount: "1940250000000000000",
      estimatedGasCost: "0.05",
      costBps: 250,
    });
    expect(result.current.highFeeReview).toBeUndefined();
    expect(result.current.canSign).toBe(false);
    expect(result.current.canAllocateDepositRoute).toBe(false);
    expect(walletRequest.mock.calls.some(([input]) => JSON.stringify(input).includes("sign"))).toBe(
      false,
    );
  });

  it("holds the decline without a signature or token submission until the user accepts", async () => {
    const { api, result, walletRequest, accept } = await setup((_call, index) =>
      index === 0 ? review() : quoteWire(),
    );
    expect(result.current.status).toBe("failed");
    expect(result.current.canSign).toBe(false);
    expect(result.current.highFeeReview?.quote).toMatchObject({
      toAmount: "1950000000000000000",
      minToAmount: "1940250000000000000",
      estimatedGasCost: "0.05",
      feeBreakdown: { priceImpactBps: 0, totalFee: "50000" },
    });
    expect(JSON.stringify(result.current)).not.toContain(FIRST_TOKEN);
    expect(api.quotes).toHaveLength(1);
    expect(api.quotes[0].body).not.toHaveProperty("high_fee_acknowledgement_token");

    await accept();
    expect(api.quotes[1].body).toEqual({
      ...api.quotes[0].body,
      high_fee_acknowledgement_token: FIRST_TOKEN,
    });
    expect(api.quotes[1].headers.authorization).toBe("Bearer wallet.session.jwt");
    expect(result.current.status).toBe("quoted");
    expect(result.current.canSign).toBe(true);
    expect(result.current.highFeeReview).toBeUndefined();
    expect(api.calls.every(({ url }) => url.endsWith("/api/intent/quote"))).toBe(true);
    expect(walletRequest.mock.calls.some(([input]) => JSON.stringify(input).includes("sign"))).toBe(
      false,
    );

    await act(async () => {
      result.current.refreshQuote(true);
    });
    expect(api.quotes).toHaveLength(3);
    expect(api.quotes[2].body).not.toHaveProperty("high_fee_acknowledgement_token");
    expect(result.current.highFeeReview).toBeUndefined();
  });

  it("discloses exact terms and sends nothing when the user declines", async () => {
    const { api, result } = await setup(() => review());
    const offer = result.current.highFeeReview;
    const origin = findTokenBySymbol(base.id, "USDC");
    const destination = DAI_ARBITRUM;
    if (!offer || !origin || !destination) throw new Error("Missing test review terms");
    const terms = highFeeTerms(offer.quote, origin, destination);
    if (!terms) throw new Error("Missing review amounts");
    const dismissed = vi.fn();
    render(
      <HighFeeReviewCard
        highFeeReview={offer}
        reviewedTerms={terms}
        acknowledge={result.current.acknowledgeHighFee}
        signIn={result.current.signInForHighFeeReview}
        loading={false}
        dismiss={dismissed}
      />,
    );

    // No explanatory lines (item 527): the title, the terms and the actions.
    expect(screen.queryByText("Allow high-fee quotes for this wallet for 90 days.")).toBeNull();
    expect(screen.queryByText("You’ll confirm the trade separately.")).toBeNull();
    expect(screen.getByText("$0.05")).toBeTruthy();
    // One fee row (item 527): the all-in figure, not a second breakdown total.
    expect(screen.queryByText("0.05 USDC")).toBeNull();
    expect(screen.getByText("1.95 DAI")).toBeTruthy();
    expect(screen.getByText("1.9402 DAI")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(dismissed).toHaveBeenCalledOnce();
    expect(api.quotes).toHaveLength(1);
    expect(result.current.canSign).toBe(false);
  });

  it("formats 18-decimal review amounts like the quote headline", async () => {
    const { result } = await setup(() =>
      review({ to_amount: "1953456789012345678", min_to_amount: "1940251234567890123" }),
    );
    const offer = result.current.highFeeReview;
    const origin = findTokenBySymbol(base.id, "USDC");
    if (!offer || !origin) throw new Error("Missing test review terms");
    expect(highFeeTerms(offer.quote, origin, DAI_ARBITRUM)).toMatchObject({
      pay: "2 USDC",
      receive: "1.9534 DAI",
      minimum: "1.9402 DAI",
      receiveField: "1.9534",
    });
  });

  it("holds an open review against identical re-requests until it is dismissed", async () => {
    const { api, result } = await setup(() => review());
    const offer = result.current.highFeeReview;
    if (!offer) throw new Error("Missing high-fee review");
    const again = async () => {
      act(() => result.current.requestQuote("2000000"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
    };
    await again();
    await again();
    expect(api.quotes).toHaveLength(1);
    expect(result.current.highFeeReview).toBe(offer);

    act(() => result.current.dismissHighFeeReview(offer));
    await again();
    expect(api.quotes).toHaveLength(2);
  });

  describe("lifts the hold on an identical re-request", () => {
    const again = async (result: { current: ReturnType<typeof useIntent> }) => {
      act(() => result.current.requestQuote("2000000"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(600);
      });
    };

    it("after an acknowledgement", async () => {
      const { api, result, accept } = await setup((_call, index) =>
        index === 0 ? review() : quoteWire(),
      );
      await again(result);
      expect(api.quotes).toHaveLength(1);
      await accept();
      expect(api.quotes).toHaveLength(2);
      expect(result.current.highFeeReview).toBeUndefined();
      await again(result);
      expect(api.quotes).toHaveLength(3);
    });

    it("after a trade change", async () => {
      const { api, result, rerender } = await setup(() => review());
      rerender({ slippageBps: 100 });
      await again(result);
      expect(api.quotes).toHaveLength(2);
      expect(api.quotes[1].body?.slippage_bps).toBe(100);
    });

    it("after a wallet switch", async () => {
      const { api, result, config } = await setup(() => review());
      await act(async () => {
        config.connectors[0].onAccountsChanged([OTHER_WALLET]);
      });
      await again(result);
      expect(api.quotes).toHaveLength(2);
    });

    it("after logout", async () => {
      const { api, result } = await setup(() => review());
      expect(result.current.highFeeReview).toBeDefined();
      act(() => clearWalletSession());
      await again(result);
      expect(api.quotes).toHaveLength(2);
    });

    it("once the review expires", async () => {
      const { api, result } = await setup(() =>
        review({
          expiry: new Date(Date.now() + 60_000).toISOString(),
          high_fee_acknowledgement_expires_at: Math.floor(Date.now() / 1000) + 5,
        }),
      );
      await again(result);
      expect(api.quotes).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      await again(result);
      expect(api.quotes).toHaveLength(2);
    });
  });

  it("never renders a non-zero amount below display precision as 0", async () => {
    const { result } = await setup(() =>
      review({ to_amount: "400000000000", min_to_amount: "300000000000" }),
    );
    const offer = result.current.highFeeReview;
    const origin = findTokenBySymbol(base.id, "USDC");
    if (!offer || !origin) throw new Error("Missing test review terms");
    expect(highFeeTerms(offer.quote, origin, DAI_ARBITRUM)).toMatchObject({
      receive: "<0.000001 DAI",
      minimum: "<0.000001 DAI",
      receiveField: "<0.000001",
    });
  });

  it("re-quotes a changed amount while a review is open", async () => {
    const { api, result } = await setup(() => review());
    expect(result.current.highFeeReview).toBeDefined();
    act(() => result.current.requestQuote("3000000"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(api.quotes).toHaveLength(2);
    expect(api.quotes[1].body?.from_amount).toBe("3000000");
  });

  it("replaces changed terms and waits for another acknowledgement", async () => {
    const { api, result, accept } = await setup((_call, index) =>
      index === 0
        ? review()
        : index === 1
          ? review({
              to_amount: "1940000000000000000",
              min_to_amount: "1930300000000000000",
              estimated_gas_cost: "0.06",
              high_fee_acknowledgement_token: CHANGED_TOKEN,
            })
          : quoteWire(),
    );
    const first = result.current.highFeeReview;
    await accept();
    expect(result.current.highFeeReview?.quote).toMatchObject({
      toAmount: "1940000000000000000",
      estimatedGasCost: "0.06",
    });
    expect(result.current.canSign).toBe(false);
    await act(async () => {
      if (first) result.current.acknowledgeHighFee(first);
    });
    expect(api.quotes).toHaveLength(2);
    await accept();
    expect(api.quotes[2].body?.high_fee_acknowledgement_token).toBe(CHANGED_TOKEN);
  });

  it("gets fresh terms without sending a locally expired token", async () => {
    const { api, result, accept } = await setup((_call, index) =>
      index === 0
        ? review({ high_fee_acknowledgement_expires_at: Math.floor(Date.now() / 1000) + 2 })
        : review({ high_fee_acknowledgement_token: CHANGED_TOKEN }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await accept();
    expect(api.quotes[1].body).not.toHaveProperty("high_fee_acknowledgement_token");
    expect(result.current.highFeeReview).toBeDefined();
    expect(result.current.canSign).toBe(false);
  });

  it.each(["high_fee_review_expired", "high_fee_review_invalid"])(
    "replaces a server-rejected token (%s)",
    async (category) => {
      const { api, result, accept } = await setup((_call, index) =>
        index === 0
          ? review()
          : index === 1
            ? Response.json(
                { error: "Review no longer valid", error_category: category },
                { status: 409 },
              )
            : review({ high_fee_acknowledgement_token: CHANGED_TOKEN }),
      );
      await accept();
      expect(api.quotes).toHaveLength(3);
      expect(api.quotes[2].body).not.toHaveProperty("high_fee_acknowledgement_token");
      expect(result.current.highFeeReview).toBeDefined();
      expect(result.current.canSign).toBe(false);
    },
  );

  it("invalidates the review when the wallet changes", async () => {
    const { api, result, config } = await setup(() => review());
    const previous = result.current.highFeeReview;
    expect(previous).toBeDefined();
    await act(async () => {
      config.connectors[0].onAccountsChanged([OTHER_WALLET]);
    });
    expect(result.current.highFeeReview).toBeUndefined();
    await act(async () => {
      if (previous) result.current.acknowledgeHighFee(previous);
    });
    expect(api.quotes.every(({ body }) => body?.high_fee_acknowledgement_token === undefined)).toBe(
      true,
    );
  });

  it("keeps the host setting off and preserves actual floor refusals", async () => {
    const disabled = await setup(() => review(), false);
    expect(disabled.result.current.highFeeReview).toBeUndefined();
    cleanup();
    const floor = await setup(() =>
      review({
        error_category: "amount_below_floor",
        high_fee_acknowledgement_required: undefined,
        high_fee_acknowledgement_token: undefined,
        high_fee_acknowledgement_expires_at: undefined,
        high_fee_policy_version: undefined,
      }),
    );
    expect(floor.result.current.highFeeReview).toBeUndefined();
    expect(floor.result.current.canSign).toBe(false);
    expect(floor.result.current.quote?.errorCategory).toBe("amount_below_floor");
  });

  it("uses the wallet settings reset and needs fresh consent on the next high-fee quote", async () => {
    let saved = false;
    const { api, result, config, accept } = await setup(({ method, body }) => {
      if (method === "DELETE") {
        const reset = saved;
        saved = false;
        return { success: true, reset, policy_version: 1 };
      }
      if (body?.high_fee_acknowledgement_token === FIRST_TOKEN) saved = true;
      return saved ? quoteWire() : review();
    });
    await accept();
    await act(async () => {
      result.current.refreshQuote(true);
    });
    expect(result.current.status).toBe("quoted");
    expect(api.quotes[2].body).not.toHaveProperty("high_fee_acknowledgement_token");

    render(<PreferencesChip walletSettings />, { wrapper: testWrapper(config) });
    fireEvent.click(screen.getByRole("button", { name: "Wallet preferences" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reset high-fee preference" }));
    });

    expect(screen.getByRole("status").textContent).toBe(
      "High-fee preference cleared for this wallet.",
    );
    expect(api.calls.find(({ method }) => method === "DELETE")).toMatchObject({
      url: expect.stringMatching(/\/api\/user\/high-fee-acknowledgement$/),
      headers: { authorization: "Bearer wallet.session.jwt" },
    });

    await act(async () => {
      result.current.refreshQuote(true);
    });
    expect(result.current.highFeeReview).toBeDefined();
    expect(result.current.canSign).toBe(false);
  });

  it("keeps the reset in a host-owned wallet chip's sheet, with no extra pill (item 527)", async () => {
    const { config } = await setup(() => review());
    const { container } = render(<PreferencesChip />, { wrapper: testWrapper(config) });
    expect(container.textContent).toBe("");
    cleanup();

    render(
      <WalletChip
        address={TEST_WALLET}
        hostOwnsWallet
        settings={<ResetHighFee address={TEST_WALLET} />}
      />,
      { wrapper: testWrapper(config) },
    );
    expect(screen.queryByRole("button", { name: "Disconnect wallet" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Wallet 0x.*, details$/ }));
    expect(screen.getByRole("button", { name: /Reset high-fee preference/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull();
  });

  it("waits for a separate sign-in action before sending a wallet acknowledgement", async () => {
    const { api, result, walletRequest } = await setup(
      ({ url, headers, body }) => {
        if (body?.method === "eth_sign") {
          return { jsonrpc: "2.0", id: body.id, result: `0x${"11".repeat(64)}1b` };
        }
        if (url.endsWith("/challenge")) {
          const origin = new URL(String(body?.origin));
          const nonce = "walletnonce1";
          return {
            nonce,
            message: createSiweMessage({
              address: getAddress(String(body?.wallet)),
              chainId: Number(body?.chain_id),
              domain: origin.host,
              uri: origin.origin,
              version: "1",
              nonce,
              issuedAt: new Date(),
              expirationTime: new Date(Date.now() + 300_000),
            }),
          };
        }
        if (url.endsWith("/verify")) return { wallet: TEST_WALLET, token: "wallet.session.jwt" };
        return headers.authorization
          ? review()
          : review({
              high_fee_acknowledgement_token: undefined,
              high_fee_acknowledgement_expires_at: undefined,
              high_fee_policy_version: undefined,
            });
      },
      true,
      false,
    );
    const current = result.current.highFeeReview;
    if (!current) throw new Error("Missing initial review");
    expect(current.needsSignIn).toBe(true);
    await act(async () => {
      result.current.acknowledgeHighFee(current);
    });
    expect(api.quotes).toHaveLength(1);
    expect(walletRequest.mock.calls.some(([input]) => JSON.stringify(input).includes("sign"))).toBe(
      false,
    );

    await act(async () => {
      expect(await result.current.signInForHighFeeReview(current)).toBe(true);
    });
    expect(api.calls.filter(({ body }) => body?.method === "eth_sign")).toHaveLength(1);
    expect(api.quotes).toHaveLength(2);
    expect(api.quotes[1].body).not.toHaveProperty("high_fee_acknowledgement_token");
    expect(result.current.highFeeReview?.needsSignIn).toBe(false);
    expect(result.current.canSign).toBe(false);
  });
});
