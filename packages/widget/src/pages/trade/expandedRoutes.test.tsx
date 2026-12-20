// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BITCOIN_MAINNET_CHAIN_ID as BTC, SOLANA_MAINNET_CHAIN_ID as SOL } from "@xochi/client";
import { XOCHI_TYPES, NATIVE_ETH_ASSET_ID, PERMIT2_ADDRESS, PERMIT2_TYPES } from "@xochi/signer";
import { anonymousIntentAPI, intentAPI } from "../../lib/intentAPI.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT } from "../../test/waitBudget.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { findTokenBySymbol } from "./config.js";
import { apiStub, renderTrade } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

const { flags, sellers } = vi.hoisted(() => ({
  flags: { btcSol: false, longTail: false, eth: false },
  sellers: {} as Partial<
    Record<number, { seller: string; valid_from: number; valid_until: number }[]>
  >,
}));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  expandedTradeRoutes: flags,
  LONG_TAIL_SELLERS: sellers,
}));

const BASE = 8453;
const ARBITRUM = 42161;
const fromAsset = findTokenBySymbol(BASE, "USDC")!.address;
const toAsset = findTokenBySymbol(ARBITRUM, "USDC")!.address;
const weth = findTokenBySymbol(ARBITRUM, "WETH")!.address;
const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
const activeSeller = () => [
  {
    seller: SELLER,
    valid_from: Math.floor(Date.now() / 1000) - 60,
    valid_until: Math.floor(Date.now() / 1000) + 600,
  },
];
const SELLER = "0x2222222222222222222222222222222222222222";
const bitcoinRecipient = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const id = "22222222-2222-2222-2222-222222222222";
const origin = { chain_id: BASE, token: "USDC" };
const legacy = {
  origin,
  destination: { kind: "chain", chain_id: ARBITRUM, token: "USDC" },
  privacy_modes: ["public"],
};
const payout = (
  chainId: number,
  token: string,
  assetId: string,
  quote: "firm" | "preview" = "firm",
  execute = true,
) => ({
  origin: { ...origin, asset_id: fromAsset },
  destination: { kind: "chain", chain_id: chainId, token, asset_id: assetId },
  privacy_modes: ["public"],
  settlement: chainId === ARBITRUM ? "inventory" : "provider_route",
  quote,
  execute,
  swap_kinds: ["exact_input"],
});
const asset = (
  symbol: string,
  chain: number,
  address: string,
  decimals: number,
  native: boolean,
) => ({
  symbol,
  addresses: { [chain]: address },
  decimals,
  native,
  roles: ["destination"],
});
const fixture = (routes: unknown[], spec = "0.15.0") => ({
  source: "live",
  capabilities: {
    spec_version: spec,
    chains: [
      { chain_id: BASE, chain_name: "Base", vm_type: "evm" },
      { chain_id: ARBITRUM, chain_name: "Arbitrum", vm_type: "evm" },
      { chain_id: BTC, chain_name: "Bitcoin", vm_type: "utxo", address_format: "bech32" },
      { chain_id: SOL, chain_name: "Solana", vm_type: "svm", address_format: "base58" },
    ],
    tokens: [
      {
        ...asset("USDC", BASE, fromAsset, 6, false),
        roles: ["origin", "destination"],
        addresses: { [BASE]: fromAsset, [ARBITRUM]: toAsset },
      },
      {
        ...asset("MAGIC", BASE, MAGIC, 18, false),
        roles: ["origin"],
        origin_class: "long_tail",
        pull_methods: { [BASE]: "permit2" },
      },
      asset("ETH", ARBITRUM, NATIVE_ETH_ASSET_ID, 18, true),
      asset("WETH", ARBITRUM, weth, 18, false),
      asset("BTC", BTC, "native", 8, true),
      asset("SOL", SOL, "native", 9, true),
    ],
    routes: [
      spec === "0.15.0"
        ? {
            ...legacy,
            origin: { ...origin, asset_id: fromAsset },
            destination: { ...legacy.destination, asset_id: toAsset },
            settlement: "inventory",
            quote: "firm",
            execute: true,
          }
        : legacy,
      ...routes,
    ],
  },
});

