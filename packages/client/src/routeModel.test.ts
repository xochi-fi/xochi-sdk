// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BITCOIN_MAINNET_CHAIN_ID,
  CANTON_COIN_MAINNET,
  CANTON_MAINNET_CHAIN_ID,
  NATIVE_ETH_ASSET_ID,
  parseCapabilities,
  SOLANA_MAINNET_CHAIN_ID,
  type SolverCapabilities,
} from "@xochi/signer";
import { longTailSellerPinsFor } from "./shared/longTailSellers.js";
import { SIMPLE_ACCOUNT_FACTORY } from "./shared/stealth.js";
import { TRON_CHAIN_ID, type SelectableChainId } from "./shared/chains.js";
import { CANTON_COIN, TOKENS as EVM_TOKENS, TRON_TOKENS_BY_ADDRESS } from "./shared/tokens.js";
import {
  resolveRouteModel as resolveExecutableRouteModel,
  type CapabilityState,
  type RouteToken,
  type ChainDestination,
  type ResolvedRouteModel,
  type RouteModelOptions,
  type RouteLeg,
} from "./routeModel.js";

const TOKENS: Partial<Record<SelectableChainId, readonly RouteToken[]>> = Object.fromEntries([
  ...Object.entries(EVM_TOKENS).map(([chainId, tokens]) => [
    Number(chainId),
    tokens.map((token) => ({ ...token, chainId: Number(chainId) as SelectableChainId })),
  ]),
  [
    TRON_CHAIN_ID,
    Object.values(TRON_TOKENS_BY_ADDRESS).flatMap((token) =>
      token ? [{ ...token, chainId: TRON_CHAIN_ID }] : [],
    ),
  ],
]);
function resolveRouteModel(
  capabilities: SolverCapabilities,
  state: CapabilityState,
): ResolvedRouteModel {
  return resolveExecutableRouteModel(capabilities, state, {
    chainEnabledForRole: () => true,
    presentationTokens: TOKENS,
  });
}

const routeVectors = JSON.parse(
  readFileSync(
    new URL("../../spec/conformance/capability-routes-v2.json", import.meta.url),
    "utf8",
  ),
) as { cases: { name: string; document: Record<string, unknown> }[] };

const ETHEREUM: SelectableChainId = 1;
const BASE: SelectableChainId = 8453;
const ARBITRUM: SelectableChainId = 42161;
const POLYGON: SelectableChainId = 137;
const TRON_USDT = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";

function parsed(body: Record<string, unknown>): SolverCapabilities {
  const capabilities = parseCapabilities(body);
  if (capabilities === null) throw new Error("capability fixture did not parse");
  return capabilities;
}

function configuredToken(chainId: SelectableChainId, symbol: string) {
  const found = TOKENS[chainId]?.find((token) => token.symbol === symbol);
  if (!found) throw new Error(`missing ${symbol} on ${chainId}`);
  return found;
}

function wireToken(symbol: string, chainIds: readonly SelectableChainId[]) {
  const first = configuredToken(chainIds[0], symbol);
  return {
    symbol,
    decimals: first.decimals,
    roles: ["origin", "destination"],
    addresses: Object.fromEntries(
      chainIds.map((chainId) => [chainId, configuredToken(chainId, symbol).address]),
    ),
  };
}

function chainRow(chainId: SelectableChainId) {
  return {
    chain_id: chainId,
    chain_name: String(chainId),
    vm_type: chainId === TRON_CHAIN_ID ? "tvm" : "evm",
    ...([ETHEREUM, BASE].includes(chainId)
      ? { stealth_factory_address: SIMPLE_ACCOUNT_FACTORY }
      : {}),
  };
}

function chainRoute(
  fromChainId: SelectableChainId,
  from: string,
  toChainId: SelectableChainId,
  to: string,
  privacyModes: readonly string[] = ["public"],
) {
  return {
    origin: { chain_id: fromChainId, token: from },
    destination: { kind: "chain", chain_id: toChainId, token: to },
    privacy_modes: privacyModes,
  };
}

function capabilities(
  routes: readonly unknown[],
  options: {
    chainIds?: readonly SelectableChainId[];
    symbols?: readonly string[];
    tokens?: readonly unknown[];
    stealthChains?: readonly number[];
  } = {},
): SolverCapabilities {
  const chainIds = options.chainIds ?? [BASE, ETHEREUM, ARBITRUM];
  const symbols = options.symbols ?? ["USDC", "DAI"];
  return parsed({
    chains: chainIds.map(chainRow),
    tokens: options.tokens ?? symbols.map((symbol) => wireToken(symbol, chainIds)),
    routes,
    stealth_chains: options.stealthChains ?? [BASE, ETHEREUM],
  });
}

function selectedRoute(
  model: ResolvedRouteModel,
  fromChainId: SelectableChainId,
  from: string,
  toChainId: SelectableChainId,
  to: string,
): { origin: RouteLeg; destination: ChainDestination } {
  const origin = model.originTokens.get(fromChainId)?.find((token) => token.symbol === from);
  const destination = model.destinationTokens.get(toChainId)?.find((token) => token.symbol === to);
  if (!origin || !destination) throw new Error(`route inventory missing ${from} -> ${to}`);
  return {
    origin: { chainId: fromChainId, token: origin },
    destination: { kind: "chain", chainId: toChainId, token: destination },
  };
}

