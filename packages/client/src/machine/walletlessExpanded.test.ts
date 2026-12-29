/** What a visitor without a wallet is quoted on the firm rows of a 0.15 matrix. */

import { CANTON_COIN_MAINNET, CANTON_MAINNET_CHAIN_ID, parseCapabilities } from "@xochi/signer";
import { expect, it } from "vitest";
import {
  resolveRouteModel,
  type ExecutableRouteDestination,
  type ExpandedRoutePolicy,
} from "../routeModel.js";
import { TRON_CHAIN_ID } from "../shared/chains.js";
import { longTailSellerPinsFor } from "../shared/longTailSellers.js";
import { CANTON_COIN, findTokenBySymbol } from "../shared/tokens.js";
import {
  apiCalls,
  AMOUNT,
  ctx,
  only,
  quote,
  Session,
  USDC_BASE,
  WALLET,
  TO_AMOUNT,
} from "./test/session.js";
import type { Context } from "./machine.js";

const DEPLOYMENT = "https://riddler.axol.io";
const TRON_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const MAGIC = "0x539bde0d7dbd336b79148aa742883198bbf60342";
const DAI = findTokenBySymbol(1, "DAI")!.address;
const USDC_ARBITRUM = findTokenBySymbol(42161, "USDC")!.address;
const CANTON = CANTON_MAINNET_CHAIN_ID;
/** The address the Worker resolves the zk.money tag to. */
const BOUND = "0x3333333333333333333333333333333333333333";

interface Leg {
  chainId: Context["toChainId"];
  symbol: string;
  address: string;
}
interface Route {
  from: Leg & { chainId: Context["fromChainId"] };
  to: Leg;
  kind?: "zk_money";
  row?: Record<string, unknown>;
}
const USDC: Route["from"] = { chainId: 8453, symbol: "USDC", address: USDC_BASE };

function expandedRoute({ from, to, kind, row }: Route): ExpandedRoutePolicy {
  const leg = ({ chainId, symbol, address }: Leg) => ({
    chain_id: chainId,
    token: symbol,
    asset_id: address,
  });
  const token = ({ chainId, symbol, address }: Leg, role: string, decimals: number) => ({
    symbol,
    decimals,
    roles: [role],
    addresses: { [chainId]: address },
  });
  const vmType = (id: number) => (id === TRON_CHAIN_ID ? "tvm" : id === CANTON ? "cvm" : "evm");
  const decimals = { USDC: 6, USDT: 6, CC: CANTON_COIN.decimals }[to.symbol] ?? 18;
  const matrix = parseCapabilities({
    spec_version: "0.15.0",
    long_tail_sellers: longTailSellerPinsFor(DEPLOYMENT),
    chains: [from.chainId, to.chainId].map((id) => ({
      chain_id: id,
      chain_name: String(id),
      vm_type: vmType(id),
      ...(id === CANTON && { address_format: "canton_party" }),
    })),
    tokens: [
      token(from, "origin", from.symbol === "USDC" ? 6 : 18),
      token(to, "destination", decimals),
    ],
    routes: [
      {
        origin: leg(from),
        destination: kind
          ? { kind, token: to.symbol, asset_id: to.address }
          : { kind: "chain", ...leg(to) },
        privacy_modes: ["public"],
        settlement: "inventory",
        quote: "firm",
        execute: true,
        swap_kinds: ["exact_input"],
        ...row,
      },
    ],
  })!;
  const model = resolveRouteModel(matrix, "live", {
    chainEnabledForRole: () => true,
    presentationTokens: { [CANTON]: [{ ...CANTON_COIN, chainId: CANTON }] },
    requestedSpecVersion: "0.15",
    expandedRoutes: { longTail: true },
    longTailDeployment: DEPLOYMENT,
  });
  const destination: ExecutableRouteDestination =
    kind === "zk_money"
      ? model.zkMoneyDestination!
      : { kind: "chain", chainId: to.chainId, token: model.destinationTokens.get(to.chainId)![0]! };
  const route = model.resolve(
    { chainId: from.chainId, token: model.originTokens.get(from.chainId)![0]! },
    destination,
  );
  if (route.status !== "available" || !route.expanded) throw new Error(JSON.stringify(route));
  return route.expanded;
}