function RefreshCapabilities() {
  const { retry, isLive } = useCapabilities();
  return (
    <button onClick={retry} data-live={isLive}>
      Reload capabilities
    </button>
  );
}

const pay = () => document.querySelector<HTMLInputElement>("#swap-pay-amount")!;
const submit = () => document.querySelector<HTMLButtonElement>(".submit-btn")!;
const network = (name: string) =>
  screen.getByRole("button", { name: `On ${name} - Change network` });

function firm(request: Record<string, unknown>, fields: Record<string, unknown> = {}) {
  const deadline = Math.floor(Date.now() / 1000) + 60;
  const amount = "204900";
  return quoteWire({
    quote_kind: "firm",
    quote_id: id,
    to_amount: amount,
    guaranteed_to_amount: amount,
    expected_to_amount: "207000",
    delivery: "at_least",
    expires_at: deadline,
    expiry: new Date(deadline * 1000).toISOString(),
    recipient_address: request.recipient_address,
    route_cost: { status: "ok", bps: 185, prices_observed_at: deadline - 60 },
    market_impact: { status: "ok", bps: 64, prices_observed_at: deadline - 60 },
    eip712: {
      domain: { name: "Xochi", version: "3", chainId: request.from_chain_id },
      types: XOCHI_TYPES,
      primaryType: "XochiIntent",
      message: {
        quoteId: id,
        wallet: request.wallet,
        fromChainId: request.from_chain_id,
        toChainId: request.to_chain_id,
        fromToken: request.from_token,
        toToken: request.to_token,
        fromAmount: request.from_amount,
        toAmount: amount,
        recipient: request.recipient_address ?? request.wallet,
        settlementPreference: request.settlement_preference,
        deadline,
      },
    },
    ...fields,
  });
}

async function setup(
  rows: unknown[],
  answer = (request: Record<string, unknown>) => firm(request),
  spec?: string,
  initialSettlement: "public" | "stealth" = "public",
) {
  let capabilities = fixture(rows, spec);
  const quotes: Record<string, unknown>[] = [];
  const reads: string[] = [];
  const executions: unknown[] = [];
  const quoteUrls: string[] = [];
  const walletMethods: string[] = [];
  const stub = apiStub(
    {
      "/api/capabilities": { answer: () => capabilities },
      "/api/intent/quote": {
        answer: (request) => {
          quotes.push(request as Record<string, unknown>);
          return answer(request as Record<string, unknown>);
        },
      },
      "/api/intent/execute": {
        answer: (request) => {
          executions.push(request);
          return {
            success: true,
            intent_id: "11111111-1111-1111-1111-111111111111",
            status: "executing",
          };
        },
      },
      "/status": {
        body: {
          intent_id: "11111111-1111-1111-1111-111111111111",
          status: "settling",
          terminal: false,
        },
      },
    },
    {
      onWalletRpc: (method) => walletMethods.push(method),
      walletResults: { eth_signTypedData_v4: `0x${"11".repeat(65)}` },
    },
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/capabilities")) reads.push(url);
    if (url.includes("/api/intent/quote")) quoteUrls.push(url);
    return stub(input, init).then((response) => {
      Object.defineProperty(response, "url", { value: url });
      return response;
    });
  });
  await renderTrade(
    <>
      <RefreshCapabilities />
      <SwapPanel
        prefill={{
          nonce: 1,
          fromChainId: BASE,
          toChainId: ARBITRUM,
          fromToken: fromAsset,
          toToken: toAsset,
          fromAmount: "",
          settlement: initialSettlement,
        }}
      />
    </>,
    { connected: true, walletChainId: BASE, tokenBalance: 10n ** 12n },
  );
  await waitFor(
    () =>
      expect(screen.getByRole("button", { name: "Reload capabilities" }).dataset.live).toBe("true"),
    WAIT,
  );

  return {
    quotes,
    quoteUrls,
    reads,
    executions,
    walletMethods,
    refresh: (next: unknown[]) => {
      capabilities = fixture(next, spec);
      fireEvent.click(screen.getByRole("button", { name: "Reload capabilities" }));
    },
  };
}