describe("resolveRouteModel", () => {
  it("indexes and resolves every production-sized typed route generically", () => {
    const chainIds = [ETHEREUM, 10, POLYGON, ARBITRUM, BASE, 4663] as const;
    const held = chainIds.flatMap((chainId) =>
      (TOKENS[chainId] ?? []).flatMap(({ symbol }) =>
        symbol === "MAGIC" ? [] : [{ chainId, symbol }],
      ),
    );
    const tokens = [...new Set(held.map(({ symbol }) => symbol))].map((symbol) =>
      wireToken(
        symbol,
        held.filter((token) => token.symbol === symbol).map(({ chainId }) => chainId),
      ),
    );
    const allRoutes = held.flatMap((from) =>
      held.map((to) => chainRoute(from.chainId, from.symbol, to.chainId, to.symbol)),
    );
    const routes = allRoutes.slice(0, 641);
    const model = resolveRouteModel(
      parsed({ chains: chainIds.map(chainRow), tokens, routes, stealth_chains: [] }),
      "live",
    );

    expect(routes).toHaveLength(641);
    for (const route of routes) {
      const origin = model.originTokens
        .get(route.origin.chain_id)
        ?.find((token) => token.symbol === route.origin.token);
      const destination = model.destinationTokens
        .get(route.destination.chain_id)
        ?.find((token) => token.symbol === route.destination.token);
      if (!origin || !destination) throw new Error("advertised route absent from inventory");
      expect(
        model.resolve(
          { chainId: route.origin.chain_id, token: origin },
          { kind: "chain", chainId: route.destination.chain_id, token: destination },
        ),
      ).toEqual({ status: "available", exactOutput: false, privacyModes: ["public"] });
    }
  });

  it("accepts bridged USDC as payment but rejects its advertised reverse payout", () => {
    const caps = capabilities(
      [
        chainRoute(ARBITRUM, "USDC_E", BASE, "USDC"),
        chainRoute(BASE, "USDC", ARBITRUM, "USDC_E"),
        chainRoute(BASE, "USDC", ETHEREUM, "USDC"),
      ],
      {
        tokens: [
          wireToken("USDC", [BASE, ETHEREUM]),
          {
            symbol: "USDC_E",
            decimals: 6,
            roles: ["origin", "destination"],
            addresses: { [ARBITRUM]: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8" },
          },
        ],
      },
    );
    const model = resolveRouteModel(caps, "live");
    const payment = selectedRoute(model, ARBITRUM, "USDC_E", BASE, "USDC");
    expect(model.resolve(payment.origin, payment.destination)).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public"],
    });
    expect(model.destinationTokens.get(ARBITRUM)).toBeUndefined();

    const native = selectedRoute(model, BASE, "USDC", ETHEREUM, "USDC");
    expect(model.resolve(native.origin, native.destination).status).toBe("available");
    expect(
      model.resolve(native.origin, {
        kind: "chain",
        chainId: ARBITRUM,
        token: payment.origin.token,
      }),
    ).toEqual({
      status: "unavailable",
      reason: "USDC_E cannot be received on this chain.",
    });

    const offline = resolveRouteModel({ ...caps, routes: null }, "fallback");
    expect(offline.originTokens.get(ARBITRUM)?.[0].symbol).toBe("USDC_E");
    expect(
      [...offline.destinationTokens.values()].flat().some((token) => token.symbol === "USDC_E"),
    ).toBe(false);
  });

  it("only exposes validated tokens that participate in a typed route", () => {
    const model = resolveRouteModel(
      capabilities([chainRoute(BASE, "USDC", ARBITRUM, "DAI")], {
        symbols: ["USDC", "DAI", "WETH"],
      }),
      "live",
    );

    expect(model.originTokens.get(BASE)?.map((token) => token.symbol)).toEqual(["USDC"]);
    expect(model.destinationTokens.get(ARBITRUM)?.map((token) => token.symbol)).toEqual(["DAI"]);
    expect([...model.originTokens.values()].flat().some((token) => token.symbol === "WETH")).toBe(
      false,
    );
    expect(
      [...model.destinationTokens.values()].flat().some((token) => token.symbol === "WETH"),
    ).toBe(false);
  });

  it("keeps typed zk.money separate from Ethereum chain destinations", () => {
    const model = resolveRouteModel(
      capabilities([
        {
          origin: { chain_id: BASE, token: "USDC" },
          destination: { kind: "zk_money", token: "DAI" },
          privacy_modes: ["public"],
        },
      ]),
      "live",
    );
    if (!model.zkMoneyDestination) throw new Error("zk.money route not exposed");
    const origin = model.originTokens.get(BASE)?.[0];
    if (!origin) throw new Error("zk.money origin missing");

    expect(model.zkMoneyDestination.token).toMatchObject({ chainId: ETHEREUM, symbol: "DAI" });
    expect(model.destinationTokens.get(ETHEREUM)).toBeUndefined();
    expect(model.resolve({ chainId: BASE, token: origin }, model.zkMoneyDestination)).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public"],
    });
  });

  it("requires public mode on the exact zk.money route", () => {
    const model = resolveRouteModel(
      capabilities([
        {
          origin: { chain_id: BASE, token: "USDC" },
          destination: { kind: "zk_money", token: "DAI" },
          privacy_modes: ["stealth"],
        },
      ]),
      "live",
    );
    expect(model.zkMoneyDestination).toBeNull();
    expect(model.originChainIds).toEqual([]);
  });

  it("fails closed on duplicate token, duplicate route, and malformed rows", () => {
    const exact = chainRoute(BASE, "USDC", ARBITRUM, "DAI");
    const base = capabilities([exact]);
    const usdc = base.tokens.find((token) => token.symbol === "USDC");
    if (!usdc) throw new Error("USDC fixture missing");
    const variants = [
      { ...base, tokens: [...base.tokens, usdc] },
      { ...base, routes: [...(base.routes ?? []), ...(base.routes ?? [])] },
      {
        ...base,
        tokens: base.tokens.map((token) =>
          token.symbol === "USDC"
            ? { ...token, addresses: { ...token.addresses, [BASE]: "malformed" } }
            : token,
        ),
      },
      capabilities([exact, { origin: null, destination: "bad", privacy_modes: ["public"] }], {
        symbols: ["USDC", "DAI"],
      }),
    ];

    expect(resolveRouteModel(variants[0], "live").originChainIds).toEqual([]);
    expect(resolveRouteModel(variants[1], "live").originChainIds).toEqual([]);
    expect(resolveRouteModel(variants[2], "live").originChainIds).toEqual([]);
    expect(resolveRouteModel(variants[3], "live").originChainIds).toEqual([BASE]);
  });

  it("matches EVM contracts case-insensitively while preserving Tron base58 casing", () => {
    const evmModel = resolveRouteModel(
      capabilities([chainRoute(BASE, "USDC", ARBITRUM, "DAI")]),
      "live",
    );
    const selected = selectedRoute(evmModel, BASE, "USDC", ARBITRUM, "DAI");
    expect(
      evmModel.resolve(
        {
          ...selected.origin,
          token: {
            ...selected.origin.token,
            address: selected.origin.token.address.toLowerCase(),
          },
        },
        selected.destination,
      ).status,
    ).toBe("available");

    {
      const tronModel = resolveRouteModel(
        capabilities([chainRoute(BASE, "USDC", TRON_CHAIN_ID, "USDT")], {
          chainIds: [BASE, TRON_CHAIN_ID],
          tokens: [wireToken("USDC", [BASE]), wireToken("USDT", [TRON_CHAIN_ID])],
        }),
        "live",
      );
      const tronRoute = selectedRoute(tronModel, BASE, "USDC", TRON_CHAIN_ID, "USDT");
      expect(
        tronModel.resolve(tronRoute.origin, {
          ...tronRoute.destination,
          token: { ...tronRoute.destination.token, address: TRON_USDT.toLowerCase() },
        }).status,
      ).toBe("unavailable");
    }
  });

  it("returns only exact route privacy modes and filters untrusted stealth", () => {
    const model = resolveRouteModel(
      capabilities(
        [
          chainRoute(ETHEREUM, "USDC", BASE, "DAI", ["public", "stealth"]),
          chainRoute(BASE, "USDC", ARBITRUM, "DAI", ["public", "stealth"]),
          chainRoute(BASE, "USDC", POLYGON, "USDC", ["stealth"]),
        ],
        {
          chainIds: [ETHEREUM, BASE, ARBITRUM, POLYGON],
          tokens: [
            wireToken("USDC", [ETHEREUM, BASE, ARBITRUM, POLYGON]),
            wireToken("DAI", [BASE, ARBITRUM]),
          ],
          symbols: [],
        },
      ),
      "live",
    );
    const base = selectedRoute(model, ETHEREUM, "USDC", BASE, "DAI");
    const arbitrum = selectedRoute(model, BASE, "USDC", ARBITRUM, "DAI");

    expect(model.resolve(base.origin, base.destination)).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public", "stealth"],
    });
    expect(model.resolve(arbitrum.origin, arbitrum.destination)).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public"],
    });
    expect(model.destinationChainIds).not.toContain(POLYGON);
  });

  it("keeps stale, fallback, and failed snapshots unknown", () => {
    const caps = capabilities([chainRoute(BASE, "USDC", ARBITRUM, "DAI")]);
    for (const state of ["stale", "fallback", "failed"] as const) {
      const model = resolveRouteModel(caps, state);
      const selected = selectedRoute(model, BASE, "USDC", ARBITRUM, "DAI");
      expect(model.resolve(selected.origin, selected.destination)).toEqual({
        status: "unknown",
        reason: "Routes could not be loaded",
      });
    }
  });
});

