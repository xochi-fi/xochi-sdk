// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  BITCOIN_MAINNET_CHAIN_ID as BTC,
  longTailSellerPinsFor,
  SIMPLE_ACCOUNT_FACTORY,
  SOLANA_MAINNET_CHAIN_ID as SOL,
} from "@xochi/client";
import {
  computeAtomicSaleOrderId,
  type LongTailSellerPins,
  XOCHI_TYPES,
  NATIVE_ETH_ASSET_ID,
  PERMIT2_ADDRESS,
  PERMIT2_TYPES,
} from "@xochi/signer";
import { anonymousIntentAPI, intentAPI } from "../../lib/intentAPI.js";
import { quoteWire } from "../../test/intentHarness.js";
import { WAIT } from "../../test/waitBudget.js";
import { useCapabilities } from "../../hooks/useCapabilities.js";
import { findTokenBySymbol } from "./config.js";
import { apiStub, harnessReceipts, renderTrade } from "./harness.js";
import { SwapPanel } from "./SwapPanel.js";

const { flags, host } = vi.hoisted(() => ({
  flags: { btcSol: false, longTail: false, eth: false },
  host: { sellers: undefined as LongTailSellerPins | undefined },
}));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  expandedTradeRoutes: flags,
  get LONG_TAIL_SELLERS() {
    return host.sellers;
  },
  LONG_TAIL_DEPLOYMENT: "https://riddler.axol.io",
}));

const BASE = 8453;
const APPROVAL = `0x${"ab".repeat(32)}` as const;
harnessReceipts.set(APPROVAL, "success");
const ARBITRUM = 42161;
const fromAsset = findTokenBySymbol(BASE, "USDC")!.address;
const toAsset = findTokenBySymbol(ARBITRUM, "USDC")!.address;
const weth = findTokenBySymbol(ARBITRUM, "WETH")!.address;
const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
const wethBase = findTokenBySymbol(BASE, "WETH")!.address;
const PINNED = longTailSellerPinsFor("https://riddler.axol.io")[ARBITRUM]![0]!;
const SELLER = "0x2222222222222222222222222222222222222222";
const bitcoinRecipient = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const id = "22222222-2222-2222-2222-222222222222";
const origin = { chain_id: BASE, token: "USDC" };
const PAYEE = {
  encoded: `st:eth:0x02${"11".repeat(32)}03${"22".repeat(32)}`,
  spendingPubKey: `0x02${"11".repeat(32)}`,
  viewingPubKey: `0x03${"22".repeat(32)}`,
} as const;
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
const fixture = (
  routes: unknown[],
  spec = "0.15.0",
  advertised: unknown = { [ARBITRUM]: [PINNED] },
  ordinary: Record<string, unknown> = {},
  magic: Record<string, unknown> = {},
  bounds?: { min: number; max: number },
) => ({
  source: "live",
  capabilities: {
    spec_version: spec,
    order_bounds_usd: bounds,
    long_tail_sellers: advertised,
    stealth_chains: [BASE],
    chains: [
      {
        chain_id: BASE,
        chain_name: "Base",
        vm_type: "evm",
        stealth_factory_address: SIMPLE_ACCOUNT_FACTORY,
      },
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
        ...asset("MAGIC", ARBITRUM, MAGIC, 18, false),
        roles: ["origin"],
        origin_class: "long_tail",
        pull_methods: { [ARBITRUM]: "permit2" },
        ...magic,
      },
      asset("ETH", ARBITRUM, NATIVE_ETH_ASSET_ID, 18, true),
      {
        ...asset("WETH", ARBITRUM, weth, 18, false),
        addresses: { [BASE]: wethBase, [ARBITRUM]: weth },
      },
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
            ...ordinary,
          }
        : legacy,
      ...routes,
    ],
  },
});

