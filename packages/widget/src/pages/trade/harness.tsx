/**
 * Real providers, no mocked hooks.
 *
 * The trade surface was untestable at runtime and so it was tested as TEXT: six
 * suites under this directory `readFileSync`-ed `SwapPanel.tsx` / `useSwapPanel.ts`
 * and asserted literal JSX substrings. Those pass when the control under test is
 * wired to nothing, and go red on a rename or a Prettier setting -- which is why
 * they blocked this refactor instead of protecting it.
 *
 * What made a render look impossible was the provider stack: wagmi, RainbowKit,
 * react-query, the stealth provider and the toast provider, plus WalletConnect
 * initialising inside the app's own `config`. None of that needs faking:
 *
 *  - the wagmi config here is REAL, just built for a test (a `mock` connector
 *    instead of WalletConnect, so no relay socket opens and no 5s teardown);
 *  - the RPC transport is REAL viem, answering the two methods a render actually
 *    reaches (`eth_chainId` and `personal_sign`, the stealth key signature) and
 *    refusing the rest, so a test can never silently depend on live chain data;
 *  - `fetch` is stubbed at the PLATFORM boundary with `vi.stubGlobal`, the
 *    established pattern in this repo, rather than by mocking `useIntent` or
 *    `intentAPI`. The code under test is the code that ships.
 *
 * `vi.mock` is banned repo-wide (zero occurrences) and nothing here introduces
 * one.
 */

import { afterAll, vi } from "vitest";
import type { ReactNode } from "react";
import { act, render, waitFor, type RenderResult } from "@testing-library/react";
import { WAIT } from "../../test/waitBudget.js";
import {
  WagmiProvider,
  createConfig,
  createConnector,
  type Config,
  type CreateConnectorFn,
} from "wagmi";
import { mock } from "wagmi/connectors";
import { mainnet, base, arbitrum, optimism, polygon } from "wagmi/chains";
import { connect } from "@wagmi/core";
import {
  custom,
  decodeFunctionData,
  defineChain,
  encodeFunctionResult,
  hashMessage,
  hexToBytes,
  isHex,
  multicall3Abi,
  numberToHex,
  serializeSignature,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1";
import type { Chain, EIP1193Provider } from "viem";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WalletPickerProvider } from "../../components/WalletPickerProvider.js";
import { ToastProvider } from "../../components/Toast.js";
import { StealthProvider } from "../../hooks/useStealth.js";
import { ROBINHOOD_CHAIN_ID, SIMPLE_ACCOUNT_FACTORY, TRON_CHAIN_ID } from "@xochi/client";
import { HOST_WALLET_ID } from "../../wagmi.js";
import { FALLBACK_CAPABILITIES } from "../../lib/capabilities.js";
import { findTokenBySymbol } from "./config.js";
import { WIDGET_LOOK } from "../../config.js";

/** The mock wallet's keys. Test keys: they hold nothing on any chain. */
const TEST_PRIVATE_KEY: Hex = `0x${"0123456789abcdef".repeat(4)}`;
const TEST_PRIVATE_KEY_B: Hex = `0x${"fedcba9876543210".repeat(4)}`;

/** The account every connected test runs as. */
export const TEST_ACCOUNT = privateKeyToAddress(TEST_PRIVATE_KEY);
/** A second account the mock wallet can switch to. */
export const TEST_ACCOUNT_B = privateKeyToAddress(TEST_PRIVATE_KEY_B);

const TEST_KEYS = new Map([
  [TEST_ACCOUNT.toLowerCase(), TEST_PRIVATE_KEY],
  [TEST_ACCOUNT_B.toLowerCase(), TEST_PRIVATE_KEY_B],
]);

/**
 * EIP-191 personal signature by a test account. Deterministic (RFC 6979)
 * unless `extraEntropy` is given, which yields another valid signature over
 * the same message. The stealth key ceremony requires a signature that
 * recovers to the connected address, like a real EOA wallet's.
 */
export function signAsTestAccount(
  message: string | { raw: Hex },
  { account = TEST_ACCOUNT, extraEntropy }: { account?: string; extraEntropy?: Uint8Array } = {},
): Hex {
  const key = TEST_KEYS.get(account.toLowerCase());
  if (!key) throw new Error(`harness: no key for ${account}`);
  const signature = secp256k1.sign(hexToBytes(hashMessage(message)), hexToBytes(key), {
    extraEntropy,
  });
  return serializeSignature({
    r: numberToHex(signature.r, { size: 32 }),
    s: numberToHex(signature.s, { size: 32 }),
    yParity: signature.recovery,
  });
}