describe("resolveRouteModel: Canton destination", () => {
  const CANTON: SelectableChainId = CANTON_MAINNET_CHAIN_ID;
  const CBTC = `CBTC::1220${"ab".repeat(32)}`;
  const presentation = { ...TOKENS, [CANTON]: [{ ...CANTON_COIN, chainId: CANTON }] };
  const matrix = parsed({
    chains: [
      chainRow(BASE),
      { chain_id: CANTON, chain_name: "Canton", vm_type: "cvm", address_format: "canton_party" },
    ],
    tokens: [
      wireToken("USDC", [BASE]),
      {
        symbol: "CC",
        decimals: 10,
        roles: ["origin", "destination"],
        addresses: { [CANTON]: CANTON_COIN_MAINNET },
      },
      { symbol: "CBTC", decimals: 8, roles: ["destination"], addresses: { [CANTON]: CBTC } },
    ],
    routes: [
      chainRoute(BASE, "USDC", CANTON, "CC", ["public", "stealth", "shielded"]),
      chainRoute(BASE, "USDC", CANTON, "CBTC"),
      chainRoute(CANTON, "CC", BASE, "USDC"),
    ],
    stealth_chains: [BASE, CANTON],
  });
  const model = (cantonLive: boolean): ResolvedRouteModel =>
    resolveExecutableRouteModel(matrix, "live", {
      chainEnabledForRole: (chainId) => chainId !== CANTON || cantonLive,
      presentationTokens: presentation,
    });

  it("is offered only when the caller's gate enables it", () => {
    expect(model(true).destinationChainIds).toContain(CANTON);
    expect(model(false).destinationChainIds).not.toContain(CANTON);
  });

  it("is never an origin, whatever the matrix and the gate say", () => {
    expect(model(true).originChainIds).not.toContain(CANTON);
  });

  it("offers Canton Coin only, by its verbatim instrument id", () => {
    expect(model(true).destinationTokens.get(CANTON)).toEqual([
      { ...CANTON_COIN, chainId: CANTON },
    ]);
  });

  it("resolves Base USDC to Canton Coin as public only", () => {
    const live = model(true);
    const selected = selectedRoute(live, BASE, "USDC", CANTON, "CC");
    expect(live.resolve(selected.origin, selected.destination)).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public"],
    });
  });

  it("compares the instrument id case-exactly", () => {
    const live = model(true);
    const selected = selectedRoute(live, BASE, "USDC", CANTON, "CC");
    const folded = { ...selected.destination.token, address: CANTON_COIN_MAINNET.toLowerCase() };
    expect(live.resolve(selected.origin, { ...selected.destination, token: folded }).status).toBe(
      "unavailable",
    );
  });
});