function RefreshCapabilities() {
  const { retry, isLive, isFetching } = useCapabilities();
  return (
    <button onClick={retry} data-live={isLive} data-fetching={isFetching}>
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

function previewQuote(amount: string, fields: Record<string, unknown> = {}, lifetime = 60) {
  const expires = Math.floor(Date.now() / 1000) + lifetime;
  return quoteWire({
    preview: true,
    quote_kind: "preview",
    to_amount: amount,
    expected_to_amount: amount,
    expires_at: expires,
    expiry: new Date(expires * 1000).toISOString(),
    ...fields,
  });
}

const ordinaryQuote = (request: Record<string, unknown>) =>
  firm(request, { expected_to_amount: "204900", delivery: "exact" });

async function setup(
  rows: unknown[],
  answer = (request: Record<string, unknown>) => firm(request),
  spec?: string,
  initialSettlement: "public" | "stealth" = "public",
  {
    advertised,
    bounds,
    chain = BASE,
    connected = true,
    magic,
    ordinary,
  }: {
    advertised?: unknown;
    bounds?: { min: number; max: number };
    chain?: number;
    connected?: boolean;
    magic?: Record<string, unknown>;
    ordinary?: Record<string, unknown>;
  } = {},
) {
  let capabilities = fixture(rows, spec, advertised, ordinary, magic, bounds);
  // What the next capabilities answer, and the next signature, wait for.
  const held: { capabilities?: Promise<void>; wallet?: Promise<void> } = {};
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
      walletResults: {
        eth_signTypedData_v4: `0x${"11".repeat(65)}`,
        eth_sendTransaction: APPROVAL,
      },
    },
  );
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/api/capabilities")) reads.push(url);
    if (url.includes("/api/intent/quote")) quoteUrls.push(url);
    return stub(input, init).then(async (response) => {
      if (url.includes("/api/capabilities")) await held.capabilities;
      if (String(init?.body).includes("eth_signTypedData_v4")) await held.wallet;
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
          ...(initialSettlement === "stealth" && { stealthRecipient: PAYEE }),
        }}
      />
    </>,
    connected ? { connected, walletChainId: chain, tokenBalance: 10n ** 18n } : {},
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
    held,
    refresh: (
      next: unknown[],
      { windows = advertised, ordinary }: { windows?: unknown; ordinary?: Record<string, unknown> },
    ) => {
      capabilities = fixture(next, spec, windows, ordinary);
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
  return await screen.findByLabelText("Recipient address", {}, WAIT);
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  Object.assign(flags, { btcSol: false, longTail: false, eth: false });
  host.sellers = undefined;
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
    ({ recipient_address }) => previewQuote("204900", { recipient_address }),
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

const magicForWeth = (quote: "preview" | "firm" = "firm") => ({
  origin: { chain_id: ARBITRUM, token: "MAGIC", asset_id: MAGIC },
  destination: { kind: "chain", chain_id: BASE, token: "WETH", asset_id: wethBase },
  privacy_modes: ["public", "stealth"],
  settlement: "liquidate_then_pay",
  quote,
  execute: quote === "firm",
  swap_kinds: ["exact_input"],
});

// The picker opens on the leg's own network.
const showAllNetworks = (picker: HTMLElement) =>
  fireEvent.click(picker.querySelector(".token-search-chain-item")!);

async function chooseToken(symbol: string, side: "pay" | "receive", allNetworks = false) {
  const buttons = screen.getAllByRole("button", { name: "USDC - Change token" });
  fireEvent.click(buttons[side === "pay" ? 0 : buttons.length - 1]!);
  const picker = screen.getByRole("dialog");
  if (allNetworks) showAllNetworks(picker);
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
    [{ ...magicForWeth("preview"), privacy_modes: ["public"] }],
    undefined,
    undefined,
    "stealth",
  );
  // The origin remains available to select while the privacy choice stays Stealth.
  await chooseToken("MAGIC", "pay", true);
  vi.useFakeTimers();
  fireEvent.change(pay(), { target: { value: "100" } });
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole("button", { name: "MAGIC - Change token" })).toBeTruthy();
  expect(quotes).toEqual([]);
  expect(submit().disabled).toBe(true);
  expect(walletMethods).not.toContain("eth_signTypedData_v4");
});