/** Answer `personal_sign` ([data, address]) or `eth_sign` ([address, data]) as that account. */
function walletSignature(method: string, params: unknown): Hex {
  const list: readonly unknown[] = Array.isArray(params) ? params : [];
  const [account, data] = method === "eth_sign" ? [list[0], list[1]] : [list[1], list[0]];
  if (typeof account !== "string" || !isHex(data)) {
    throw new Error(`harness: ${method} without an account and hex data`);
  }
  return signAsTestAccount({ raw: data }, { account });
}

/**
 * Where the mock wallet's unhandled RPC calls go.
 *
 * wagmi's `mock` connector answers accounts and chain id itself and forwards
 * everything else -- `eth_sign` included -- to `chain.rpcUrls.default.http[0]`
 * over global `fetch`, ignoring the config's `transports`. Pointing the chains
 * at an unroutable host keeps that traffic on the one boundary the tests
 * already own (the `fetch` stub) instead of reaching a public RPC from CI.
 */
const HARNESS_RPC = "http://harness.invalid/rpc";

const onHarnessRpc = <T extends Chain>(chain: T): T => ({
  ...chain,
  rpcUrls: { default: { http: [HARNESS_RPC] } },
});

/**
 * Robinhood Chain, which wagmi/chains lacks. `src/wagmi.ts` defines the app's
 * copy, but importing it would build the app's WalletConnect config.
 *
 * Register it here so its public holdings are readable rather than unknown.
 * `usePublicBalances` isolates each chain's query, so an unconfigured chain
 * cannot discard successful balances from the others. Without a multicall3
 * address wagmi falls back to individual `balanceOf` calls, which
 * `testTransport` answers.
 */
const robinhood = defineChain({
  id: ROBINHOOD_CHAIN_ID,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [HARNESS_RPC] } },
});

const CHAINS = [
  onHarnessRpc(mainnet),
  onHarnessRpc(base),
  onHarnessRpc(arbitrum),
  onHarnessRpc(optimism),
  onHarnessRpc(polygon),
  robinhood,
] as const;

/** 32 zero bytes: what `balanceOf` returns for a wallet holding nothing. */
const ZERO_WORD = `0x${"0".repeat(64)}` as const;

/** ERC-20 `balanceOf(address)`. */
const BALANCE_OF_SELECTOR = "0x70a08231";
const AGGREGATE3_SELECTOR = "0x82ad56cb";

/** The data of an `eth_call`, when that is what `params` carries. */
const callData = (params: unknown): string | undefined => {
  const call: unknown = Array.isArray(params) ? params[0] : undefined;
  return call && typeof call === "object" && "data" in call && typeof call.data === "string"
    ? call.data
    : undefined;
};

/**
 * A chain that answers as an EMPTY wallet rather than as an outage.
 *
 * The distinction is about unhandled rejections, not realism. `usePublicBalances`
 * reads every known public ERC-20 per chain plus native balances on an interval,
 * and a render test unmounts mid-flight every time. When those reads rejected,
 * viem's retry timer settled after teardown with no listener left, so a suite
 * whose every assertion passed still reported unhandled errors and exited
 * non-zero. Resolving zero gives these tests a genuinely empty wallet; failed
 * or unread balances remain unknown in the hook.
 *
 * Still not a permissive stub: anything beyond a balance read or a signature
 * throws, so a test cannot come to depend on chain state a CI box has no way to
 * serve.
 */
/**
 * Mined transactions a test has declared, by hash: what `eth_getTransactionReceipt`
 * answers. Empty unless a test puts a hash here (and clears it after), so no
 * other suite can come to depend on a receipt it did not ask for.
 */
export const harnessReceipts = new Map<string, "success" | "reverted">();
export const harnessReceiptLogs = new Map<string, readonly object[]>();

/**
 * The block every chain reports as its head (`eth_blockNumber`). Receipts are mined
 * in block 1, so a test that needs N confirmations sets `head` to N and puts it
 * back to 1n after.
 */
export const harnessChain = { head: 1n };