describe("route_availability", () => {
  it("is ignored: the matrix still parses and resolves exactly as without it", () => {
    const routes = [chainRoute(BASE, "USDC", ARBITRUM, "USDC")];
    const depletedRow = {
      origin: { chain_id: BASE, token: "USDC" },
      destination: { kind: "chain", chain_id: ARBITRUM, token: "USDC" },
      mode: "public",
      // The five checks Riddler#1537 serves, stamps as DateTime.to_iso8601.
      checks: {
        origin_price: {
          status: "active",
          reason: "price_observed",
          observed_at: "2099-01-01T00:00:00.000000Z",
          valid_until: "2099-01-01T00:00:30.000000Z",
        },
        destination_price: {
          status: "active",
          reason: "price_observed",
          observed_at: "2099-01-01T00:00:00.000000Z",
          valid_until: "2099-01-01T00:00:30.000000Z",
        },
        gas: { status: "unknown", reason: "not_evaluated" },
        venue: { status: "unknown", reason: "not_evaluated" },
        spendable_balance: {
          status: "unavailable",
          reason: "balance_depleted",
          observed_at: "2099-01-01T00:00:00.000000Z",
          valid_until: "2099-01-01T00:01:00.000000Z",
        },
      },
    };
    const chainIds = [BASE, ETHEREUM, ARBITRUM];
    const body = {
      chains: chainIds.map(chainRow),
      tokens: ["USDC", "DAI"].map((symbol) => wireToken(symbol, chainIds)),
      routes,
      stealth_chains: [BASE, ETHEREUM],
    };
    const withRows = parsed({ ...body, route_availability: [depletedRow] });
    const without = parsed(body);
    const pick = (model: ResolvedRouteModel) => {
      const { origin, destination } = selectedRoute(model, BASE, "USDC", ARBITRUM, "USDC");
      return model.resolve(origin, destination);
    };
    expect(pick(resolveRouteModel(withRows, "live"))).toEqual({
      status: "available",
      exactOutput: false,
      privacyModes: ["public"],
    });
    expect(pick(resolveRouteModel(withRows, "live"))).toEqual(
      pick(resolveRouteModel(without, "live")),
    );
  });
});