function wethSale(request: Record<string, unknown>, spender = PINNED.seller) {
  const amount = "20490000000000000";
  const offer = firm(request, {
    to_amount: amount,
    guaranteed_to_amount: amount,
    expected_to_amount: amount,
    delivery: "exact",
    ...(request.settlement_preference === "stealth" && {
      claim_info: { factory_address: SIMPLE_ACCOUNT_FACTORY, salt: 0 },
    }),
  });
  const terms = (offer.eip712 as { message: Record<string, unknown> }).message;
  Object.assign(terms, { intentId: offer.intent_id, toAmount: amount });
  const proceeds = {
    chain_id: ARBITRUM,
    asset_id: weth,
    decimals: 18,
    amount: "21000000000000000",
  };
  const orderId = computeAtomicSaleOrderId({
    chainId: ARBITRUM,
    seller: spender,
    intentId: String(offer.intent_id),
    tokenOut: weth,
    minOut: proceeds.amount,
    recipient: "0x0000000000000000000000000000000000000000",
    payout: 0,
  });
  return {
    ...offer,
    payment_method: "permit2",
    execution_order: "atomic_sale",
    min_sale_proceeds: proceeds,
    pull_authorization: {
      primaryType: "PermitWitnessTransferFrom",
      types: PERMIT2_TYPES,
      domain: { name: "Permit2", chainId: ARBITRUM, verifyingContract: PERMIT2_ADDRESS },
      message: {
        permitted: { token: MAGIC, amount: request.from_amount },
        spender,
        nonce: "1",
        witness: { orderId },
        deadline: offer.expires_at,
      },
    },
  };
}

async function originSymbols() {
  fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[0]!);
  const picker = screen.getByRole("dialog");
  showAllNetworks(picker);
  await waitFor(() => expect(picker.textContent).toContain("USDC"), WAIT);
  return [...picker.querySelectorAll(".token-search-row-symbol")].map((node) => node.textContent);
}

it.each([
  ["the long-tail setting off", false, undefined, [PINNED]],
  ["host pins narrowed to none", true, {}, [PINNED]],
  ["host pins on another chain", true, { [BASE]: [PINNED] }, [PINNED]],
  [
    "a host pin that is not on the list",
    true,
    { [ARBITRUM]: [{ ...PINNED, seller: SELLER }] },
    [PINNED],
  ],
  ["an unpinned window advertised", true, undefined, [PINNED, { ...PINNED, seller: SELLER }]],
] as const)("does not offer a firm long-tail sale with %s", async (_, live, pins, advertised) => {
  flags.longTail = live;
  host.sellers = pins;
  await setup([magicForWeth()], undefined, undefined, "public", {
    advertised: { [ARBITRUM]: advertised },
  });
  expect(await originSymbols()).not.toContain("MAGIC");
});

it.each([
  ["an unknown address", "0x1234567890123456789012345678901234567890", {}],
  ["USDT's address", findTokenBySymbol(ARBITRUM, "USDT")!.address, { decimals: 6 }],
])("offers no MAGIC at %s, and signs nothing", async (_, address, fields) => {
  flags.longTail = true;
  const sale = magicForWeth();
  const { quotes, walletMethods } = await setup(
    [{ ...sale, origin: { ...sale.origin, asset_id: address } }],
    wethSale,
    undefined,
    "public",
    { chain: ARBITRUM, magic: { addresses: { [ARBITRUM]: address }, ...fields } },
  );
  expect(await originSymbols()).not.toContain("MAGIC");
  expect(quotes).toEqual([]);
  expect(walletMethods).not.toContain("eth_signTypedData_v4");
});

it("lists MAGIC nowhere with the setting off, whatever class the document gives it", async () => {
  const bought = payout(ARBITRUM, "WETH", weth);
  await setup([{ ...bought, origin: magicForWeth().origin }], undefined, undefined, "public", {
    magic: { addresses: { [ARBITRUM]: MAGIC }, origin_class: undefined },
  });
  expect(await originSymbols()).not.toContain("MAGIC");
});

it("asks one firm quote when a preview route turns firm", async () => {
  flags.longTail = true;
  const trade = await setup(
    [magicForWeth("preview")],
    (request) => (request.preview ? previewQuote("20490000000000000") : wethSale(request)),
    undefined,
    "public",
    { chain: ARBITRUM },
  );
  await chooseToken("MAGIC", "pay", true);
  fireEvent.change(pay(), { target: { value: "0.1" } });
  await waitFor(() => expect(screen.getByText(/^Indicative payout/)).toBeTruthy(), WAIT);
  await refreshTo(trade, [magicForWeth()]);
  await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  expect(trade.quotes.map(({ preview }) => preview)).toEqual([true, false]);
  expect(submit().disabled).toBe(false);
});