/**
 * When set, what every ERC-20 `balanceOf` answers instead of the config's
 * `tokenBalance`: a balance that moves after a scan. Put it back to undefined after.
 */
export const harnessTokenBalance: { override: bigint | undefined } = { override: undefined };

const receiptFor = (chain: Chain, params: unknown) => {
  const hash: unknown = Array.isArray(params) ? params[0] : undefined;
  const status = typeof hash === "string" ? harnessReceipts.get(hash) : undefined;
  if (status === undefined) return null;
  return {
    transactionHash: hash,
    transactionIndex: "0x0",
    blockHash: `0x${"0b".repeat(32)}`,
    blockNumber: "0x1",
    from: TEST_ACCOUNT,
    to: TEST_ACCOUNT,
    cumulativeGasUsed: "0x5208",
    gasUsed: "0x5208",
    effectiveGasPrice: "0x1",
    contractAddress: null,
    logs: typeof hash === "string" ? (harnessReceiptLogs.get(hash) ?? []) : [],
    logsBloom: `0x${"0".repeat(512)}`,
    status: status === "success" ? "0x1" : "0x0",
    type: "0x2",
    chainId: numberToHex(chain.id),
  };
};

/** What every ERC-20 `balanceOf` answers: one figure, or one per chain id (0 on the rest). */
type TokenBalance = bigint | Readonly<Record<number, bigint>>;
const balanceOn = (balance: TokenBalance, chain: Chain): bigint =>
  typeof balance === "bigint" ? balance : (balance[chain.id] ?? 0n);

const testTransport = (chain: Chain, tokenBalance: bigint) =>
  custom({
    request: async ({ method, params }: { method: string; params?: unknown }) => {
      if (method === "personal_sign" || method === "eth_sign")
        return walletSignature(method, params);
      if (method === "eth_getTransactionReceipt") return receiptFor(chain, params);
      if (method === "eth_chainId") return numberToHex(chain.id);
      if (method === "eth_call") {
        const data = callData(params);
        if (data?.startsWith(AGGREGATE3_SELECTOR)) {
          const decoded = decodeFunctionData({ abi: multicall3Abi, data: data as `0x${string}` });
          if (decoded.functionName !== "aggregate3") {
            throw new Error(`harness: unexpected multicall function ${decoded.functionName}`);
          }
          return encodeFunctionResult({
            abi: multicall3Abi,
            functionName: "aggregate3",
            result: decoded.args[0].map((call) => {
              if (!call.callData.startsWith(BALANCE_OF_SELECTOR)) {
                throw new Error(`harness: no multicall RPC for ${call.callData.slice(0, 10)}`);
              }
              return {
                success: true,
                returnData: toHex(harnessTokenBalance.override ?? tokenBalance, { size: 32 }),
              };
            }),
          });
        }
        return data?.startsWith(BALANCE_OF_SELECTOR)
          ? toHex(harnessTokenBalance.override ?? tokenBalance, { size: 32 })
          : ZERO_WORD;
      }
      if (method === "eth_getBalance") return "0x0";
      if (method === "eth_blockNumber") return numberToHex(harnessChain.head);
      // Every account is fresh: the restealth walk (item 416) stops at its first hop.
      if (method === "eth_getTransactionCount") return "0x0";
      throw new Error(`harness: no RPC for ${method}`);
    },
  });

/**
 * The mock wallet under the host-wallet connector's id, as when the frame's
 * wallet is the embedding page's (`@xochi/widget-lib`'s bridge).
 */
function hostWalletMock() {
  const inner = mock({ accounts: [TEST_ACCOUNT], features: { reconnect: true } });
  return createConnector((config) => ({ ...inner(config), id: HOST_WALLET_ID }));
}