describe("negotiated route eligibility", () => {
  const tokens = [wireToken("USDC", [ETHEREUM, BASE, ARBITRUM])];
  const legacy = chainRoute(BASE, "USDC", ETHEREUM, "USDC", ["public"]);
  const expanded = {
    ...legacy,
    origin: { ...legacy.origin, asset_id: configuredToken(BASE, "USDC").address },
    destination: { ...legacy.destination, asset_id: configuredToken(ETHEREUM, "USDC").address },
    settlement: "inventory",
    quote: "firm",
    execute: true,
  };
  const make = (routes: unknown[], spec = "0.15.0", assets: unknown[] = tokens) =>
    resolveExecutableRouteModel(
      parsed({
        chains: [ETHEREUM, BASE, ARBITRUM].map(chainRow),
        tokens: assets,
        routes,
        spec_version: spec,
      }),
      "live",
      { chainEnabledForRole: () => true, presentationTokens: TOKENS, requestedSpecVersion: "0.15" },
    );

  it("keeps a valid row when a malformed sibling names the same pair", () => {
    const model = make([{ ...expanded, quote: undefined }, expanded]);
    expect(model.listedRoutes).toHaveLength(1);
    expect(model.destinationChainIds).toEqual([ETHEREUM]);
  });

  it("refuses a shared ambiguous origin across distinct pairs", () => {
    const model = make([
      expanded,
      {
        ...expanded,
        origin: { ...expanded.origin, asset_id: configuredToken(ARBITRUM, "USDC").address },
        destination: {
          ...expanded.destination,
          chain_id: ARBITRUM,
          asset_id: configuredToken(ARBITRUM, "USDC").address,
        },
      },
    ]);
    expect(model.listedRoutes).toEqual([]);
  });

  it("refuses duplicate valid rows even when their asset IDs agree", () => {
    expect(make([expanded, expanded]).listedRoutes).toEqual([]);
  });

  it("keeps the picker closed when an asset has no deployment metadata", () => {
    expect(make([expanded], "0.15.0", []).destinationChainIds).toEqual([]);
  });

  // SPEC 0.18 §6.1: a liquidate_then_pay row keeps its offered modes, public among them; a
  // provider_route row must be exactly ["public"]. Both stay exact-input only.
  it("keeps a private-mode liquidate_then_pay row; a private provider_route row still goes", () => {
    const longTail = {
      ...expanded,
      privacy_modes: ["public", "stealth"],
      settlement: "liquidate_then_pay",
      quote: "preview",
      execute: false,
      swap_kinds: ["exact_input"],
    };
    const listed = (row: unknown, longTailOn = true) =>
      resolveExecutableRouteModel(
        parsed({
          chains: [ETHEREUM, BASE, ARBITRUM].map(chainRow),
          tokens,
          routes: [row],
          spec_version: "0.15.0",
        }),
        "live",
        {
          chainEnabledForRole: () => true,
          presentationTokens: TOKENS,
          requestedSpecVersion: "0.15",
          expandedRoutes: { longTail: longTailOn },
        },
      ).listedRoutes;
    expect(listed(longTail)).toHaveLength(1);
    expect(listed({ ...longTail, privacy_modes: ["public", "stealth", "shielded"] })).toHaveLength(
      1,
    );
    expect(listed({ ...longTail, privacy_modes: ["public", "other"] })).toEqual([]);
    expect(listed({ ...longTail, privacy_modes: ["public", "public"] })).toEqual([]);
    expect(listed(longTail, false)).toEqual([]);
    expect(listed({ ...longTail, swap_kinds: ["exact_output"] })).toEqual([]);
    expect(listed({ ...longTail, swap_kinds: undefined })).toEqual([]);
    // A provider_route row with a private mode is still discarded before any policy check.
    expect(listed({ ...longTail, settlement: "provider_route" })).toEqual([]);
  });

  it("matches the complete legacy mode set against a single frozen class", () => {
    expect(make([legacy], "0.14.0").listedRoutes).toHaveLength(1);
    expect(make([{ ...legacy, privacy_modes: ["shielded"] }], "0.14.0").listedRoutes).toEqual([]);
    expect(
      make([{ ...legacy, privacy_modes: ["public", "shielded"] }], "0.14.0").listedRoutes,
    ).toEqual([]);
  });
});

it("rejects a mixed public and Stealth legacy Tron route while preserving a public-only row", () => {
  const route = chainRoute(BASE, "USDT", TRON_CHAIN_ID, "USDT");
  const project = (routes: unknown[]) =>
    resolveExecutableRouteModel(
      parsed({
        spec_version: "0.14.0",
        chains: [chainRow(BASE), chainRow(TRON_CHAIN_ID)],
        tokens: [wireToken("USDT", [BASE, TRON_CHAIN_ID])],
        routes,
      }),
      "live",
      { chainEnabledForRole: () => true, presentationTokens: TOKENS, requestedSpecVersion: "0.15" },
    );

  const malformed = { ...route, privacy_modes: ["public", "stealth"] };
  const rejected = project([malformed]);
  expect(rejected.listedRoutes).toEqual([]);
  expect(rejected.destinationChainIds).toEqual([]);

  const valid = project([malformed, route]);
  expect(valid.listedRoutes).toHaveLength(1);
  const { origin, destination } = selectedRoute(valid, BASE, "USDT", TRON_CHAIN_ID, "USDT");
  expect(valid.resolve(origin, destination)).toEqual({
    status: "available",
    exactOutput: false,
    privacyModes: ["public"],
  });
});