it("refuses a firm long-tail pull to a seller that is not pinned", async () => {
  flags.longTail = true;
  const refusal = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { executions, walletMethods } = await setup(
      [magicForWeth()],
      (request) => wethSale(request, SELLER),
      undefined,
      "public",
      { chain: ARBITRUM },
    );
    await chooseToken("MAGIC", "pay", true);
    fireEvent.change(pay(), { target: { value: "0.1" } });
    await waitFor(
      () =>
        expect(refusal).toHaveBeenCalledWith(
          expect.any(String),
          "pull_mismatch",
          expect.stringMatching(/^seller_unlisted: /),
        ),
      WAIT,
    );
    fireEvent.click(submit());
    expect(screen.queryByRole("button", { name: "Confirm swap" })).toBeNull();
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
    expect(executions).toEqual([]);
  } finally {
    refusal.mockRestore();
  }
});

it.each(["public", "stealth"] as const)(
  "takes a firm MAGIC to WETH sale to the confirm sheet, %s, without the ETH setting",
  async (settlement) => {
    flags.longTail = true;
    const { quotes, quoteUrls } = await setup([magicForWeth()], wethSale, undefined, settlement, {
      chain: ARBITRUM,
    });
    await chooseToken("MAGIC", "pay", true);
    if (settlement === "stealth") await chooseToken("WETH", "receive", true);
    expect(screen.getByRole("button", { name: "WETH - Change token" })).toBeTruthy();
    fireEvent.change(pay(), { target: { value: "0.1" } });
    await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
    expect(quotes.at(-1)).toMatchObject({
      preview: false,
      from_token: MAGIC,
      to_chain_id: BASE,
      to_token: wethBase,
      settlement_preference: settlement,
    });
    expect(quoteUrls.at(-1)).toContain("?spec_version=0.15");
    fireEvent.click(submit());
    const confirm = await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
    const sheet = confirm.closest('[role="dialog"]')!;
    expect(sheet.textContent).toContain("At least 0.021 WETH");
    expect(sheet.textContent).toContain("MAGIC");
  },
);

it("shows a payout too small to print as less than, in the field and the quote", async () => {
  flags.longTail = true;
  await setup([magicForWeth("preview")], () => previewQuote("400000000000"), undefined, "public", {
    chain: ARBITRUM,
  });
  await chooseToken("MAGIC", "pay", true);
  fireEvent.change(pay(), { target: { value: "0.1" } });
  await waitFor(
    () => expect(screen.getByText("Indicative payout <0.000001 WETH")).toBeTruthy(),
    WAIT,
  );
  const received = screen.getByRole<HTMLInputElement>("textbox", { name: "Amount to receive" });
  expect(received.value).toBe("<0.000001");
});

it.each([
  [1000, 10_000, 1],
  [100, 10_000, 0],
  [1000, 100, 0],
])(
  "offers a served minimum of 190 USD only under the route's own maximum (%i) and the general one (%i)",
  async (max_order_usd, general, offered) => {
    flags.longTail = true;
    const sentence = "Amount too small for this route.";
    await setup(
      [],
      () =>
        ({
          success: true,
          quote_kind: "firm",
          intent_id: id,
          quote_id: id,
          can_solve: false,
          expiry: new Date(Date.now() + 60_000).toISOString(),
          error: sentence,
          error_category: "amount_too_small",
          minimum_amount_usd: 190,
          min_fillable_usd: 2.84,
          settlement_options: [],
        }) as unknown as ReturnType<typeof firm>,
      undefined,
      "public",
      { ordinary: { max_order_usd }, bounds: { min: 1, max: general } },
    );
    fireEvent.change(pay(), { target: { value: "20" } });
    await waitFor(() => expect(screen.getByText(sentence)).toBeTruthy(), WAIT);
    expect(screen.queryAllByText("Live minimum: about $2.84.")).toHaveLength(offered);
    expect(screen.queryAllByRole("button", { name: "Increase to at least $190.00" })).toHaveLength(
      offered,
    );
  },
);