export function makeTestConfig(
  tokenBalance: TokenBalance = 0n,
  hostWallet = false,
  chains: readonly [Chain, ...Chain[]] = CHAINS,
  connector?: CreateConnectorFn,
  ...moreConnectors: CreateConnectorFn[]
): Config {
  return createConfig({
    chains: [onHarnessRpc(chains[0]), ...chains.slice(1).map(onHarnessRpc)],
    // `features.reconnect` is load-bearing, not decoration. `WagmiProvider`
    // reconnects on mount, and without it the mock connector reports
    // `isAuthorized() === false`, so wagmi DISCONNECTS one commit after the
    // first render: `useAccount().address` goes `0x1111... -> undefined`. Any
    // assertion past the first commit then runs against an anonymous panel,
    // and the wallet-context effect in useSwapPanel closes the flow modal it
    // had just restored.
    connectors: [
      connector ??
        (hostWallet
          ? hostWalletMock()
          : mock({ accounts: [TEST_ACCOUNT], features: { reconnect: true } })),
      ...moreConnectors,
    ],
    transports: {
      [mainnet.id]: testTransport(mainnet, balanceOn(tokenBalance, mainnet)),
      [base.id]: testTransport(base, balanceOn(tokenBalance, base)),
      [arbitrum.id]: testTransport(arbitrum, balanceOn(tokenBalance, arbitrum)),
      [optimism.id]: testTransport(optimism, balanceOn(tokenBalance, optimism)),
      [polygon.id]: testTransport(polygon, balanceOn(tokenBalance, polygon)),
      [robinhood.id]: testTransport(robinhood, balanceOn(tokenBalance, robinhood)),
    },
    // Disable automatic batching of individual reads. `readContracts` still
    // invokes explicit aggregate3 on chains that register multicall3, so the
    // transport above encodes its tuple-array result as well as scalar reads.
    batch: { multicall: false },
  });
}

// A fresh QueryClient per render, so a cached capabilities/prices response
// cannot leak across tests and make one test's fetch stub answer another's.
const freshQueryClient = (): QueryClient =>
  new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });

function Providers({
  config,
  queryClient = freshQueryClient(),
  children,
}: {
  config: Config;
  queryClient?: QueryClient;
  children: ReactNode;
}) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletPickerProvider>
          <StealthProvider>
            <ToastProvider>{children}</ToastProvider>
          </StealthProvider>
        </WalletPickerProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}

interface RenderTradeOptions {
  /**
   * Candidate D only: wait for the first capability read to settle before
   * returning (default). Off for a test that holds the read pending to check
   * the loading frame.
   */
  awaitCapabilities?: boolean;
  /**
   * Wait until the opening route has settled and no leg shows the pending
   * face (default: as `awaitCapabilities`). Off for a fixture that records
   * the first frame.
   */
  awaitOpening?: boolean;
  /** An existing config for fixtures that drive a real widget bridge. */
  config?: Config;
  /** Connect the mock wallet before the first render (default: anonymous). */
  connected?: boolean;
  /**
   * Connect on Base (the panel's default origin), then have the WALLET move
   * itself here, the way a user flips networks inside the extension. An id
   * outside CHAINS is a network this app has no config for (Metatarz's 31337):
   * wagmi's `useChainId()` then stays on Base and only the connection reports
   * the move (xochi#539). Requires `connected`.
   */
  walletChainId?: number;
  /** What every ERC-20 `balanceOf` answers, in base units (default: an empty wallet). */
  tokenBalance?: TokenBalance;
  /** The wallet is the embedding page's, lent over `@xochi/widget-lib` (default: false). */
  hostWallet?: boolean;
  /** Exercise the real capability-dependent opening instead of the order fixtures' corridor. */
  automaticRoute?: boolean;
}

/**
 * Render inside the real provider stack.
 *
 * Connects BEFORE the first render when asked, so the panel never observes an
 * anonymous frame -- a connect after mount would have the component re-derive
 * every gate mid-test and turn ordering into a flake.
 */
