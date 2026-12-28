// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { longTailSellerPinsFor, SIMPLE_ACCOUNT_FACTORY } from "@xochi/client";
import { ActivityFeed } from "../../components/ActivityFeed.js";
import { STORAGE_KEYS } from "../../constants.js";
import { publicBalanceTokens } from "../../lib/balances.js";
import { parseWidgetCapabilities } from "../../hooks/useCapabilities.js";
import { FALLBACK_CAPABILITIES } from "../../lib/capabilities.js";
import { listedTokenInfo } from "../../lib/tokenInfo.js";
import { WAIT } from "../../test/waitBudget.js";
import type { SwapActivityItem } from "../../types/activity.js";
import { Trade } from "../Trade.js";
import { previewPlan, previewRouteAvailability } from "../configurator/previewQuote.js";
import { sendTokens } from "../send/addressSend.js";
import { findTokenBySymbol } from "./config.js";
import {
  embedOffer,
  FULL_LOOK,
  legChainAllowed,
  resolveEmbedDefaults,
  restrictOffer,
  stealthOffered,
} from "./embedParams.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

const { flags, host } = vi.hoisted(() => ({
  flags: { btcSol: false, longTail: false, eth: false },
  host: { look: "classic" },
}));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  expandedTradeRoutes: flags,
  LONG_TAIL_DEPLOYMENT: "https://riddler.axol.io",
  get WIDGET_LOOK() {
    return host.look;
  },
}));

const BASE = 8453;
const ARBITRUM = 42161;
const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
const WETH = findTokenBySymbol(BASE, "WETH")!.address;
const INTENT = "11111111-1111-1111-1111-111111111111";

const sale = (
  status: "failed" | "settling" | "completed",
  toAmount = "20490000000000000",
): SwapActivityItem => ({
  id: INTENT,
  type: "swap",
  timestamp: Date.now() - 60_000,
  status: status === "settling" ? "pending" : status,
  intentStatus: status,
  data: {
    fromChainId: ARBITRUM,
    toChainId: BASE,
    fromToken: MAGIC,
    toToken: WETH,
    fromAmount: "1500000000000000000",
    toAmount,
    tier: "Standard",
    feeRate: 0.22,
    txHash: null,
    isCrossChain: true,
  },
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  flags.longTail = false;
  host.look = "classic";
});

it.each([true, false])("Activity names a MAGIC sale and its amount: long-tail %s", async (on) => {
  flags.longTail = on;
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(
    <ActivityFeed
      activities={[sale("failed"), { ...sale("completed", "4000"), id: "2" }]}
      isLoading={false}
      error={null}
      hasMore={false}
      isConnected
      needsSignIn={false}
      isSigningIn={false}
      onSignIn={() => {}}
      onRefresh={() => {}}
      onLoadMore={() => {}}
      onRetrySwap={() => {}}
      embedded
    />,
    { connected: true },
  );
  expect(screen.queryAllByRole("img", { name: "MAGIC on Arbitrum" }).length > 0).toBe(on);
  expect(document.querySelector(".activity-line__amount")?.textContent).toBe(on ? "1.5" : "--");
  // The settled one, opened.
  fireEvent.click(document.querySelectorAll(".activity-line")[1]!);
  expect(document.body.textContent).toContain("<0.000001 WETH received");
});

it.each([true, false])("Retry rebuilds a MAGIC sale: long-tail %s", async (on) => {
  flags.longTail = on;
  vi.stubGlobal("fetch", apiStub({}));
  await renderTrade(
    <SwapPanel
      prefill={{
        nonce: 1,
        fromChainId: ARBITRUM,
        toChainId: BASE,
        fromToken: MAGIC,
        toToken: WETH,
        fromAmount: "1500000000000000000",
      }}
    />,
    { connected: true },
  );
  const pay = document.querySelector<HTMLInputElement>("#swap-pay-amount")!;
  await waitFor(() => expect(pay.value).toBe(on ? "1.5" : ""), WAIT);
  expect(screen.queryByRole("button", { name: "MAGIC - Change token" }) !== null).toBe(on);
  expect(screen.queryByRole("button", { name: "WETH - Change token" }) !== null).toBe(on);
});

it.each([
  [true, "20490000000000000", "0.02049 WETH on Base"],
  [true, "4000", "<0.000001 WETH on Base"],
  [false, "20490000000000000", ""],
])("a reload reopens a MAGIC sale in flight: long-tail %s, paying %s", async (on, paid, text) => {
  flags.longTail = on;
  window.localStorage.setItem(
    `${STORAGE_KEYS.localActivityPrefix}${TEST_ACCOUNT.toLowerCase()}`,
    JSON.stringify([sale("settling", paid)]),
  );
  const fetch = vi.fn(
    apiStub({ "/status": { body: { intent_id: INTENT, status: "settling", terminal: false } } }),
  );
  vi.stubGlobal("fetch", fetch);
  await renderTrade(<SwapPanel />, { connected: true });
  if (on) {
    const sheet = await screen.findByRole("dialog", {}, WAIT);
    expect(sheet.textContent).toContain(text);
    expect(document.querySelector(".token-btn__token")?.textContent).toContain("MAGIC");
  } else {
    await expect(screen.findByRole("dialog", {}, { timeout: 1_000 })).rejects.toThrow();
  }
});