it("offers WETH to receive only once MAGIC is the token to pay", async () => {
  flags.longTail = true;
  await setup([magicForWeth()], wethSale, undefined, "public", { chain: ARBITRUM });
  const rowFor = async (button: HTMLElement) => {
    fireEvent.click(button);
    const picker = screen.getByRole("dialog");
    showAllNetworks(picker);
    return await waitFor(() => {
      const match = [...picker.querySelectorAll<HTMLButtonElement>(".token-search-row")].find(
        (row) => row.querySelector(".token-search-row-symbol")?.textContent === "WETH",
      );
      expect(match).toBeTruthy();
      return match!;
    }, WAIT);
  };
  fireEvent.change(pay(), { target: { value: "0.1" } });
  const greyed = await rowFor(screen.getAllByRole("button", { name: "USDC - Change token" })[1]!);
  expect(greyed.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(greyed);
  expect(screen.getAllByRole("button", { name: "USDC - Change token" }).length).toBeGreaterThan(1);
  expect(pay().value).toBe("0.1");
});

it.each([
  ["0.14.0", "Receive 99 USDC, or a full refund."],
  ["0.15.0", "Indicative payout 99 USDC"],
])("prices an ordinary route of a %s document without a wallet", async (spec, headline) => {
  flags.longTail = true;
  const { quotes } = await setup(
    [],
    () =>
      previewQuote(
        "99000000",
        spec === "0.14.0"
          ? { quote_kind: undefined, expected_to_amount: undefined, expires_at: undefined }
          : {},
      ),
    spec,
    "public",
    { connected: false },
  );
  fireEvent.change(pay(), { target: { value: "100" } });
  await waitFor(() => expect(screen.getByText(headline)).toBeTruthy(), WAIT);
  expect(submit().textContent).toBe("Connect wallet to continue");
  expect(quotes[0]).toMatchObject({ preview: true });
  expect(quotes[0]).not.toHaveProperty("wallet");
});

it("shows a firm floor in BTC base-unit precision and invalidates execution when authority changes", async () => {
  flags.btcSol = true;
  const route = payout(BTC, "BTC", "native");
  const trade = await setup([route]);
  const { quotes } = trade;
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
  await refreshTo(trade, [{ ...route, execute: false }]);
  fireEvent.click(confirm);
  await waitFor(() => expect(submit().disabled).toBe(true), WAIT);
  expect(trade.walletMethods).not.toContain("eth_signTypedData_v4");
  expect(trade.executions).toEqual([]);
});

const deferred = () => {
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
};
const reloadButton = () => screen.getByRole("button", { name: "Reload capabilities" });
const confirmButton = () =>
  screen.queryByRole<HTMLButtonElement>("button", { name: "Confirm swap" });

/** A confirm sheet open on an ordinary firm route or on a MAGIC sale. */
async function openReview(kind: "ordinary" | "MAGIC") {
  flags.longTail = true;
  const rows = kind === "MAGIC" ? [magicForWeth()] : [];
  const trade = await setup(
    rows,
    kind === "MAGIC" ? wethSale : ordinaryQuote,
    undefined,
    "public",
    { chain: kind === "MAGIC" ? ARBITRUM : BASE },
  );
  if (kind === "MAGIC") await chooseToken("MAGIC", "pay", true);
  fireEvent.change(pay(), { target: { value: "0.1" } });
  await waitFor(() => expect(submit().disabled).toBe(false), WAIT);
  fireEvent.click(submit());
  await screen.findByRole("button", { name: "Confirm swap" }, WAIT);
  return { ...trade, rows };
}

/** Refresh to `next`, checking `during` while the answer is out. */
async function refreshTo(
  { held, refresh }: Pick<Awaited<ReturnType<typeof setup>>, "held" | "refresh">,
  next: unknown[],
  change: Parameters<typeof refresh>[1] = {},
  during = () => {},
) {
  const answer = deferred();
  held.capabilities = answer.wait;
  refresh(next, change);
  await waitFor(() => expect(reloadButton().dataset.fetching).toBe("true"), WAIT);
  during();
  await act(async () => answer.release());
  await waitFor(() => expect(reloadButton().dataset.fetching).toBe("false"), WAIT);
}

it.each(["ordinary", "MAGIC"] as const)(
  "keeps an open review through an unchanged refresh: %s",
  async (kind) => {
    const trade = await openReview(kind);
    const quoted = trade.quotes.length;
    const reviewable = () => expect(confirmButton()?.disabled).toBe(false);
    await refreshTo(trade, trade.rows, {}, reviewable);
    reviewable();
    // Another route appearing is no change to this one.
    await refreshTo(trade, [...trade.rows, payout(ARBITRUM, "WETH", weth)], {}, reviewable);
    reviewable();
    expect(trade.quotes).toHaveLength(quoted);
    fireEvent.click(confirmButton()!);
    await waitFor(() => expect(trade.walletMethods).toContain("eth_signTypedData_v4"), WAIT);
  },
);

it.each(["ordinary", "MAGIC"] as const)(
  "keeps a signature through an unchanged refresh: %s",
  async (kind) => {
    const trade = await openReview(kind);
    const prompt = deferred();
    trade.held.wallet = prompt.wait;
    fireEvent.click(confirmButton()!);
    await waitFor(() => expect(trade.walletMethods).toContain("eth_signTypedData_v4"), WAIT);
    await refreshTo(trade, trade.rows);
    await act(async () => prompt.release());
    await waitFor(() => expect(trade.executions).toHaveLength(1), WAIT);
    // A sent order keeps its sheet, whatever the route does next.
    await refreshTo(trade, [], { ordinary: { execute: false } });
    expect(screen.queryByRole("dialog")).not.toBeNull();
  },
);

const CHANGES: [string, "ordinary" | "MAGIC", unknown[], Parameters<typeof refreshTo>[2]][] = [
  ["the route gone", "MAGIC", [], {}],
  ["execution off", "MAGIC", [{ ...magicForWeth(), execute: false }], {}],
  ["a preview instead", "MAGIC", [magicForWeth("preview")], {}],
  [
    "another pinned seller window",
    "MAGIC",
    [magicForWeth()],
    { windows: { [ARBITRUM]: [{ ...PINNED, valid_until: PINNED.valid_until - 1 }] } },
  ],
  ["another settlement", "ordinary", [], { ordinary: { settlement: "quote_through" } }],
  ["the mode gone", "ordinary", [], { ordinary: { privacy_modes: ["stealth"] } }],
];

it.each(CHANGES)("closes the review when the refresh brings %s", async (_, kind, next, change) => {
  const trade = await openReview(kind);
  await refreshTo(trade, next, change);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull(), WAIT);
  expect(trade.walletMethods).not.toContain("eth_signTypedData_v4");
});