describe("a long-tail sale paid in WETH", () => {
  const OPTIMISM: SelectableChainId = 10;
  const MAGIC = "0x539bdE0d7Dbd336b79148AA742883198BBF60342";
  const DEPLOYMENT = "https://riddler.axol.io";
  const PINNED = longTailSellerPinsFor(DEPLOYMENT)[ARBITRUM]![0]!;
  const chainIds = [ETHEREUM, BASE, ARBITRUM, OPTIMISM];
  const magic = {
    symbol: "MAGIC",
    decimals: 18,
    roles: ["origin"],
    addresses: { [ARBITRUM]: MAGIC },
    pull_methods: { [ARBITRUM]: "permit2" },
  };
  const eth = {
    symbol: "ETH",
    decimals: 18,
    native: true,
    roles: ["destination"],
    addresses: Object.fromEntries(chainIds.map((id) => [id, NATIVE_ETH_ASSET_ID])),
  };
  const sale = (to: SelectableChainId, over: Record<string, unknown> = {}) => ({
    origin: { chain_id: ARBITRUM, token: "MAGIC", asset_id: MAGIC },
    destination: {
      kind: "chain",
      chain_id: to,
      token: "WETH",
      asset_id: configuredToken(to, "WETH").address,
    },
    privacy_modes: ["public", "stealth"],
    settlement: "liquidate_then_pay",
    quote: "firm",
    execute: true,
    swap_kinds: ["exact_input"],
    ...over,
  });
  const PREVIEW = { quote: "preview", execute: false };
  const ALL_MODES = ["public", "stealth", "shielded"];
  const model = (
    row: unknown,
    options: Partial<RouteModelOptions> = {},
    longTailSellers: unknown = { [ARBITRUM]: [PINNED] },
    token: Record<string, unknown> = magic,
  ) =>
    resolveExecutableRouteModel(
      parsed({
        chains: chainIds.map(chainRow),
        tokens: [
          token,
          eth,
          wireToken("WETH", chainIds),
          // A second entry at one address would drop the row by itself.
          wireToken("USDC", token === magic ? chainIds : [ETHEREUM, BASE]),
        ],
        routes: [row],
        stealth_chains: [ETHEREUM, BASE],
        spec_version: "0.15.0",
        long_tail_sellers: longTailSellers,
      }),
      "live",
      {
        chainEnabledForRole: () => true,
        presentationTokens: TOKENS,
        requestedSpecVersion: "0.15",
        expandedRoutes: { longTail: true },
        longTailDeployment: DEPLOYMENT,
        ...options,
      },
    );

  it.each([
    [ETHEREUM, {}, ["public", "stealth"]],
    [BASE, {}, ["public", "stealth"]],
    [OPTIMISM, {}, ["public"]],
    [ETHEREUM, { privacy_modes: ["public"] }, ["public"]],
    [ETHEREUM, { privacy_modes: ALL_MODES }, ALL_MODES],
    [OPTIMISM, { privacy_modes: ALL_MODES }, ["public", "shielded"]],
    [ETHEREUM, { ...PREVIEW, privacy_modes: ALL_MODES }, ["public"]],
    [ETHEREUM, PREVIEW, ["public"]],
    [OPTIMISM, { ...PREVIEW, privacy_modes: ["public"] }, ["public"]],
  ])("is offered to chain %i with %o as %o, without the ETH setting", (to, over, privacyModes) => {
    const resolved = model(sale(to, over));
    const { origin, destination } = selectedRoute(resolved, ARBITRUM, "MAGIC", to, "WETH");
    expect(resolved.resolve(origin, destination)).toMatchObject({
      status: "available",
      privacyModes,
      expanded: { longTail: true, quote: "quote" in over ? over.quote : "firm" },
    });
  });

  it("lists a token the registry marks long-tail nowhere with the setting off", () => {
    const token = { ...magic, roles: ["origin", "destination"] };
    const row = sale(ETHEREUM, { settlement: "inventory" });
    const tokens = (longTail: boolean) => {
      const { originTokens, destinationTokens } = model(
        row,
        { expandedRoutes: { longTail, eth: true } },
        undefined,
        token,
      );
      return [originTokens, destinationTokens].map((byChain) =>
        [...byChain.values()].flat().some(({ symbol }) => symbol === "MAGIC"),
      );
    };
    expect(tokens(false)).toEqual([false, false]);
    expect(tokens(true)[0]).toBe(true);
  });

  it("drops a firm row without public", () => {
    for (const privacy_modes of [["stealth"], ["shielded"], ["stealth", "shielded"]]) {
      expect(model(sale(ETHEREUM, { privacy_modes })).listedRoutes).toEqual([]);
    }
  });

  it("keeps the spec's own row that lists all three modes, public only while a preview", () => {
    const { document } = routeVectors.cases.find(
      ({ name }) => name === "c-liquidate-then-pay-private-modes-kept",
    )!;
    const resolved = resolveExecutableRouteModel(
      parsed({
        ...document,
        chains: [BASE, ETHEREUM, ARBITRUM].map(chainRow),
        tokens: [magic, wireToken("USDC", chainIds)],
        stealth_chains: [ETHEREUM, BASE],
      }),
      "live",
      {
        chainEnabledForRole: () => true,
        presentationTokens: TOKENS,
        requestedSpecVersion: "0.15",
        expandedRoutes: { longTail: true },
      },
    );
    const { origin, destination } = selectedRoute(resolved, ARBITRUM, "MAGIC", BASE, "USDC");
    expect(resolved.resolve(origin, destination)).toMatchObject({
      status: "available",
      privacyModes: ["public"],
      expanded: { longTail: true, quote: "preview" },
    });
  });

  it("keeps a firm row that does not execute priced but not executable", () => {
    const resolved = model(sale(ETHEREUM, { execute: false }));
    const { origin, destination } = selectedRoute(resolved, ARBITRUM, "MAGIC", ETHEREUM, "WETH");
    expect(resolved.resolve(origin, destination)).toMatchObject({
      status: "available",
      expanded: { longTail: true, quote: "firm", execute: false },
    });
  });

  it.each([{}, PREVIEW])("is not offered with the long-tail setting off (%o)", (over) => {
    for (const expandedRoutes of [undefined, {}, { longTail: false, eth: true }]) {
      expect(model(sale(ETHEREUM, over), { expandedRoutes }).listedRoutes).toEqual([]);
    }
  });

  it("is firm only while every advertised seller window is pinned", () => {
    const other = { ...PINNED, seller: "0x2222222222222222222222222222222222222222" };
    const early = { ...PINNED, valid_from: PINNED.valid_from - 1 };
    for (const windows of [[other], [PINNED, other], [early], []]) {
      expect(model(sale(ETHEREUM), {}, { [ARBITRUM]: windows }).listedRoutes).toEqual([]);
    }
    expect(model(sale(ETHEREUM), {}, { [BASE]: [PINNED] }).listedRoutes).toEqual([]);
    expect(model(sale(ETHEREUM), {}, null).listedRoutes).toEqual([]);
    expect(model(sale(ETHEREUM), { longTailDeployment: undefined }).listedRoutes).toEqual([]);
    expect(model(sale(ETHEREUM), { longTailSellers: {} }).listedRoutes).toEqual([]);
    expect(model(sale(ETHEREUM, PREVIEW), {}, null).listedRoutes).toHaveLength(1);
  });

  it.each([{}, { execute: false }])("needs a Permit2 pull and pinned sellers (%o)", (over) => {
    const row = sale(ETHEREUM, over);
    const pulled = (method: string) =>
      model(row, {}, undefined, { ...magic, pull_methods: { [ARBITRUM]: method } });
    expect(pulled("permit2").listedRoutes).toHaveLength(1);
    expect(pulled("erc3009").listedRoutes).toEqual([]);
    const other = { ...PINNED, seller: "0x2222222222222222222222222222222222222222" };
    expect(model(row, {}, { [ARBITRUM]: [other] }).listedRoutes).toEqual([]);
  });

  it("shows no token the matrix classes long-tail to pay with, setting off and routes unread", () => {
    const pyusd = { ...wireToken("PYUSD", [ARBITRUM]), origin_class: "long_tail" };
    const shown = (longTail: boolean) => {
      const { originTokens, destinationTokens } = resolveExecutableRouteModel(
        { ...parsed({ chains: [chainRow(ARBITRUM)], tokens: [pyusd], routes: [] }), routes: null },
        "fallback",
        {
          chainEnabledForRole: () => true,
          presentationTokens: TOKENS,
          expandedRoutes: { longTail },
        },
      );
      return [originTokens.size, destinationTokens.size];
    };
    expect([shown(false), shown(true)]).toEqual([
      [0, 1],
      [1, 1],
    ]);
  });

  it("leaves ETH, and WETH bought any other way, behind the ETH setting", () => {
    const ethSale = sale(ETHEREUM, {
      destination: {
        kind: "chain",
        chain_id: ETHEREUM,
        token: "ETH",
        asset_id: NATIVE_ETH_ASSET_ID,
      },
    });
    const usdcToWeth = sale(ETHEREUM, {
      origin: {
        chain_id: ARBITRUM,
        token: "USDC",
        asset_id: configuredToken(ARBITRUM, "USDC").address,
      },
      settlement: "inventory",
    });
    const listed = (row: unknown, isEth: boolean) =>
      model(row, { expandedRoutes: { longTail: true, eth: isEth } }).listedRoutes.length;
    expect([listed(ethSale, false), listed(ethSale, true)]).toEqual([0, 0]);
    expect([listed(usdcToWeth, false), listed(usdcToWeth, true)]).toEqual([0, 1]);
    const ethPayout = { ...usdcToWeth, destination: ethSale.destination };
    expect([listed(ethPayout, false), listed(ethPayout, true)]).toEqual([0, 1]);
  });
});