async function chooseBitcoin() {
  await waitFor(() => {
    const button = network("Arbitrum");
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
  }, WAIT);
  fireEvent.click(network("Arbitrum"));
  const bitcoin = await screen.findByRole("button", { name: "Bitcoin" }, WAIT);
  fireEvent.click(bitcoin);
  return await screen.findByLabelText("Bitcoin recipient address", {}, WAIT);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Object.assign(flags, { btcSol: false, longTail: false, eth: false });
  delete sellers[BASE];
  delete sellers[ARBITRUM];
  intentAPI.clearQuoteCache();
  anonymousIntentAPI.clearQuoteCache();
});

it.each(["off", "older", "missing asset", "ambiguous"] as const)(
  "preserves the legacy picker with %s expanded authority",
  async (kind) => {
    flags.btcSol = kind !== "off";
    const route = payout(BTC, "BTC", "native");
    const rows =
      kind === "missing asset"
        ? [{ ...route, destination: { ...route.destination, asset_id: undefined } }]
        : kind === "ambiguous"
          ? [route, route]
          : [route];
    const { reads } = await setup(rows, undefined, kind === "older" ? "0.14.0" : undefined);
    fireEvent.click(network("Arbitrum"));
    expect(screen.queryByRole("button", { name: "Bitcoin" })).toBeNull();
    expect(screen.getByRole("button", { name: "Arbitrum" })).toBeTruthy();
    expect(reads[0]?.includes("spec_version=0.15")).toBe(kind !== "off");
  },
);

it("uses the connected preview path without a firm request or minimum", async () => {
  flags.btcSol = true;
  const { quotes, quoteUrls, executions } = await setup(
    [payout(BTC, "BTC", "native", "preview", false)],
    (request) => {
      const expires = Math.floor(Date.now() / 1000) + 60;
      return quoteWire({
        preview: true,
        quote_kind: "preview",
        to_amount: "204900",
        expected_to_amount: "204900",
        expires_at: expires,
        expiry: new Date(expires * 1000).toISOString(),
        recipient_address: request.recipient_address,
      });
    },
  );
  const recipient = await chooseBitcoin();
  fireEvent.change(recipient, { target: { value: bitcoinRecipient } });
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(
    () => expect(screen.getByText("Indicative payout 0.002049 BTC")).toBeTruthy(),
    WAIT,
  );
  expect(quotes).toHaveLength(1);
  expect(quoteUrls[0]).toContain("?spec_version=0.15");
  expect(quotes[0]).toMatchObject({
    preview: true,
    to_token: "native",
    settlement_preference: "public",
  });
  expect(quotes[0]).not.toHaveProperty("wallet");
  expect(screen.queryByText(/Minimum payout/)).toBeNull();
  expect(submit().disabled).toBe(true);
  expect(executions).toEqual([]);
});

const longTail = (quote: "preview" | "firm", execute = quote === "firm") => ({
  ...payout(ARBITRUM, "USDC", toAsset, quote, execute),
  origin: { chain_id: BASE, token: "MAGIC", asset_id: MAGIC },
  settlement: "liquidate_then_pay",
});

async function chooseToken(symbol: string, side: "pay" | "receive") {
  const buttons = screen.getAllByRole("button", { name: "USDC - Change token" });
  fireEvent.click(buttons[side === "pay" ? 0 : buttons.length - 1]!);
  const picker = screen.getByRole("dialog");
  const row = await waitFor(() => {
    const match = Array.from(
      picker.querySelectorAll<HTMLButtonElement>(".token-search-row[aria-disabled]"),
    ).find((item) => item.querySelector(".token-search-row-symbol")?.textContent === symbol);
    expect(match?.getAttribute("aria-disabled")).toBe("false");
    return match!;
  }, WAIT);
  fireEvent.click(row);
}