export async function renderTrade(
  ui: ReactNode,
  {
    config: existingConfig,
    connected = false,
    walletChainId,
    tokenBalance,
    hostWallet,
    automaticRoute = false,
    awaitCapabilities = true,
    awaitOpening = awaitCapabilities,
  }: RenderTradeOptions = {},
): Promise<RenderResult & { config: Config }> {
  // Most fixtures price a specific Base -> Arbitrum order, not a default route.
  const params = new URLSearchParams(window.location.search);
  const routePreset = [
    "fromChain",
    "toChain",
    "sell",
    "buy",
    "amount",
    "lock",
    "fromChains",
    "toChains",
    "sellTokens",
    "buyTokens",
  ];
  if (!automaticRoute && !routePreset.some((key) => params.has(key))) {
    params.set("toChain", String(arbitrum.id));
    window.history.replaceState(
      {},
      "",
      `${window.location.pathname}?${params}${window.location.hash}`,
    );
  }
  const config = existingConfig ?? makeTestConfig(tokenBalance, hostWallet);
  if (connected) {
    const connector = config.connectors[0];
    if (walletChainId === undefined) {
      await connect(config, { connector });
    } else {
      await connect(config, { connector, chainId: base.id });
      // The provider, not wagmi's `switchChain`: the wallet is the one moving,
      // and the mock provider (like a real one) does not ask wagmi's config.
      const provider = (await connector.getProvider()) as EIP1193Provider;
      await provider.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: numberToHex(walletChainId) }],
      });
    }
  }
  mounted = true;
  // The config too, so a test can connect the wallet after the first render.
  const queryClient = freshQueryClient();
  const result = render(
    <Providers config={config} queryClient={queryClient}>
      {ui}
    </Providers>,
  );
  // Let the stubbed first reads (capabilities, prices) answer before the
  // caller looks: Candidate D's settlement previews Stealth only while the
  // first capability load is in flight, so a test reads the settled frame.
  // Classic keeps its first frame as before (classic-trade-dom.json).
  if (WIDGET_LOOK === "candidate-d" && awaitCapabilities) await capabilitiesSettled(queryClient);
  // Either look: the receive leg is a pending face until the frame's opening
  // route has settled on the matrix's answer; a test reads the leg it settled on.
  if (awaitOpening) await openingSettled();
  return Object.assign(result, { config });
}

/** Capture settled Swap markup after the one-second Public highlight, before
 * entering an amount starts the quote and its own countdown. */
export async function renderAfterPublicSwitch(...args: Parameters<typeof renderTrade>) {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = await renderTrade(...args);
    if (document.querySelector("[data-public-switch]")) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
    }
    return result;
  } finally {
    vi.useRealTimers();
  }
}

/** Wait until no token selector shows the pending face (`TokenSelector` `pending`). */
async function openingSettled(): Promise<void> {
  await waitFor(() => {
    if (document.querySelector(".cd-token--pending, .token-btn--pending") !== null)
      throw new Error("the opening route has not settled");
  }, WAIT);
}

/**
 * Wait until the first capability read has answered (success or error) and
 * React has rendered it. One macrotask was not enough: the read resolves
 * after the stub's `Response` body is consumed, and react-query then notifies
 * on its own `setTimeout(0)`, so a slow CI tick left the caller reading
 * Candidate D's provisional Stealth frame (privacyDecision.test.tsx:197,
 * expected Public's caption, got Stealth's). The trailing tick is scheduled
 * after react-query's notify timer, so it runs after that render.
 */