describe("a token that is not the listed one in all of chain, address, symbol and decimals", () => {
  const weth = configuredToken(ARBITRUM, "WETH");
  const dai = configuredToken(ETHEREUM, "DAI");
  type StatedToken = {
    symbol: string;
    decimals: number;
    address: string;
    native?: boolean;
    chainId?: SelectableChainId;
  };
  const right: StatedToken = { symbol: "WETH", decimals: 18, address: weth.address };
  const wrong = [
    ["decimals", { ...right, decimals: 6 }],
    ["symbol", { ...right, symbol: "USDC" }],
    ["symbol and decimals", { ...right, symbol: "USDC", decimals: 6 }],
    ["address", { ...right, address: "0x1234567890123456789012345678901234567890" }],
    ["chain", { ...right, address: configuredToken(ETHEREUM, "WETH").address }],
    ["native mark", { ...right, native: true }],
  ] as const;
  const outcome = (
    side: "origin" | "payout",
    quote: "list" | "preview" | "firm",
    { symbol, decimals, address, native, chainId = ARBITRUM }: StatedToken,
  ) => {
    const endpoint = (chain_id: number, name: string, asset_id: string) => ({
      chain_id,
      token: name,
      ...(quote !== "list" && { asset_id }),
    });
    const token = endpoint(chainId, symbol, address);
    const other = endpoint(ETHEREUM, "DAI", dai.address);
    const [from, to] = side === "origin" ? [token, other] : [other, token];
    const model = resolveExecutableRouteModel(
      parsed({
        chains: [
          chainRow(ETHEREUM),
          {
            ...chainRow(chainId),
            ...(symbol === "BTC" && { vm_type: "utxo", address_format: "bech32" }),
            ...(symbol === "SOL" && { vm_type: "svm", address_format: "base58" }),
          },
        ],
        tokens: [
          {
            symbol,
            decimals,
            native,
            roles: ["origin", "destination"],
            addresses: { [chainId]: address },
          },
          wireToken("DAI", [ETHEREUM]),
        ],
        routes: [
          {
            origin: from,
            destination: { kind: "chain", ...to },
            privacy_modes: ["public"],
            ...(quote !== "list" && {
              settlement: address === "native" ? "provider_route" : "inventory",
              swap_kinds: ["exact_input"],
              quote,
              execute: quote === "firm",
            }),
          },
        ],
        ...(quote !== "list" && { spec_version: "0.15.0" }),
      }),
      "live",
      {
        chainEnabledForRole: () => true,
        presentationTokens: TOKENS,
        expandedRoutes: { eth: true, longTail: true, btcSol: true },
      },
    );
    const leg: RouteLeg = {
      chainId,
      token: { symbol, decimals, address, name: symbol, chainId },
    };
    const daiLeg: RouteLeg = { chainId: ETHEREUM, token: dai };
    const [origin, destination] = side === "origin" ? [leg, daiLeg] : [daiLeg, leg];
    const shown = side === "origin" ? model.originTokens : model.destinationTokens;
    return {
      routes: model.listedRoutes.length,
      shown: shown.get(chainId)?.length ?? 0,
      status: model.resolve(origin, { kind: "chain", ...destination }).status,
    };
  };

  for (const side of ["origin", "payout"] as const) {
    for (const quote of ["list", "preview", "firm"] as const) {
      it(`has no route as the ${side} (${quote})`, () => {
        expect(outcome(side, quote, right)).toEqual({ routes: 1, shown: 1, status: "available" });
        for (const [what, token] of wrong) {
          expect(outcome(side, quote, token), `wrong ${what}`).toEqual({
            routes: 0,
            shown: 0,
            status: "unavailable",
          });
        }
      });
    }
  }

  it.each<StatedToken>([
    { symbol: "ETH", decimals: 18, address: NATIVE_ETH_ASSET_ID },
    { symbol: "BTC", decimals: 8, address: "native", chainId: BITCOIN_MAINNET_CHAIN_ID },
    { symbol: "SOL", decimals: 9, address: "native", chainId: SOLANA_MAINNET_CHAIN_ID },
  ])("pays out $symbol only when marked native, and never sells it", (token) => {
    expect(outcome("payout", "firm", { ...token, native: true }).status).toBe("available");
    expect(outcome("payout", "firm", token).status).toBe("unavailable");
    expect(outcome("origin", "firm", { ...token, native: true }).routes).toBe(0);
  });
});