it.each(CHANGES)("drops a signature when the refresh brings %s", async (_, kind, next, change) => {
  const trade = await openReview(kind);
  const prompt = deferred();
  trade.held.wallet = prompt.wait;
  fireEvent.click(confirmButton()!);
  await waitFor(() => expect(trade.walletMethods).toContain("eth_signTypedData_v4"), WAIT);
  const prompted = [...trade.walletMethods];
  await refreshTo(trade, next, change);
  await act(async () => {
    prompt.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(trade.walletMethods).toEqual(prompted);
  expect(trade.executions).toEqual([]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("quotes ETH and WETH using their separate advertised asset IDs", async () => {
  flags.eth = true;
  const routes = [payout(ARBITRUM, "ETH", NATIVE_ETH_ASSET_ID), payout(ARBITRUM, "WETH", weth)];
  const { quotes } = await setup(routes, ordinaryQuote);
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
  const recipient = await screen.findByLabelText("Recipient address", {}, WAIT);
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
  const { reads, quotes, quoteUrls } = await setup([], ordinaryQuote);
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
      ({ recipient_address }) => previewQuote("204900", { recipient_address }, -1),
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
])(
  "picks a MAGIC to WETH preview under the long-tail gate alone ($longTail/$eth)",
  async (gates) => {
    Object.assign(flags, gates);
    const bought = payout(ARBITRUM, "WETH", weth);
    const { quotes, executions, walletMethods } = await setup(
      [magicForWeth("preview"), bought],
      () => previewQuote("2049000000000000"),
    );

    if (!gates.longTail) {
      fireEvent.click(screen.getAllByRole("button", { name: "USDC - Change token" })[0]!);
      const picker = screen.getByRole("dialog");
      expect(
        [...picker.querySelectorAll(".token-search-row-symbol")].map((node) => node.textContent),
      ).not.toContain("MAGIC");
      expect(quotes).toEqual([]);
      return;
    }

    await chooseToken("MAGIC", "pay", true);
    expect(screen.getByRole("button", { name: "WETH - Change token" })).toBeTruthy();
    fireEvent.change(pay(), { target: { value: "100" } });
    await waitFor(
      () => expect(screen.getByText("Indicative payout 0.002049 WETH")).toBeTruthy(),
      WAIT,
    );
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({ preview: true, from_token: MAGIC, to_token: wethBase });
    fireEvent.click(submit());
    expect(screen.queryByRole("button", { name: "Confirm swap" })).toBeNull();
    expect(walletMethods).not.toContain("eth_signTypedData_v4");
    expect(executions).toEqual([]);
  },
);