async function capabilitiesSettled(queryClient: QueryClient): Promise<void> {
  // The query exists from the first render of any tree that reads capabilities.
  const reads = () =>
    queryClient
      .getQueryCache()
      .findAll({ predicate: (query) => String(query.queryKey[0]).endsWith("capabilities") });
  if (reads().length > 0)
    await waitFor(() => {
      if (reads().some((query) => query.state.status === "pending"))
        throw new Error("capabilities still loading");
    }, WAIT);
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * RainbowKit's `useWindowSize` debounce window
 * (@rainbow-me/rainbowkit 2.2.10, `dist/index.js:1764`).
 */
const RAINBOWKIT_WINDOW_DEBOUNCE_MS = 500;

/** Set by `renderTrade`, so a file that imports the harness but never renders pays nothing. */
let mounted = false;

/**
 * Outlive RainbowKit's leaked resize timer before vitest tears jsdom down.
 *
 * WHY. `useWindowSize` calls its own `debounce(fn, 500)` handler ON MOUNT, and
 * its effect cleanup removes the resize listener WITHOUT clearing the pending
 * timer:
 *
 *     window.addEventListener("resize", handleResize);
 *     handleResize();
 *     return () => window.removeEventListener("resize", handleResize);
 *
 * So every mount of this provider stack leaves a 500ms timer whose body reads
 * `window.innerHeight`. When a file finishes within 500ms of its last mount --
 * which these suites now routinely do -- the jsdom environment is gone by the
 * time it fires, and `window is not defined` surfaces as an UNHANDLED error
 * that fails the whole run with every test passing. Seen on CI at 2761/2767
 * green, exit 1, attributed to whichever file happened to be last.
 *
 * Waiting rather than clearing: the timer is armed by the LAST mount, which
 * necessarily precedes this hook, so a wait of the full debounce window always
 * outlasts it. That makes this deterministic, where clearing would mean
 * monkey-patching `setTimeout` to find a timer we cannot otherwise identify.
 * Costs one 500ms wait per file that actually rendered.
 *
 * Registered here rather than in each suite so a new trade test cannot forget
 * it. Remove when RainbowKit's cleanup clears its own debounce.
 */
afterAll(async () => {
  if (!mounted) return;
  await new Promise((resolve) => setTimeout(resolve, RAINBOWKIT_WINDOW_DEBOUNCE_MS));
});

/**
 * Route `fetch` by URL substring. Anything unmatched rejects, which is how the
 * app behaves offline (`useCapabilities` serves FALLBACK_CAPABILITIES, prices
 * serve nothing) and keeps an unlisted endpoint from silently returning 200.
 *
 * A route either serves a fixed `body` or `answer`s the parsed JSON request
 * body, for an endpoint whose reply must agree with the request: the machine
 * refuses a quote whose `preview` flag does not match what it asked for, as
 * the Worker's would.
 */
export type StubbedRoute = { status?: number } & (
  | { body: unknown; answer?: undefined }
  | { body?: undefined; answer: (request: unknown) => unknown }
);

/** The stubbed `fetch`, typed as the platform's. */
export type FetchStub = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * `/api/capabilities` as a live typed route list. The common stablecoin pairs
 * are available where both deployments exist, zk.money receives DAI, and
 * Stealth settles on Ethereum L1 through the trusted factory.
 */
const L1_ROUTE_CHAIN_IDS = [
  mainnet.id,
  base.id,
  arbitrum.id,
  optimism.id,
  polygon.id,
  ROBINHOOD_CHAIN_ID,
  TRON_CHAIN_ID,
] as const;
const capabilityToken = (symbol: string) => {
  const deployments = L1_ROUTE_CHAIN_IDS.flatMap((chainId) => {
    const token = findTokenBySymbol(chainId, symbol);
    return token ? [[chainId, token] as const] : [];
  });
  const first = deployments[0]?.[1];
  if (!first) throw new Error(`harness: ${symbol} has no configured deployment`);
  return {
    symbol,
    roles: ["origin", "destination"],
    decimals: first.decimals,
    addresses: Object.fromEntries(deployments.map(([chainId, token]) => [chainId, token.address])),
  };
};

const L1_ROUTE_PAIRS = [
  { from: "USDC", to: "USDC" },
  { from: "USDT", to: "USDT" },
  { from: "USDT", to: "USDC" },
  { from: "USDC", to: "USDT" },
] as const;
const L1_ROUTES = L1_ROUTE_CHAIN_IDS.flatMap((fromChainId) =>
  L1_ROUTE_CHAIN_IDS.flatMap((toChainId) =>
    fromChainId === toChainId
      ? []
      : L1_ROUTE_PAIRS.filter(
          ({ from, to }) =>
            findTokenBySymbol(fromChainId, from) !== undefined &&
            findTokenBySymbol(toChainId, to) !== undefined,
        ).map(({ from, to }) => ({
          origin: { chain_id: fromChainId, token: from },
          destination: { kind: "chain", chain_id: toChainId, token: to },
          privacy_modes: toChainId === mainnet.id ? ["public", "stealth"] : ["public"],
        })),
  ),
);

export const L1_STEALTH_CAPABILITIES: StubbedRoute = {
  body: {
    source: "live",
    capabilities: {
      ...FALLBACK_CAPABILITIES.raw,
      chains: [
        ...(FALLBACK_CAPABILITIES.raw.chains as readonly Record<string, unknown>[]).map((chain) =>
          chain.chain_id === mainnet.id
            ? { ...chain, stealth_factory_address: SIMPLE_ACCOUNT_FACTORY }
            : chain,
        ),
        {
          chain_id: TRON_CHAIN_ID,
          chain_name: "Tron",
          vm_type: "tvm",
        },
      ],
      tokens: [capabilityToken("USDC"), capabilityToken("USDT"), capabilityToken("DAI")],
      conversion_pairs: [
        { from: "USDT", to: "USDC" },
        { from: "USDC", to: "USDT" },
      ],
      stealth_chains: [mainnet.id],
      routes: [
        ...L1_ROUTES,
        {
          origin: { chain_id: base.id, token: "USDC" },
          destination: { kind: "zk_money", token: "DAI" },
          privacy_modes: ["public"],
        },
      ],
    },
  },
};

export interface ApiStubOptions {
  /**
   * Sees the method of every request the mock wallet forwards to its RPC, which
   * is every wallet prompt it does not answer itself (`eth_signTypedData_v4`
   * included), so a test can assert a prompt was never raised.
   */
  onWalletRpc?: (method: string) => void;
  /**
   * What the mock wallet answers for a prompt it would otherwise refuse, by
   * method (e.g. the hash an approved `eth_sendTransaction` returns).
   */
  walletResults?: Readonly<Record<string, unknown>>;
  /** A JSON-RPC error the mock wallet answers with instead (e.g. 4001, the user's decline). */
  walletError?: (method: string) => { code: number; message: string } | undefined;
  /** Serve the typed default matrix when the test does not override capabilities. */
  serveDefaultCapabilities?: boolean;
}

export function apiStub(
  routes: Record<string, StubbedRoute>,
  { onWalletRpc, walletResults, walletError, serveDefaultCapabilities = true }: ApiStubOptions = {},
): FetchStub {
  return (input, init) => {
    // Narrowed rather than cast: `fetch` takes a string, a URL or a Request, and
    // only the last has `.url`.
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === HARNESS_RPC)
      return Promise.resolve(walletRpc(init, onWalletRpc, walletResults, walletError));
    for (const [match, route] of Object.entries(routes)) {
      if (url.includes(match)) {
        const body = route.answer
          ? route.answer(typeof init?.body === "string" ? JSON.parse(init.body) : undefined)
          : route.body;
        return Promise.resolve(
          new Response(JSON.stringify(body), {
            status: route.status ?? 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
    }
    if (serveDefaultCapabilities && url.includes("/api/capabilities")) {
      return Promise.resolve(
        new Response(JSON.stringify(L1_STEALTH_CAPABILITIES.body), {
          headers: { "content-type": "application/json" },
        }),
      );
    }
    return Promise.reject(new Error(`harness: unstubbed fetch ${url}`));
  };
}

/**
 * The mock wallet, at the JSON-RPC boundary.
 *
 * Answers only what a wallet answers without touching a chain: the account
 * probes and a signature. Anything that would READ chain state comes back as a
 * JSON-RPC error, so no test can quietly start depending on data a CI box
 * cannot serve.
 *
 * `eth_accounts` is here because the mock connector handles
 * `eth_requestAccounts` itself but forwards `eth_accounts` (which wagmi probes
 * on the mount reconnect) straight to the RPC URL. Refusing it surfaced as one
 * unhandled `MethodNotFoundRpcError` per connected test file -- enough to make
 * vitest exit non-zero on a file whose every assertion passed.
 */
function walletRpc(
  init: RequestInit | undefined,
  onWalletRpc: ((method: string) => void) | undefined,
  walletResults: Readonly<Record<string, unknown>> = {},
  walletError?: ApiStubOptions["walletError"],
): Response {
  const body: unknown = JSON.parse(typeof init?.body === "string" ? init.body : "{}");
  const method =
    body && typeof body === "object" && "method" in body && typeof body.method === "string"
      ? body.method
      : "";
  onWalletRpc?.(method);
  const id = body && typeof body === "object" && "id" in body ? body.id : 0;
  const result =
    method in walletResults
      ? walletResults[method]
      : method === "eth_sign" || method === "personal_sign"
        ? walletSignature(
            method,
            body && typeof body === "object" && "params" in body ? body.params : undefined,
          )
        : method === "eth_accounts" || method === "eth_requestAccounts"
          ? [TEST_ACCOUNT]
          : method === "eth_chainId"
            ? numberToHex(mainnet.id)
            : undefined;
  const refusal = walletError?.(method);
  const payload = refusal
    ? { id, jsonrpc: "2.0", error: refusal }
    : result !== undefined
      ? { id, jsonrpc: "2.0", result }
      : {
          id,
          jsonrpc: "2.0",
          error: { code: -32601, message: `harness: no wallet RPC for ${method}` },
        };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