it("keeps a private selection after selecting a public-only long-tail origin", async () => {
  flags.longTail = true;
  const { quotes, walletMethods } = await setup(
    [longTail("preview")],
    undefined,
    undefined,
    "stealth",
  );
  // The origin remains available to select while the privacy choice stays Stealth.
  await chooseToken("MAGIC", "pay");
  vi.useFakeTimers();
  fireEvent.change(pay(), { target: { value: "100" } });
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole("button", { name: "MAGIC - Change token" })).toBeTruthy();
  expect(quotes).toEqual([]);
  expect(submit().disabled).toBe(true);
  expect(walletMethods).not.toContain("eth_signTypedData_v4");
});

function longTailFirm(request: Record<string, unknown>, spender = SELLER) {
  const offer = firm(request, { expected_to_amount: "204900", delivery: "exact" });
  return {
    ...offer,
    payment_method: "permit2",
    // Well-formed SPEC 0.18 terms, so the refusal under test is the seller's.
    execution_order: "atomic_sale",
    min_sale_proceeds: {
      chain_id: BASE,
      asset_id: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      decimals: 6,
      amount: "210000",
    },
    pull_authorization: {
      primaryType: "PermitWitnessTransferFrom",
      types: PERMIT2_TYPES,
      domain: { name: "Permit2", chainId: BASE, verifyingContract: PERMIT2_ADDRESS },
      message: {
        permitted: { token: MAGIC, amount: request.from_amount },
        spender,
        nonce: "1",
        witness: { orderId: `0x${"11".repeat(32)}` },
        deadline: offer.expires_at,
      },
    },
  };
}

it.each(["unpinned", "wrong chain", "wrong seller"] as const)(
  "rejects a firm long-tail pull with %s seller authority",
  async (kind) => {
    flags.longTail = true;
    if (kind === "wrong chain") sellers[ARBITRUM] = activeSeller();
    if (kind === "wrong seller") sellers[BASE] = activeSeller();
    const refusal = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { quotes, executions, walletMethods } = await setup([longTail("firm")], (request) =>
        longTailFirm(request, kind === "wrong seller" ? fromAsset : SELLER),
      );
      await chooseToken("MAGIC", "pay");
      fireEvent.change(pay(), { target: { value: "1" } });
      await waitFor(
        () =>
          expect(
            refusal.mock.calls.some(
              (args) =>
                args.includes("pull_mismatch") &&
                // The shipped allowlist (`TRUSTED_LONG_TAIL_SELLERS`) pins no seller
                // on Base and a host's pins only narrow it, so every case leaves no
                // trusted seller.
                args.some((arg) => String(arg).includes("No trusted long-tail seller")),
            ),
          ).toBe(true),
        WAIT,
      );
      expect(screen.queryByText("Minimum payout 0.2049 USDC")).toBeNull();
      fireEvent.click(submit());
      expect(screen.queryByRole("button", { name: "Confirm swap" })).toBeNull();
      expect(quotes[0]).toMatchObject({ preview: false, from_token: MAGIC });
      expect(walletMethods).not.toContain("eth_signTypedData_v4");
      expect(executions).toEqual([]);
    } finally {
      refusal.mockRestore();
    }
  },
);

// Acceptance of an allowlisted seller is covered in @xochi/client
// (machine/longTailSigning.test.ts), where the allowlist can be pinned.
it("refuses a firm long-tail quote the host pins while the shipped allowlist is empty", async () => {
  flags.longTail = true;
  sellers[BASE] = activeSeller();
  const refusal = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { walletMethods, executions } = await setup([longTail("firm")], (request) =>
      longTailFirm(request),
    );
    await chooseToken("MAGIC", "pay");
    fireEvent.change(pay(), { target: { value: "1" } });
    await waitFor(
      () =>
        expect(
          refusal.mock.calls.some((args) =>
            args.some((arg) => String(arg).includes("No trusted long-tail seller")),
          ),
        ).toBe(true),
      WAIT,
    );
    expect(screen.queryByText("Minimum payout 0.2049 USDC")).toBeNull();
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
    expect(executions).toEqual([]);
  } finally {
    refusal.mockRestore();
  }
});