function visitor(route: Route, over: Partial<Context> = {}) {
  const connected = ctx({
    fromChainId: route.from.chainId,
    fromToken: route.from.address,
    toChainId: route.to.chainId,
    toToken: route.to.address,
    expandedRoute: expandedRoute(route),
    ...over,
  });
  const wallet = { ...connected.wallet, address: null, chainId: null };
  return { connected, session: new Session({ ...connected, wallet }) };
}

it.each<[string, Route, Partial<Context>]>([
  [
    "an ordinary route",
    { from: USDC, to: { chainId: 42161, symbol: "USDC", address: USDC_ARBITRUM } },
    {},
  ],
  [
    "a route into Tron",
    { from: USDC, to: { chainId: TRON_CHAIN_ID, symbol: "USDT", address: TRON_USDT } },
    { recipientAddress: "TQ5NMqJjHEuBSyqAJqiZKYHRLmVYFvQvsP" },
  ],
  [
    "a route into Canton",
    { from: USDC, to: { chainId: CANTON, symbol: "CC", address: CANTON_COIN_MAINNET } },
    { recipientAddress: `xochi::1220${"ab".repeat(32)}` },
  ],
  [
    "a route into zk.money",
    { from: USDC, to: { chainId: 1, symbol: "DAI", address: DAI }, kind: "zk_money" },
    { recipientTag: "alice" },
  ],
])("previews %s without a wallet, then binds the quote once one connects", (_, route, over) => {
  const { connected, session } = visitor(route, over);
  const call = session.requestQuote();
  expect(call.request).toMatchObject({ preview: true, expandedQuote: true });
  expect(call.request.wallet).toBeUndefined();
  session.send({
    type: "QuoteReplied",
    flight: call.flight,
    result: {
      ok: true,
      quote: quote({
        preview: true,
        quoteKind: "preview",
        expectedToAmount: TO_AMOUNT,
        eip712Data: undefined,
        recipientAddress: over.recipientTag ? BOUND : (over.recipientAddress ?? undefined),
        recipientTag: over.recipientTag ?? undefined,
      }),
    },
  });
  expect(session.intent).toMatchObject({ status: "quoted", error: null });
  expect(session.receipt.signing).toEqual({ kind: "unavailable" });

  const bound = only(apiCalls(session.send({ type: "ContextChanged", ctx: connected }), "quote"));
  expect(bound.request).toMatchObject({ preview: false, wallet: WALLET, expandedQuote: true });
});

const MAGIC_SALE: Route = {
  from: { chainId: 42161, symbol: "MAGIC", address: MAGIC },
  to: { chainId: 8453, symbol: "WETH", address: findTokenBySymbol(8453, "WETH")!.address },
  row: { settlement: "liquidate_then_pay" },
};

it("asks for a wallet before pricing a firm long-tail sale", () => {
  const { session } = visitor(MAGIC_SALE);
  session.send({ type: "QuoteRequested", amount: AMOUNT });
  const effects = session.send({ type: "TimerFired", timer: "debounce" }, 500);
  expect(apiCalls(effects, "quote")).toEqual([]);
  expect(session.intent.error).toBe("Connect a wallet to quote this route");
});

it("stops loading when a long-tail sale turns Shielded", () => {
  const { connected } = visitor(MAGIC_SALE);
  const session = new Session(connected);
  session.requestQuote();
  expect(session.intent.status).toBe("quoting");
  const shielded = { ...connected, settlementPreference: "shielded" as const };
  session.send({ type: "ContextChanged", ctx: shielded });
  const effects = session.send({ type: "TimerFired", timer: "debounce" }, 500);
  expect(apiCalls(effects, "quote")).toEqual([]);
  expect(session.intent).toMatchObject({
    status: "idle",
    quote: null,
    error: "This route is not available right now.",
  });
});
