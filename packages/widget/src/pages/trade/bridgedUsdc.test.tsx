// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetsStrip } from "../../components/AssetsStrip.js";
import { supportedOriginCopy } from "../../lib/errorCategory.js";
import { TokenPicker } from "../../components/TokenPicker.js";
import { TokenSearchModal } from "../../components/TokenSearchModal.js";
import { parseWidgetCapabilities } from "../../hooks/useCapabilities.js";
import { listLocalSends, upsertLocalSend } from "../../lib/localSends.js";
import { formatMarketRate } from "../../lib/priceImpact.js";
import { showHistoryWhenReady } from "../../test/history.js";
import { WAIT } from "../../test/waitBudget.js";
import { Trade } from "../Trade.js";
import { findTokenBySymbol } from "./config.js";
import { embedOffer, FULL_LOOK, swapToBaseUsdcHref } from "./embedParams.js";
import { apiStub, renderTrade, TEST_ACCOUNT } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

Element.prototype.scrollIntoView = () => {};

const token = {
  symbol: "USDC_E",
  address: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
  name: "Bridged USD Coin",
  chainId: 42161 as const,
  decimals: 6,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState({}, "", "/");
});

it.each([
  ["classic", TokenSearchModal],
  ["candidate-d", TokenPicker],
] as const)("finds the USDC.e row by either spelling in %s", (_, Picker) => {
  const onSelect = vi.fn();
  render(
    <Picker
      open
      onClose={() => {}}
      onSelect={onSelect}
      chainIds={[42161]}
      tokensByChain={new Map([[42161, [token]]])}
      initialChainId={42161}
      selectedToken={token}
      classify={() => ({ state: "available" })}
      side="From"
    />,
  );
  const input = screen.getByRole("textbox", { name: /Search tokens/ });
  for (const value of ["usdc", "USDC_E", "USDC.e"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText("USDC.e")).toBeTruthy();
  }
  fireEvent.click(screen.getByText("USDC.e"));
  expect(onSelect.mock.calls[0]?.[0]).toMatchObject({ symbol: "USDC_E" });
});

it("uses the display label on the market rate line", () => {
  expect(formatMarketRate(1, token.symbol, "USDC")).toBe("1 USDC.e ≈ 1 USDC");
});

it("keeps the original deployment in quotes, funding links and saved Activity", async () => {
  const base = findTokenBySymbol(8453, "USDC")!;
  const capabilities = {
    chains: [42161, 8453].map((chain_id) => ({ chain_id, vm_type: "evm" })),
    tokens: [token, base].map((t) => ({
      symbol: t.symbol,
      roles: ["origin", "destination"],
      decimals: 6,
      addresses: { [t.chainId]: t.address },
    })),
    routes: [
      {
        origin: { chain_id: 42161, token: token.symbol },
        destination: { kind: "chain", chain_id: 8453, token: "USDC" },
        privacy_modes: ["public"],
      },
    ],
  };
  const offer = embedOffer(parseWidgetCapabilities(capabilities)!, true);
  const link = swapToBaseUsdcHref("", offer);
  expect(new URLSearchParams(link).get("sell")).toBe("USDC_E");
  const quote = vi.fn((_body: unknown) => ({ error: "Unavailable" }));
  vi.stubGlobal(
    "fetch",
    apiStub({
      "/api/capabilities": { body: { source: "live", capabilities } },
      "/api/intent/quote": { answer: quote, status: 503 },
    }),
  );
  window.history.replaceState({}, "", link);
  const view = await renderTrade(
    <>
      <AssetsStrip />
      <SwapPanel />
    </>,
    {
      connected: true,
      walletChainId: 42161,
      tokenBalance: 100_000_000n,
    },
  );
  expect(
    await screen.findByTitle("Tokens Xochi can send: USDC.e and USDC.", {}, WAIT),
  ).toBeTruthy();
  expect(supportedOriginCopy(offer.originSymbols)).toBe(
    "Only USDC.e and USDC can be sent to a different chain.",
  );
  expect(offer.originSymbols).toEqual(["USDC_E", "USDC"]);
  fireEvent.change(document.querySelector("#swap-pay-amount")!, { target: { value: "25" } });
  // The quote identifies the token by contract address, not ticker.
  await waitFor(
    () => expect(quote.mock.calls[0]?.[0]).toMatchObject({ from_token: token.address }),
    WAIT,
  );
  view.unmount();
  window.history.replaceState({}, "", "/");
  const hash = "0x" + "12".repeat(32);
  upsertLocalSend(TEST_ACCOUNT, {
    id: hash,
    type: "send",
    timestamp: Date.now(),
    status: "completed",
    data: {
      chainId: 42161,
      token: token.address,
      symbol: token.symbol,
      decimals: 6,
      amount: "123456789123456789",
      recipient: TEST_ACCOUNT,
      txHash: hash,
    },
  });
  await renderTrade(
    <Trade look={FULL_LOOK} hostConnection={null} embed={{ initialTab: "activity" }} />,
    { connected: true },
  );
  await showHistoryWhenReady();
  fireEvent.click(await screen.findByRole("button", { name: /USDC\.e on Arbitrum/ }, WAIT));
  expect(document.querySelector(".activity-open")?.textContent).toContain("USDC.e");
  expect(listLocalSends(TEST_ACCOUNT)[0]?.data.symbol).toBe("USDC_E");
});