it("shows a firm floor in BTC base-unit precision and invalidates execution when authority changes", async () => {
  flags.btcSol = true;
  const route = payout(BTC, "BTC", "native");
  const { quotes, refresh, executions } = await setup([route]);
  const recipient = await chooseBitcoin();
  fireEvent.change(recipient, { target: { value: bitcoinRecipient } });
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(() => expect(screen.getByText("Minimum payout 0.002049 BTC")).toBeTruthy(), WAIT);
  expect(screen.getByText("Route cost 1.85%")).toBeTruthy();
  expect(screen.getByText("Market impact 0.64%")).toBeTruthy();
  expect(quotes[0]).toMatchObject({
    preview: false,
    to_token: "native",
    recipient_address: bitcoinRecipient,
  });
  await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
  fireEvent.click(submit());
  const confirm = await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
  refresh([{ ...route, execute: false }]);
  fireEvent.click(confirm);
  await waitFor(() => expect(submit().disabled).toBe(true), WAIT);
  expect(executions).toEqual([]);
});

it("quotes ETH and WETH using their separate advertised asset IDs", async () => {
  flags.eth = true;
  const routes = [payout(ARBITRUM, "ETH", NATIVE_ETH_ASSET_ID), payout(ARBITRUM, "WETH", weth)];
  const { quotes } = await setup(routes, (request) =>
    firm(request, {
      expected_to_amount: "204900",
      delivery: "exact",
    }),
  );
  await chooseToken("ETH", "receive");
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(() => expect(quotes[0]?.to_token).toBe(NATIVE_ETH_ASSET_ID), WAIT);
  fireEvent.click(screen.getByRole("button", { name: "ETH - Change token" }));
  const row = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".token-search-row[aria-disabled]"),
  ).find((item) => item.querySelector(".token-search-row-symbol")?.textContent === "WETH");
  expect(row?.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(row!);
  await waitFor(() => expect(quotes.at(-1)?.to_token).toBe(weth), WAIT);
});

it("executes a fresh enabled BTC firm quote through the confirm modal", async () => {
  flags.btcSol = true;
  const { executions, walletMethods } = await setup([payout(BTC, "BTC", "native")], (request) =>
    firm(request, {
      market_impact: { status: "ok", bps: 300, prices_observed_at: Math.floor(Date.now() / 1000) },
    }),
  );
  const recipient = await chooseBitcoin();
  fireEvent.change(recipient, { target: { value: bitcoinRecipient.toUpperCase() } });
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
  fireEvent.click(submit());
  const confirm = await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
  const warning = confirm.closest('[role="dialog"]')?.querySelector(".quote-gap.severe");
  expect(warning?.textContent).toContain("High: Market impact 3.00%");
  fireEvent.click(confirm);
  await waitFor(() => expect(executions).toHaveLength(1), WAIT);
  expect(walletMethods).toContain("eth_signTypedData_v4");
  expect(executions[0]).toMatchObject({ quote_id: id });
});

it("requires a Solana recipient and keeps firm pricing separate from execution", async () => {
  flags.btcSol = true;
  const { quotes, executions } = await setup([payout(SOL, "SOL", "native", "firm", false)]);
  fireEvent.click(network("Arbitrum"));
  fireEvent.click(await screen.findByRole("button", { name: "Solana" }, WAIT));
  const recipient = await screen.findByLabelText("Solana recipient address", {}, WAIT);
  fireEvent.change(recipient, { target: { value: bitcoinRecipient } });
  fireEvent.change(pay(), { target: { value: "100" } });
  expect(screen.getByText("Enter a valid Solana address")).toBeTruthy();
  expect(quotes).toEqual([]);

  const solanaKey = "4zvwRjXUKGfvwnParsHAS3HuSVzV5cA4McphgmoCtajS";
  fireEvent.change(recipient, { target: { value: solanaKey } });
  await waitFor(() => expect(screen.getByText("Minimum payout 0.0002049 SOL")).toBeTruthy(), WAIT);
  expect(quotes[0]).toMatchObject({
    to_chain_id: SOL,
    preview: false,
    recipient_address: solanaKey,
  });
  expect(submit().disabled).toBe(true);
  expect(executions).toEqual([]);
});