it.each([true, false])("lists MAGIC in the wallet's balances only: long-tail %s", (on) => {
  flags.longTail = on;
  const isMagic = ({ symbol }: { symbol: string }) => symbol === "MAGIC";
  const advertised = {
    tokens: [{ ...FALLBACK_CAPABILITIES.tokens[0]!, symbol: "MAGIC", addresses: { 42161: MAGIC } }],
  };
  expect(publicBalanceTokens().some(isMagic)).toBe(on);
  expect(publicBalanceTokens(advertised).some(isMagic)).toBe(on);
  expect(findTokenBySymbol(ARBITRUM, "MAGIC") !== undefined).toBe(on);
  expect(listedTokenInfo(MAGIC, ARBITRUM)).toEqual(
    on ? { symbol: "MAGIC", decimals: 18 } : undefined,
  );

  expect(FALLBACK_CAPABILITIES.tokens.some(isMagic)).toBe(false);
  expect(sendTokens(ARBITRUM).some(isMagic)).toBe(false);
  // A frame link that names MAGIC, in the Stealth catalog a link can open on.
  for (const state of ["live", "fallback"] as const) {
    const opened = resolveEmbedDefaults(
      { fromChainId: ARBITRUM, sellSymbol: "MAGIC", toChainId: BASE, settlement: "stealth" },
      embedOffer(FALLBACK_CAPABILITIES, state),
    );
    expect([opened.fromToken.symbol, opened.toToken.symbol]).not.toContain("MAGIC");
    const policy = { ...opened, locks: [], fromChains: null, sellTokens: ["MAGIC"] };
    expect(legChainAllowed(policy, "sell", ARBITRUM, { chainId: BASE, symbol: "USDC" })).toBe(on);
  }
});

it.each([true, false])("a host that lists only MAGIC is held to it: long-tail %s", (on) => {
  flags.longTail = on;
  const capabilities = parseWidgetCapabilities({
    spec_version: "0.15.0",
    long_tail_sellers: { [ARBITRUM]: longTailSellerPinsFor("https://riddler.axol.io")[ARBITRUM] },
    chains: [ARBITRUM, BASE].map((chain_id) => ({
      chain_id,
      chain_name: "x",
      vm_type: "evm",
      stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
    })),
    stealth_chains: [BASE],
    tokens: [
      { symbol: "MAGIC", decimals: 18, roles: ["origin"], addresses: { [ARBITRUM]: MAGIC } },
      { symbol: "WETH", decimals: 18, roles: ["destination"], addresses: { [BASE]: WETH } },
    ],
    routes: [
      {
        origin: { chain_id: ARBITRUM, token: "MAGIC", asset_id: MAGIC },
        destination: { kind: "chain", chain_id: BASE, token: "WETH", asset_id: WETH },
        privacy_modes: ["public", "stealth"],
        settlement: "liquidate_then_pay",
        quote: "firm",
        execute: true,
        swap_kinds: ["exact_input"],
      },
    ],
  })!;
  const { lists, ignored } = restrictOffer(embedOffer(capabilities, "live"), {
    sellTokens: ["MAGIC"],
  });
  expect(lists.sellTokens).toEqual(on ? ["MAGIC"] : null);
  expect(Object.keys(ignored)).toEqual(on ? [] : ["sellTokens"]);

  if (!on) return;
  // The configurator's panel asks for no such quote: its request is not a negotiated one.
  const config = resolveEmbedDefaults(
    { sellTokens: ["MAGIC"], amount: "1" },
    embedOffer(capabilities, "live"),
  );
  expect([config.fromToken.symbol, config.toToken.symbol]).toEqual(["MAGIC", "WETH"]);
  expect(stealthOffered(config, capabilities, "live")).toBe(true);
  const inputs = { capabilities, capabilityState: "live", prices: {}, pricesLive: false } as const;
  expect(previewRouteAvailability(config, inputs).status).toBe("available");
  expect(previewPlan(config, inputs)).toMatchObject({ kind: "unconfirmed", reason: "route" });
});

it.each([true, false])(
  "the wallet overview trades held MAGIC into WETH: long-tail %s",
  async (on) => {
    flags.longTail = on;
    host.look = "candidate-d";
    vi.stubGlobal("fetch", apiStub({}));
    await renderTrade(<Trade look={FULL_LOOK} />, { connected: true, tokenBalance: 10n ** 18n });
    fireEvent.click(await screen.findByRole("tab", { name: "Activity" }, WAIT));
    await screen.findByRole("button", { name: /^Trade .* WETH on Arbitrum$/ }, WAIT);
    const row = screen.queryByRole("button", { name: /^Trade .* MAGIC on Arbitrum$/ });
    expect(row !== null).toBe(on);
    if (!row) return;
    fireEvent.click(row);
    await screen.findByRole("button", { name: "MAGIC on Arbitrum - Change token" }, WAIT);
    expect(screen.getByRole("button", { name: /^WETH on .* - Change token$/ })).toBeTruthy();
  },
  15_000,
);