it("attaches no expanded route to a firm Tron-origin row of a 0.15 document", () => {
  const usdt = (chainId: SelectableChainId) => ({
    chain_id: chainId,
    token: "USDT",
    asset_id: configuredToken(chainId, "USDT").address,
  });
  const resolve = (from: SelectableChainId, over: Record<string, unknown> = {}) => {
    const model = resolveExecutableRouteModel(
      parsed({
        spec_version: "0.15.0",
        chains: [chainRow(ETHEREUM), chainRow(ARBITRUM), chainRow(TRON_CHAIN_ID)],
        tokens: [wireToken("USDT", [ETHEREUM, ARBITRUM, TRON_CHAIN_ID])],
        routes: [
          {
            origin: usdt(from),
            destination: { kind: "chain", ...usdt(ETHEREUM) },
            privacy_modes: ["public"],
            settlement: "inventory",
            quote: "firm",
            execute: true,
            ...over,
          },
        ],
      }),
      "live",
      {
        chainEnabledForRole: () => true,
        presentationTokens: TOKENS,
        requestedSpecVersion: "0.15",
        expandedRoutes: { longTail: true },
      },
    );
    const { origin, destination } = selectedRoute(model, from, "USDT", ETHEREUM, "USDT");
    return model.resolve(origin, destination);
  };
  expect(resolve(TRON_CHAIN_ID)).toEqual({
    status: "available",
    privacyModes: ["public"],
    exactOutput: false,
  });
  expect(resolve(TRON_CHAIN_ID, { quote: "preview", execute: false })).toMatchObject({
    expanded: { quote: "preview", execute: false },
  });
  expect(resolve(TRON_CHAIN_ID, { execute: false })).toMatchObject({
    expanded: { quote: "firm", execute: false },
  });
  expect(resolve(ARBITRUM)).toMatchObject({ expanded: { quote: "firm", execute: true } });
});

describe("exact_output (item 404)", () => {
  it("is the Worker's per-route flag, literal true only", () => {
    const model = resolveRouteModel(
      capabilities([
        { ...chainRoute(BASE, "USDC", ARBITRUM, "USDC"), exact_output: true },
        { ...chainRoute(ARBITRUM, "USDC", BASE, "USDC"), exact_output: "true" },
        chainRoute(BASE, "USDC", ETHEREUM, "USDC"),
      ]),
      "live",
    );
    const usdc = (chainId: SelectableChainId) => configuredToken(chainId, "USDC");
    const flag = (from: SelectableChainId, to: SelectableChainId) => {
      const resolved = model.resolve(
        { chainId: from, token: usdc(from) },
        { kind: "chain", chainId: to, token: usdc(to) },
      );
      return resolved.status === "available" ? resolved.exactOutput : null;
    };
    expect(flag(BASE, ARBITRUM)).toBe(true);
    expect(flag(ARBITRUM, BASE)).toBe(false);
    expect(flag(BASE, ETHEREUM)).toBe(false);
  });

  // The staging report (item 404): the Worker's row for Base USDC -> Ethereum
  // USDC, Public, says exact_output, and the published 0.6.0 resolved it as
  // { status, privacyModes } with no exactOutput, so the widget kept Receive
  // read-only. The whole path from the wire row must carry the flag.
  it("carries a wire row's exact_output: true and own limit onto the resolved EVM route", () => {
    const row = chainRoute(BASE, "USDC", ETHEREUM, "USDC");
    const model = resolveRouteModel(
      capabilities([{ ...row, exact_output: true, max_order_usd: 500 }]),
      "live",
    );
    const { origin, destination } = selectedRoute(model, BASE, "USDC", ETHEREUM, "USDC");
    expect(model.resolve(origin, destination)).toEqual({
      status: "available",
      privacyModes: ["public"],
      exactOutput: true,
      maxOrderUsd: 500,
    });
  });
});