it("quotes legacy USDC on a negotiated row through SwapPanel", async () => {
  flags.btcSol = true;
  const { reads, quotes, quoteUrls } = await setup([], (request) =>
    firm(request, { expected_to_amount: "204900", delivery: "exact" }),
  );
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(() => expect(screen.getByText("Minimum payout 0.2049 USDC")).toBeTruthy(), WAIT);
  expect(reads[0]).toContain("spec_version=0.15");
  expect(quotes[0]).toMatchObject({ preview: false, from_token: fromAsset, to_token: toAsset });
  expect(quotes[0]).not.toHaveProperty("spec_version");
  expect(quoteUrls[0]).toContain("?spec_version=0.15");
});

it(
  "withholds an expired negotiated preview and leaves the wallet idle",
  async () => {
    flags.btcSol = true;
    const { executions, walletMethods } = await setup(
      [payout(BTC, "BTC", "native", "preview", false)],
      (request) => {
        const expires = Math.floor(Date.now() / 1000) - 1;
        return quoteWire({
          preview: true,
          quote_kind: "preview",
          to_amount: "204900",
          expected_to_amount: "204900",
          expires_at: expires,
          expiry: new Date(expires * 1000).toISOString(),
          recipient_address: request.recipient_address,
        });
      },
    );
    const recipient = await chooseBitcoin();
    fireEvent.change(recipient, { target: { value: bitcoinRecipient } });
    fireEvent.change(pay(), { target: { value: "100" } });
    await waitFor(() => expect(submit().dataset.state).toBe("failed"), WAIT);
    expect(screen.queryByText(/Indicative payout|Minimum payout/)).toBeNull();
    expect(submit().disabled).toBe(true);
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
    expect(executions).toEqual([]);
  },
  WAIT.timeout,
);

it.each([
  { longTail: false, eth: false },
  { longTail: true, eth: false },
  { longTail: false, eth: true },
  { longTail: true, eth: true },
])("requires both gates to pick a MAGIC to WETH preview ($longTail/$eth)", async (gates) => {
  Object.assign(flags, gates);
  const route = {
    ...longTail("preview"),
    destination: { kind: "chain", chain_id: ARBITRUM, token: "WETH", asset_id: weth },
  };
  const { quotes, executions, walletMethods } = await setup(
    [route, payout(ARBITRUM, "WETH", weth)],
    () => {
      const expires = Math.floor(Date.now() / 1000) + 60;
      return quoteWire({
        preview: true,
        quote_kind: "preview",
        to_amount: "2049000000000000",
        expected_to_amount: "2049000000000000",
        expires_at: expires,
        expiry: new Date(expires * 1000).toISOString(),
      });
    },
  );

  if (!gates.longTail || !gates.eth) {
    fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[0]!);
    const picker = screen.getByRole("dialog");
    expect(
      [...picker.querySelectorAll(".token-search-row-symbol")].map((node) => node.textContent),
    ).not.toContain("MAGIC");
    expect(quotes).toEqual([]);
    return;
  }

  await chooseToken("MAGIC", "pay");
  expect(screen.getByRole("button", { name: "WETH - Change token" })).toBeTruthy();
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(
    () => expect(screen.getByText("Indicative payout 0.002049 WETH")).toBeTruthy(),
    WAIT,
  );
  expect(quotes).toHaveLength(1);
  expect(quotes[0]).toMatchObject({ preview: true, from_token: MAGIC, to_token: weth });
  fireEvent.click(submit());
  expect(screen.queryByRole("button", { name: "Confirm swap" })).toBeNull();
  expect(walletMethods).not.toContain("eth_signTypedData_v4");
  expect(executions).toEqual([]);
});
