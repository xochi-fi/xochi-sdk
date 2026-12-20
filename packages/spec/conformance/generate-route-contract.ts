#!/usr/bin/env node
// Generates the SPEC 0.15.0 route-contract sets (SPEC §2.3, §3.3-§3.8, §4.7, §6.1), each with
// its `.schema.json`:
//
//   - `capability-routes-v2.json` (V1): the 0.14 and 0.15 documents of one deploy, the frozen
//     `legacy_route_classes` table and the route-parsing cases (SPEC §6.1).
//   - `quote-guarantee.json` (V2): firm and preview acceptance (SPEC §3.6).
//   - `mandate-binding.json` (V3): RouteMandate v2 binding against the stored firm quote (§3.7).
//   - `asset-ids.json` (V4): signed token spelling and recipient equality (§3.3, §6.1), with
//     XochiIntent struct hashes.
//   - `route-cost.json` (V5): `route_cost` / `market_impact` (§4.7).
//   - `long-tail-seller.json`: the long-tail Permit2 seller binding (§2.3), with Permit2 digests
//     and a substituted-spender signature.
//   - `http-cases.json` (H1-H8, H1b, H1c): the public HTTP cases, and the consumer-side checks
//     this package runs over the same bodies. Riddler runs H1-H7, H1b and H1c end to end; H8
//     only in its unit tests until it re-vendors the file.
//
// Every expected verdict and number below is written as DATA from SPEC 0.15.0, never computed
// by the evaluator that grades it (`test/route-contract.ts`). The only computed values are
// EIP-712 hashes and signatures, derived with ethers' generic primitives; nothing here imports
// `@xochi/signer`. Token addresses are the public mainnet deployments; seller, solver and
// arbitrary spender addresses are FIXTURES; the signer is PUBLIC Hardhat/Anvil test key #0.
//
// Run: npm run generate:route-contract -w @xochi/spec   (SPEC_VECTORS_DIR overrides the output dir)

import fs from "fs";
import path from "path";
import { ethers } from "ethers";

import { HARDHAT_TEST_KEYS, HERE, writeVectors } from "./_lib.js";

// --- Literals ------------------------------------------------------------------------------

const SPEC_VERSION = "0.15.0";
const LEGACY_SPEC_VERSION = "0.14.0";
const BITCOIN = 8253038;
const SOLANA = 792703809;
const CANTON = 253340876;
const NOW = 1796000000;

const EIP7528 = "0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE";
const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MAGIC_ARBITRUM = "0x539bde0d7dbd336b79148aa742883198bbf60342";

/** Discovery spelling (EIP-55) per chain; asset ids on routes are the lowercase form. */
const USDC: Readonly<Record<number, string>> = {
  1: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
  10: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
  137: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
  8453: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  42161: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
};
const DAI: Readonly<Record<number, string>> = {
  1: "0x6B175474E89094C44Da98b954EedeAC495271d0F",
  10: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
  8453: "0x50c5725949A6F0c72E6C4a641F24049A917DB0Cb",
  42161: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
};
const WETH: Readonly<Record<number, string>> = {
  1: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
  8453: "0x4200000000000000000000000000000000000006",
};

const lower = (s: string): string => s.toLowerCase();

// Fixture addresses (no funds, no role anywhere).
const SELLER_OLD = "0x1111111111111111111111111111111111111111";
const SELLER_NEW = "0x2222222222222222222222222222222222222222";
const SELLER_OPTIMISM = "0x3333333333333333333333333333333333333333";
const SOLVER_PERMIT2 = "0x4444444444444444444444444444444444444444";
const ARBITRARY_SPENDER = "0x5555555555555555555555555555555555555555";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";

const TAKER = new ethers.Wallet(HARDHAT_TEST_KEYS[0]);

// --- Shared JSON-schema pieces ---------------------------------------------------------------

const ANY = {};
const STRING = { type: "string" };
const INT = { type: "integer" };
const BOOL = { type: "boolean" };
const HEX32 = { type: "string", pattern: "^0x[0-9a-f]{64}$" };
const SIG = { type: "string", pattern: "^0x[0-9a-f]{130}$" };
const closed = (props: Record<string, unknown>, optional: readonly string[] = []) => ({
  type: "object",
  required: Object.keys(props).filter((k) => !optional.includes(k)),
  additionalProperties: false,
  properties: props,
});
const list = (items: unknown) => ({ type: "array", items });
const header = (name: string, title: string) => ({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: `https://spec.xochi.fi/conformance/${name}.schema.json`,
  title,
});
const fileHeader = (name: string) => ({
  $schema: { const: `./${name}.schema.json` },
  version: { const: 1 },
  spec_version: { const: SPEC_VERSION },
});
const verdictSchema = closed(
  { verdict: { enum: ["accept", "reject", "legacy"] }, reason: STRING },
  ["reason"],
);

// --- V1: capability routes v2 -----------------------------------------------------------------

type Json = Record<string, unknown>;

const routes014 = (
  JSON.parse(fs.readFileSync(path.join(HERE, "capability-routes.json"), "utf8")) as {
    routes: Json[];
  }
).routes;

const assetOf = (chainId: number, symbol: string): string => {
  const table = symbol === "USDC" ? USDC : symbol === "DAI" ? DAI : undefined;
  const address = table?.[chainId];
  if (address === undefined) throw new Error(`no asset id for ${chainId}:${symbol}`);
  return lower(address);
};

/** A 0.14 fixture row as the same deploy serves it in a 0.15 document. */
const keyLegacy = (row: Json): Json => {
  const origin = row.origin as { chain_id: number; token: string };
  const destination = row.destination as { kind: string; chain_id: number; token: string };
  return {
    origin: { ...origin, asset_id: assetOf(origin.chain_id, origin.token) },
    destination: {
      ...destination,
      asset_id: assetOf(destination.chain_id, destination.token),
    },
    privacy_modes: row.privacy_modes,
    settlement: "inventory",
    quote: "firm",
    execute: true,
  };
};

const origin = (chainId: number, token: string, assetId: string) => ({
  chain_id: chainId,
  token,
  asset_id: assetId,
});
const toChain = (chainId: number, token: string, assetId: string) => ({
  kind: "chain",
  chain_id: chainId,
  token,
  asset_id: assetId,
});

const ETH_ROW: Json = {
  origin: origin(8453, "USDC", lower(USDC[8453]!)),
  destination: toChain(8453, "ETH", lower(EIP7528)),
  privacy_modes: ["public"],
  settlement: "inventory",
  quote: "firm",
  execute: true,
};
const WETH_ROW: Json = {
  origin: origin(8453, "USDC", lower(USDC[8453]!)),
  destination: toChain(8453, "WETH", lower(WETH[8453]!)),
  privacy_modes: ["public"],
  settlement: "inventory",
  quote: "firm",
  execute: true,
};
const MAGIC_ROW: Json = {
  origin: origin(42161, "MAGIC", MAGIC_ARBITRUM),
  destination: toChain(8453, "USDC", lower(USDC[8453]!)),
  privacy_modes: ["public"],
  settlement: "liquidate_then_pay",
  quote: "preview",
  execute: false,
  swap_kinds: ["exact_input"],
  max_order_usd: 1000,
};
// SPEC 0.18: the long-tail row on a deploy offering every private mode (§6.1 `privacy_modes`,
// filtered by deploy). DOCUMENT_0_15 keeps MAGIC_ROW public-only, as a deploy with private
// payouts off serves it.
const LONG_TAIL_PRIVATE_ROW: Json = {
  ...MAGIC_ROW,
  privacy_modes: ["public", "stealth", "shielded"],
};
const BTC_ROW: Json = {
  origin: origin(42161, "USDC", lower(USDC[42161]!)),
  destination: toChain(BITCOIN, "BTC", "native"),
  privacy_modes: ["public"],
  settlement: "provider_route",
  quote: "firm",
  execute: true,
  swap_kinds: ["exact_input"],
  max_order_usd: 1000,
};
const SOL_ROW: Json = {
  origin: origin(42161, "USDC", lower(USDC[42161]!)),
  destination: toChain(SOLANA, "SOL", "native"),
  privacy_modes: ["public"],
  settlement: "provider_route",
  quote: "firm",
  execute: true,
  swap_kinds: ["exact_input"],
  max_order_usd: 1000,
};
const SOLANA_USDC_ROW: Json = {
  origin: origin(42161, "USDC", lower(USDC[42161]!)),
  destination: toChain(SOLANA, "USDC", SOLANA_USDC),
  privacy_modes: ["public"],
  settlement: "provider_route",
  quote: "firm",
  execute: true,
  swap_kinds: ["exact_input"],
  max_order_usd: 1000,
};
const NONE_ROW: Json = {
  origin: origin(1, "USDC", lower(USDC[1]!)),
  destination: toChain(BITCOIN, "BTC", "native"),
  privacy_modes: ["public"],
  settlement: "provider_route",
  quote: "none",
  execute: false,
  swap_kinds: ["exact_input"],
  max_order_usd: 1000,
};
const NEW_CORRIDORS = [ETH_ROW, WETH_ROW, MAGIC_ROW, BTC_ROW, SOL_ROW, SOLANA_USDC_ROW, NONE_ROW];

const chain = (chainId: number, name: string, vmType: string, addressFormat: string) => ({
  chain_id: chainId,
  chain_name: name,
  vm_type: vmType,
  address_format: addressFormat,
});

const DOCUMENT_0_15: Json = {
  spec_version: SPEC_VERSION,
  chains: [
    chain(1, "Ethereum", "evm", "hex20"),
    chain(10, "Optimism", "evm", "hex20"),
    chain(137, "Polygon", "evm", "hex20"),
    chain(8453, "Base", "evm", "hex20"),
    chain(42161, "Arbitrum", "evm", "hex20"),
    { ...chain(BITCOIN, "Bitcoin", "utxo", "bech32"), roles: ["destination"] },
    { ...chain(SOLANA, "Solana", "svm", "base58"), roles: ["destination"] },
  ],
  tokens: [
    {
      symbol: "USDC",
      decimals: 6,
      roles: ["origin", "destination"],
      addresses: { ...USDC, [SOLANA]: SOLANA_USDC },
    },
    { symbol: "DAI", decimals: 18, roles: ["origin", "destination"], addresses: DAI },
    {
      symbol: "ETH",
      decimals: 18,
      roles: ["destination"],
      native: true,
      addresses: { 8453: EIP7528 },
    },
    { symbol: "WETH", decimals: 18, roles: ["destination"], addresses: WETH },
    { symbol: "MAGIC", decimals: 18, roles: ["origin"], addresses: { 42161: MAGIC_ARBITRUM } },
    {
      symbol: "BTC",
      decimals: 8,
      roles: ["destination"],
      native: true,
      addresses: { [BITCOIN]: "native" },
    },
    {
      symbol: "SOL",
      decimals: 9,
      roles: ["destination"],
      native: true,
      addresses: { [SOLANA]: "native" },
    },
  ],
  routes: [...routes014.map(keyLegacy), ...NEW_CORRIDORS],
};

const LEGACY_INDICES_0_15 = routes014.map((_, i) => i);

// The 0.14 producer's route classes, frozen from Riddler master 5c6becd6a as chain-local
// endpoints: a class admits a (chain, symbol) only where the producer can serve it.
//
// - Served chains: `integrations/xochi/config/chains.ex` `@mainnet_chain_ids` /
//   `@testnet_chain_ids`. One deploy serves one network, so both chain endpoints of a row are in
//   the same one. Registry-only chains (43114, 59144, 534352, 56, the Tron testnets) never are.
// - Deployments: `config/token_registry.ex` addresses, intersected with the served chains.
//   Origins need a pull path (registered ERC-20 via ERC-3009/Permit2; Tron USDT via deposit
//   address); destinations need the `:filling` capability, so USDC_E is origin-only.
// - Builders: `config/capabilities.ex` `same_symbol_routes/2` (DAI is not same-token routable),
//   `same_token_destination_routes/2` (DAI into Ethereum), `cross_chain_conversion_routes/2` and
//   `same_chain_conversion_routes/2`, `public_zk_money_routes/1` (any EVM origin of a route into
//   Ethereum DAI, plus Tron USDT), `shielded_routes/1` (ERC-3009 USDC sources only),
//   `canton_destination_routes/2` (any registered EVM origin with a CC pair, public only).
//
// Owner-approved new corridors are excluded: native ETH anywhere, WETH as a cross-token
// destination, and every Bitcoin or Solana endpoint.
const MAINNET_CHAINS = [8453, 1, 42161, 10, 137, 4663, 5042, 100, 728126428, 253340876];
const TESTNET_CHAINS = [84532, 11155111, 421614, 11155420, 4149314359];
const TRON = 728126428;
const CANTON_CHAINS = [CANTON, 4149314359];

const DEPLOYED: Readonly<Record<string, readonly number[]>> = {
  USDC: [1, 10, 137, 8453, 42161, 5042, 11155111, 84532, 11155420, 421614],
  USDT: [1, 10, 137, 8453, 42161, TRON, 11155111, 11155420, 84532, 421614],
  USDG: [4663],
  WETH: [1, 10, 8453, 42161, 137, 4663, 11155111, 11155420, 84532, 421614],
  USDC_E: [10, 42161, 137],
  DAI: [1, 10, 8453, 42161],
  PYUSD: [1, 42161],
  EURe: [1, 42161, 100],
  EURC: [1, 8453, 5042],
  ZCHF: [1, 8453],
  RAXOL: [4663],
};
const FILLABLE = Object.keys(DEPLOYED).filter((s) => s !== "USDC_E");
const endpoints = (
  symbols: readonly string[],
  keep: (chainId: number) => boolean = () => true,
): Record<string, number[]> =>
  Object.fromEntries(
    symbols
      .map((symbol) => [symbol, DEPLOYED[symbol]!.filter(keep)] as const)
      .filter(([, chains]) => chains.length > 0),
  );
const isEvm = (chainId: number) => chainId !== TRON && !CANTON_CHAINS.includes(chainId);
const isMainnetEvm = (chainId: number) => isEvm(chainId) && MAINNET_CHAINS.includes(chainId);
const CHAIN_MODES = ["public", "stealth"];

const LEGACY_ROUTE_CLASSES = [
  {
    class: "same_symbol_inventory",
    symbols: "same",
    origin_endpoints: endpoints(FILLABLE.filter((s) => s !== "DAI")),
    destination_kind: "chain",
    destination_endpoints: endpoints(FILLABLE.filter((s) => s !== "DAI")),
    chains: "cross_chain",
    privacy_modes: CHAIN_MODES,
  },
  {
    class: "same_token_destinations",
    symbols: "same",
    origin_endpoints: endpoints(["DAI"]),
    destination_kind: "chain",
    destination_endpoints: { DAI: [1] },
    chains: "any",
    privacy_modes: CHAIN_MODES,
  },
  {
    class: "cross_token_pairs",
    symbols: "different",
    origin_endpoints: endpoints(Object.keys(DEPLOYED)),
    destination_kind: "chain",
    destination_endpoints: endpoints(FILLABLE.filter((s) => s !== "WETH")),
    chains: "any",
    privacy_modes: CHAIN_MODES,
  },
  {
    class: "zk_money_public",
    symbols: "any",
    origin_endpoints: {
      ...endpoints(Object.keys(DEPLOYED), isMainnetEvm),
      USDT: [...DEPLOYED.USDT!.filter(isMainnetEvm), TRON],
    },
    destination_kind: "zk_money",
    destination_symbols: ["DAI"],
    chains: "any",
    privacy_modes: ["public"],
  },
  {
    class: "shielded_oxide",
    symbols: "any",
    origin_endpoints: endpoints(["USDC"], isEvm),
    destination_kind: "zk_money",
    destination_symbols: ["DAI"],
    chains: "any",
    privacy_modes: ["shielded"],
  },
  {
    class: "canton_cc",
    symbols: "any",
    origin_endpoints: endpoints(Object.keys(DEPLOYED), isEvm),
    destination_kind: "chain",
    destination_endpoints: { CC: CANTON_CHAINS },
    chains: "cross_chain",
    privacy_modes: ["public"],
  },
];
const LEGACY_NETWORKS = { mainnet: MAINNET_CHAINS, testnet: TESTNET_CHAINS };
/** `capabilities.ex` privacy modes: stealth is paid only on an EVM destination. */
const LEGACY_STEALTH_DESTINATIONS = [...MAINNET_CHAINS, ...TESTNET_CHAINS].filter(isEvm);

const EXPANDED_KEYS = ["settlement", "quote", "execute"] as const;
const strip = (row: Json): Json => {
  const out: Json = {};
  for (const [k, v] of Object.entries(row)) {
    if ((EXPANDED_KEYS as readonly string[]).includes(k)) continue;
    if (k === "swap_kinds" || k === "max_order_usd") continue;
    if (k === "origin" || k === "destination") {
      const { asset_id: _drop, ...rest } = v as Json;
      out[k] = rest;
      continue;
    }
    out[k] = v;
  }
  return out;
};
const without = (row: Json, key: string): Json => {
  const { [key]: _drop, ...rest } = row;
  return rest;
};
const withEndpoint = (row: Json, side: "origin" | "destination", patch: Json | null): Json => {
  const endpoint = row[side] as Json;
  const next =
    patch === null ? (({ asset_id: _drop, ...rest }) => rest)(endpoint) : { ...endpoint, ...patch };
  return { ...row, [side]: next };
};

const LEGACY_0 = keyLegacy(routes014[0]!);
const doc015 = (routes: Json[], extra: Json = {}): Json => ({
  spec_version: SPEC_VERSION,
  ...extra,
  routes,
});
const doc014 = (routes: Json[]): Json => ({ spec_version: LEGACY_SPEC_VERSION, routes });

type Accepted = { index: number; quote: string; execute: boolean; basis: string };
const explicit = (index: number, row: Json): Accepted => ({
  index,
  quote: row.quote as string,
  execute: row.execute as boolean,
  basis: "explicit",
});
const implied = (index: number): Accepted => ({
  index,
  quote: "firm",
  execute: true,
  basis: "legacy_implied",
});

/** One expanded row broken between two valid ones; only the broken one goes. */
const discardCase = (name: string, clause: string, bad: Json) => ({
  name,
  clause,
  requested: "0.15",
  document: doc015([LEGACY_0, bad, BTC_ROW]),
  expected: { routes: [explicit(0, LEGACY_0), explicit(2, BTC_ROW)] },
});

const lookup = (
  name: string,
  originQ: Json,
  destinationQ: Json,
  mode: string,
  expected: string,
) => ({ name, origin: originQ, destination: destinationQ, privacy_mode: mode, expected });

/** Chains and tokens a 0.14 case document inherits (the 0.15 ones are `document_0_15`'s). */
const ENDPOINTS_0_14 = {
  chains: [
    chain(1, "Ethereum", "evm", "hex20"),
    chain(10, "Optimism", "evm", "hex20"),
    chain(137, "Polygon", "evm", "hex20"),
    chain(8453, "Base", "evm", "hex20"),
    chain(42161, "Arbitrum", "evm", "hex20"),
    chain(TRON, "Tron", "tvm", "base58check"),
    chain(4663, "Robinhood", "evm", "hex20"),
    chain(100, "Gnosis", "evm", "hex20"),
    { ...chain(CANTON, "Canton", "cvm", "canton_party"), roles: ["destination"] },
    chain(84532, "Base Sepolia", "evm", "hex20"),
    chain(11155111, "Sepolia", "evm", "hex20"),
    { ...chain(4149314359, "Canton TestNet", "cvm", "canton_party"), roles: ["destination"] },
  ],
  tokens: [
    {
      symbol: "USDC",
      decimals: 6,
      roles: ["origin", "destination"],
      addresses: {
        ...USDC,
        84532: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        11155111: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
      },
    },
    {
      symbol: "USDG",
      decimals: 6,
      roles: ["origin", "destination"],
      addresses: { 4663: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" },
    },
    {
      symbol: "EURe",
      decimals: 18,
      roles: ["origin", "destination"],
      addresses: {
        1: "0x39b8B6385416f4cA36a20319F70D28621895279D",
        100: "0x420CA0f9B9b604cE0fd9C18EF134C705e5Fa3430",
      },
    },
    { symbol: "DAI", decimals: 18, roles: ["origin", "destination"], addresses: DAI },
    {
      symbol: "USDT",
      decimals: 6,
      roles: ["origin", "destination"],
      addresses: {
        1: "0xdAC17F958D2ee523a2206206994597C13D831ec7",
        10: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
        8453: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
        [TRON]: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
      },
    },
    { symbol: "WETH", decimals: 18, roles: ["origin", "destination"], addresses: WETH },
    {
      symbol: "PYUSD",
      decimals: 6,
      roles: ["origin", "destination"],
      addresses: { 1: "0x6c3ea9036406852006290770BEdFcAbA0e23A0e8" },
    },
    {
      symbol: "USDC_E",
      decimals: 6,
      roles: ["origin"],
      addresses: { 42161: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8" },
    },
    {
      symbol: "CC",
      decimals: 10,
      roles: ["destination"],
      addresses: {
        [CANTON]: "DSO::1220b1431ef217342db44d516bb9befde802be7d8899637d290895fa58880f19accc",
        4149314359: "DSO::1220f22a8b8f2d813c25b9a684dc4dd52b532a0174d8e73a13cdf2baabfff7518337",
      },
    },
  ],
};

const keyless = (
  from: [number, string],
  to: [number, string] | ["zk_money", string],
  modes: string[] = ["public"],
): Json => ({
  origin: { chain_id: from[0], token: from[1] },
  destination:
    to[0] === "zk_money"
      ? { kind: "zk_money", token: to[1] }
      : { kind: "chain", chain_id: to[0], token: to[1] },
  privacy_modes: modes,
});

/** Rows Riddler's 0.14 producer emits on some deploy (routes_capability_test.exs, the canary). */
const PRODUCER_LEGACY_ROWS = [
  keyless([TRON, "USDT"], [8453, "USDT"]),
  keyless([8453, "USDT"], [TRON, "USDT"]),
  keyless([8453, "WETH"], [1, "WETH"], ["public", "stealth"]),
  keyless([8453, "DAI"], [1, "DAI"]),
  keyless([1, "DAI"], [1, "DAI"]),
  keyless([8453, "USDC"], [1, "DAI"], ["public", "stealth"]),
  keyless([1, "USDC"], [1, "PYUSD"]),
  keyless([42161, "USDC_E"], [10, "USDT"]),
  keyless([1, "USDT"], ["zk_money", "DAI"]),
  keyless([TRON, "USDT"], ["zk_money", "DAI"]),
  keyless([1, "USDC"], ["zk_money", "DAI"], ["shielded"]),
  keyless([84532, "USDC"], ["zk_money", "DAI"], ["shielded"]),
  keyless([1, "WETH"], ["zk_money", "DAI"]),
  keyless([8453, "USDC"], [CANTON, "CC"]),
  keyless([8453, "USDT"], [CANTON, "CC"]),
  keyless([8453, "DAI"], [CANTON, "CC"]),
  keyless([8453, "WETH"], [CANTON, "CC"]),
  keyless([84532, "USDC"], [4149314359, "CC"]),
  keyless([4663, "USDG"], [8453, "USDC"]),
  keyless([8453, "USDC"], [4663, "USDG"]),
  keyless([1, "EURe"], [100, "EURe"]),
  keyless([84532, "USDC"], [11155111, "USDC"]),
];

/** Keyless rows no 0.14 class admits. */
const NOT_LEGACY_ROWS = [
  keyless([42161, "USDC"], [SOLANA, "USDC"]),
  keyless([42161, "USDC"], [BITCOIN, "BTC"]),
  keyless([8453, "USDC"], [8453, "ETH"]),
  keyless([8453, "USDC"], [8453, "WETH"]),
  keyless([42161, "MAGIC"], [8453, "USDC"]),
  keyless([8453, "USDC"], [8453, "USDC"]),
  keyless([8453, "USDC"], [1, "USDC"], ["shielded"]),
  keyless([TRON, "USDC"], ["zk_money", "DAI"]),
  keyless([1, "USDC"], ["zk_money", "DAI"], ["public", "shielded"]),
  keyless([8453, "USDC"], [1, "CC"]),
  keyless([CANTON, "CC"], [8453, "USDC"]),
  keyless([8453, "VIRTUAL"], [1, "VIRTUAL"]),
  keyless([8453, "USDC"], [43114, "USDC"]),
  keyless([1, "USDC"], [TRON, "USDC"]),
  keyless([8453, "USDC"], [59144, "USDC"]),
  keyless([8453, "USDC"], [84532, "USDC"]),
  keyless([84532, "USDC"], ["zk_money", "DAI"]),
  keyless([8453, "USDC"], [4149314359, "CC"]),
  keyless([84532, "USDC"], [CANTON, "CC"]),
  keyless([10, "USDT"], [42161, "USDC_E"]),
  keyless([8453, "DAI"], [10, "DAI"]),
  keyless([8453, "PYUSD"], [1, "PYUSD"]),
  keyless([8453, "USDC"], [CANTON, "CC"], ["public", "stealth"]),
  keyless([1, "USDC"], ["zk_money", "DAI"], ["stealth"]),
  keyless([TRON, "USDT"], ["zk_money", "DAI"], ["shielded"]),
  keyless([1, "USDC"], [8453, "USDC"], ["public", "shielded"]),
  keyless([8453, "USDT"], [TRON, "USDT"], ["stealth"]),
  keyless([8453, "USDT"], [TRON, "USDT"], ["public", "stealth"]),
];

const V1_CASES = [
  {
    name: "a-0.14-document-legacy-implied",
    clause: "a",
    requested: "0.14",
    document: "document_0_14",
    expected: { routes: routes014.map((_, i) => implied(i)) },
  },
  {
    name: "a-0.15-document-explicit",
    clause: "a",
    requested: "0.15",
    document: "document_0_15",
    expected: {
      routes: (DOCUMENT_0_15.routes as Json[]).map((row, i) => explicit(i, row)),
    },
    lookups: [
      lookup(
        "btc-firm-executable",
        { chain_id: 42161, asset_id: USDC[42161] },
        { kind: "chain", chain_id: BITCOIN, asset_id: "native" },
        "public",
        "firm_executable",
      ),
      lookup(
        "btc-stealth-not-in-row",
        { chain_id: 42161, asset_id: USDC[42161] },
        { kind: "chain", chain_id: BITCOIN, asset_id: "native" },
        "stealth",
        "unavailable",
      ),
      lookup(
        "magic-preview-only",
        { chain_id: 42161, asset_id: MAGIC_ARBITRUM },
        { kind: "chain", chain_id: 8453, asset_id: USDC[8453] },
        "public",
        "preview_only",
      ),
      lookup(
        "none-row-listed-unquotable",
        { chain_id: 1, asset_id: USDC[1] },
        { kind: "chain", chain_id: BITCOIN, asset_id: "native" },
        "public",
        "listed_unquotable",
      ),
      lookup(
        "g-absent-pair-unavailable",
        { chain_id: 137, asset_id: USDC[137] },
        { kind: "chain", chain_id: SOLANA, asset_id: "native" },
        "public",
        "unavailable",
      ),
      lookup(
        "eth-checksummed-query-matches-lowercase-id",
        { chain_id: 8453, asset_id: USDC[8453] },
        { kind: "chain", chain_id: 8453, asset_id: EIP7528 },
        "public",
        "firm_executable",
      ),
      lookup(
        "solana-usdc-lowercased-mint-is-another-asset",
        { chain_id: 42161, asset_id: USDC[42161] },
        { kind: "chain", chain_id: SOLANA, asset_id: SOLANA_USDC.toLowerCase() },
        "public",
        "unavailable",
      ),
      lookup(
        "solana-native-is-not-the-system-program-alias",
        { chain_id: 42161, asset_id: USDC[42161] },
        { kind: "chain", chain_id: SOLANA, asset_id: "11111111111111111111111111111111" },
        "public",
        "unavailable",
      ),
    ],
  },
  discardCase("c-missing-quote", "c", without(BTC_ROW, "quote")),
  discardCase("c-missing-execute", "c", without(BTC_ROW, "execute")),
  discardCase("c-missing-settlement", "c", without(BTC_ROW, "settlement")),
  discardCase("c-quote-unknown", "c", { ...BTC_ROW, quote: "maybe" }),
  discardCase("c-execute-string", "c", { ...BTC_ROW, execute: "true" }),
  discardCase("c-settlement-unknown", "c", { ...BTC_ROW, settlement: "bridge" }),
  discardCase("c-missing-origin-asset-id", "c", withEndpoint(BTC_ROW, "origin", null)),
  discardCase("c-missing-destination-asset-id", "c", withEndpoint(BTC_ROW, "destination", null)),
  discardCase("c-preview-execute-true", "c", { ...MAGIC_ROW, execute: true }),
  discardCase("c-none-execute-true", "c", { ...NONE_ROW, execute: true }),
  discardCase("c-provider-route-not-public-only", "c", {
    ...BTC_ROW,
    privacy_modes: ["public", "stealth"],
  }),
  {
    // SPEC 0.18: a `liquidate_then_pay` row is no longer public-only; its `privacy_modes` are the
    // deploy's offered modes, so a private mode on it is kept, not discarded. Forward-compatible
    // consumer case: no deploy serves `shielded` on any row before §5.1 makes it live.
    name: "c-liquidate-then-pay-private-modes-kept",
    clause: "c",
    requested: "0.15",
    document: doc015([LEGACY_0, LONG_TAIL_PRIVATE_ROW, BTC_ROW]),
    expected: {
      routes: [explicit(0, LEGACY_0), explicit(1, LONG_TAIL_PRIVATE_ROW), explicit(2, BTC_ROW)],
    },
    lookups: ["public", "stealth", "shielded"].map((mode) =>
      lookup(
        `magic-${mode}-preview-only`,
        { chain_id: 42161, asset_id: MAGIC_ARBITRUM },
        { kind: "chain", chain_id: 8453, asset_id: USDC[8453] },
        mode,
        "preview_only",
      ),
    ),
  },
  discardCase("c-asset-id-empty", "c", withEndpoint(BTC_ROW, "destination", { asset_id: "" })),
  {
    name: "d-keyless-legacy-row-in-0.14",
    clause: "d",
    requested: "0.14",
    document: doc014([routes014[0]!, routes014[20]!]),
    expected: { routes: [implied(0), implied(1)] },
  },
  {
    name: "d-keyless-unrecognised-row-in-0.14",
    clause: "d",
    requested: "0.14",
    document: doc014([
      routes014[0]!,
      keyless([8453, "USDT"], [SOLANA, "USDT"]),
      { ...(routes014[1] as Json), privacy_modes: ["public", "shielded"] },
    ]),
    expected: { routes: [implied(0)] },
  },
  {
    name: "d-keyless-legacy-row-in-0.15",
    clause: "d",
    requested: "0.15",
    document: doc015([routes014[0]!, BTC_ROW]),
    expected: { routes: [explicit(1, BTC_ROW)] },
  },
  {
    name: "d2-strip-every-row-in-0.15",
    clause: "d2",
    requested: "0.15",
    document: doc015((DOCUMENT_0_15.routes as Json[]).map(strip)),
    expected: { routes: [] },
  },
  {
    name: "d2-strip-new-corridors-in-0.14",
    clause: "d2",
    requested: "0.14",
    document: doc014([routes014[0]!, ...NEW_CORRIDORS.map(strip)]),
    expected: { routes: [implied(0)] },
  },
  {
    name: "d3-0.14-body-to-0.15-request",
    clause: "d3",
    requested: "0.15",
    document: "document_0_14",
    expected: { routes: routes014.map((_, i) => implied(i)) },
  },
  {
    name: "d3-0.14-body-with-expanded-rows-to-0.15-request",
    clause: "d3",
    requested: "0.15",
    document: doc014([routes014[0]!, BTC_ROW, MAGIC_ROW]),
    expected: { routes: [implied(0)] },
  },
  {
    name: "d3-no-spec-version-no-routes",
    clause: "d3",
    requested: "0.15",
    document: { routes: [routes014[0]!, BTC_ROW] },
    expected: { routes: [] },
  },
  {
    name: "d3-unknown-spec-version-no-routes",
    clause: "d3",
    requested: "0.15",
    document: { spec_version: "0.13.0", routes: [routes014[0]!] },
    expected: { routes: [] },
  },
  {
    name: "d-producer-legacy-classes-in-0.14",
    clause: "d",
    requested: "0.14",
    document: doc014(PRODUCER_LEGACY_ROWS),
    expected: { routes: PRODUCER_LEGACY_ROWS.map((_, i) => implied(i)) },
  },
  {
    name: "d-not-producer-classes-in-0.14",
    clause: "d",
    requested: "0.14",
    document: doc014(NOT_LEGACY_ROWS),
    expected: { routes: [] },
  },
  {
    name: "e-duplicate-symbol-two-asset-ids",
    clause: "e",
    requested: "0.15",
    document: doc015([
      LEGACY_0,
      withEndpoint(WETH_ROW, "origin", { asset_id: "0x000000000000000000000000000000000000dead" }),
      BTC_ROW,
    ]),
    expected: { routes: [explicit(2, BTC_ROW)] },
  },
  {
    name: "e-asset-id-disagrees-with-tokens",
    clause: "e",
    requested: "0.15",
    document: doc015(
      [
        LEGACY_0,
        withEndpoint(ETH_ROW, "destination", {
          asset_id: "0x000000000000000000000000000000000000beef",
        }),
      ],
      { tokens: DOCUMENT_0_15.tokens },
    ),
    expected: { routes: [explicit(0, LEGACY_0)] },
  },
  {
    name: "e-asset-id-agrees-with-tokens-across-case",
    clause: "e",
    requested: "0.15",
    document: doc015([LEGACY_0, ETH_ROW], { tokens: DOCUMENT_0_15.tokens }),
    expected: { routes: [explicit(0, LEGACY_0), explicit(1, ETH_ROW)] },
  },
  {
    name: "unresolved-chain-0.15",
    clause: "h",
    requested: "0.15",
    document: doc015([LEGACY_0, BTC_ROW], {
      chains: (DOCUMENT_0_15.chains as Json[]).filter((c) => c.chain_id !== 8453),
    }),
    expected: { routes: [explicit(1, BTC_ROW)] },
  },
  {
    name: "unresolved-token-address-0.15",
    clause: "h",
    requested: "0.15",
    document: doc015([LEGACY_0, BTC_ROW], {
      tokens: (DOCUMENT_0_15.tokens as Json[]).map((t) =>
        t.symbol === "USDC"
          ? {
              ...t,
              addresses: Object.fromEntries(
                Object.entries(t.addresses as Json).filter(([k]) => k !== "42161"),
              ),
            }
          : t,
      ),
    }),
    expected: { routes: [explicit(0, LEGACY_0)] },
  },
  {
    name: "unresolved-native-token-row-0.15",
    clause: "h",
    requested: "0.15",
    document: doc015([LEGACY_0, SOL_ROW], {
      tokens: (DOCUMENT_0_15.tokens as Json[]).filter((t) => t.symbol !== "SOL"),
    }),
    expected: { routes: [explicit(0, LEGACY_0)] },
  },
  {
    name: "unresolved-chain-0.14",
    clause: "h",
    requested: "0.14",
    document: {
      spec_version: LEGACY_SPEC_VERSION,
      chains: ENDPOINTS_0_14.chains.filter((c) => c.chain_id !== 137),
      routes: [routes014[0]!, routes014[3]!],
    },
    expected: { routes: [implied(0)] },
  },
  {
    name: "unresolved-zk-money-token-0.14",
    clause: "h",
    requested: "0.14",
    document: {
      spec_version: LEGACY_SPEC_VERSION,
      tokens: ENDPOINTS_0_14.tokens.filter((t) => t.symbol !== "DAI"),
      routes: [routes014[0]!, keyless([1, "USDT"], ["zk_money", "DAI"])],
    },
    expected: { routes: [implied(0)] },
  },
  {
    name: "unresolved-origin-cannot-claim-chainless-kind",
    clause: "h",
    requested: "0.14",
    document: {
      spec_version: LEGACY_SPEC_VERSION,
      chains: ENDPOINTS_0_14.chains.filter((c) => c.chain_id !== 137),
      routes: [
        routes014[0]!,
        {
          origin: { chain_id: 137, token: "USDC", kind: "zk_money" },
          destination: { kind: "chain", chain_id: 8453, token: "USDC" },
          privacy_modes: ["public"],
        },
      ],
    },
    expected: { routes: [implied(0)] },
  },
  {
    name: "unresolved-empty-address-0.14",
    clause: "h",
    requested: "0.14",
    document: {
      spec_version: LEGACY_SPEC_VERSION,
      tokens: ENDPOINTS_0_14.tokens.map((t) =>
        t.symbol === "USDC" ? { ...t, addresses: { ...(t.addresses as Json), 137: "" } } : t,
      ),
      routes: [routes014[0]!, routes014[3]!],
    },
    expected: { routes: [implied(0)] },
  },
  {
    name: "f-quote-none-listed",
    clause: "f",
    requested: "0.15",
    document: doc015([NONE_ROW]),
    expected: { routes: [explicit(0, NONE_ROW)] },
  },
  {
    name: "routes-not-an-array-fails-closed",
    clause: "g",
    requested: "0.15",
    document: { spec_version: SPEC_VERSION, routes: { 0: BTC_ROW } },
    expected: { routes: [] },
  },
];

/** A row's network class: testnet if any chain it names is a testnet chain. */
const rowNetwork = (row: Json): "mainnet" | "testnet" => {
  const ids = [row.origin, row.destination]
    .filter(isRecordJson)
    .map((e) => e.chain_id)
    .filter((id): id is number => typeof id === "number");
  return ids.some((id) => TESTNET_CHAINS.includes(id)) ? "testnet" : "mainnet";
};
const isRecordJson = (v: unknown): v is Json => typeof v === "object" && v !== null;
const caseRows = (document: unknown): Json[] => {
  const doc =
    document === "document_0_14"
      ? { routes: routes014 }
      : document === "document_0_15"
        ? DOCUMENT_0_15
        : (document as Json);
  return Array.isArray(doc.routes) ? (doc.routes as Json[]).filter(isRecordJson) : [];
};
const withNetworks = <C extends { document: unknown; expected: { routes: Accepted[] } }>(c: C) => {
  const rowNetworks = caseRows(c.document).map(rowNetwork);
  return {
    ...c,
    row_networks: rowNetworks,
    expected: {
      ...c.expected,
      mainnet_picker: {
        routes: c.expected.routes.filter((r) => rowNetworks[r.index] === "mainnet"),
      },
    },
  };
};

const capabilityRoutesV2LookupOutcomes = [
  "firm_executable",
  "firm_not_executable",
  "preview_only",
  "listed_unquotable",
  "unavailable",
];
const routeSchema = { type: "object" };
const capabilityRoutesV2 = {
  $schema: "./capability-routes-v2.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  routes_0_14: "./capability-routes.json",
  composition:
    "document_0_14 is { spec_version: \"0.14.0\", ...endpoints_0_14, routes: routes_0_14's routes }. A case document object is shallow-merged over the endpoints of its own spec_version: document_0_15's chains and tokens when it is \"0.15.0\", endpoints_0_14 otherwise; a key the case carries replaces the base key whole. Every accepted row's origin and destination resolve in the merged document's chains[] and tokens[]. Each case's row_networks gives every document row's network class: testnet when any chain it names is in legacy_networks.testnet, mainnet otherwise. expected.routes is producer validity (what a 0.15 consumer accepts from that document); expected.mainnet_picker.routes is the subset a mainnet-only picker offers, the accepted rows whose class is mainnet.",
  endpoints_0_14: ENDPOINTS_0_14,
  settlements: ["inventory", "liquidate_then_pay", "provider_route", "escrow", "quote_through"],
  quote_values: ["firm", "preview", "none"],
  public_only_settlements: ["provider_route"],
  lookup_outcomes: capabilityRoutesV2LookupOutcomes,
  legacy_networks: LEGACY_NETWORKS,
  legacy_stealth_destinations: LEGACY_STEALTH_DESTINATIONS,
  legacy_route_classes: LEGACY_ROUTE_CLASSES,
  document_0_15: DOCUMENT_0_15,
  parity: { legacy_indices_0_15: LEGACY_INDICES_0_15 },
  cases: V1_CASES.map(withNetworks),
};
const acceptedSchema = closed({
  index: INT,
  quote: { enum: ["firm", "preview", "none"] },
  execute: BOOL,
  basis: { enum: ["explicit", "legacy_implied"] },
});
const endpointMapSchema = { type: "object", additionalProperties: list(INT) };
const capabilityRoutesV2Schema = {
  ...header("capability-routes-v2", "Xochi capability routes, SPEC 0.15 (V1)"),
  ...closed({
    ...fileHeader("capability-routes-v2"),
    routes_0_14: { const: "./capability-routes.json" },
    composition: STRING,
    endpoints_0_14: closed({ chains: list({ type: "object" }), tokens: list({ type: "object" }) }),
    settlements: list(STRING),
    quote_values: list(STRING),
    public_only_settlements: list(STRING),
    lookup_outcomes: list(STRING),
    legacy_networks: closed({ mainnet: list(INT), testnet: list(INT) }),
    legacy_stealth_destinations: list(INT),
    legacy_route_classes: list(
      closed(
        {
          class: STRING,
          symbols: { enum: ["same", "different", "any"] },
          origin_endpoints: endpointMapSchema,
          destination_kind: { enum: ["chain", "zk_money"] },
          destination_endpoints: endpointMapSchema,
          destination_symbols: list(STRING),
          chains: { enum: ["cross_chain", "same_chain", "any"] },
          privacy_modes: list(STRING),
        },
        ["destination_endpoints", "destination_symbols"],
      ),
    ),
    document_0_15: { type: "object" },
    parity: closed({ legacy_indices_0_15: list(INT) }),
    cases: list(
      closed(
        {
          name: STRING,
          clause: STRING,
          requested: { enum: ["0.14", "0.15"] },
          document: { oneOf: [{ enum: ["document_0_14", "document_0_15"] }, { type: "object" }] },
          row_networks: list({ enum: ["mainnet", "testnet"] }),
          expected: closed({
            routes: list(acceptedSchema),
            mainnet_picker: closed({ routes: list(acceptedSchema) }),
          }),
          lookups: list(
            closed({
              name: STRING,
              origin: routeSchema,
              destination: routeSchema,
              privacy_mode: STRING,
              expected: {
                enum: capabilityRoutesV2LookupOutcomes,
              },
            }),
          ),
        },
        ["lookups"],
      ),
    ),
  }),
};

// --- V2: quote guarantee ------------------------------------------------------------------------

const XOCHI_TYPES = {
  XochiIntent: [
    { name: "intentId", type: "string" },
    { name: "quoteId", type: "string" },
    { name: "wallet", type: "address" },
    { name: "recipient", type: "string" },
    { name: "fromChainId", type: "uint256" },
    { name: "toChainId", type: "uint256" },
    { name: "fromToken", type: "string" },
    { name: "toToken", type: "string" },
    { name: "fromAmount", type: "uint256" },
    { name: "toAmount", type: "uint256" },
    { name: "settlementPreference", type: "string" },
    { name: "deadline", type: "uint256" },
  ],
};
const xochiDomain = (chainId: number) => ({
  name: "Xochi",
  version: "3",
  chainId,
  salt: ethers.keccak256(ethers.toUtf8Bytes("3")),
});

const BTC_RECIPIENT = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const EVM_RECIPIENT = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const inventoryRoute = {
  origin: { chain_id: 42161, asset_id: lower(USDC[42161]!) },
  destination: { kind: "chain", chain_id: 8453, asset_id: lower(USDC[8453]!) },
  privacy_modes: ["public", "stealth"],
  settlement: "inventory",
};
const btcRoute = {
  origin: { chain_id: 42161, asset_id: lower(USDC[42161]!) },
  destination: { kind: "chain", chain_id: BITCOIN, asset_id: "native" },
  privacy_modes: ["public"],
  settlement: "provider_route",
};

const exactRequest = {
  from_chain_id: 42161,
  to_chain_id: 8453,
  from_token: USDC[42161],
  to_token: USDC[8453],
  recipient_address: EVM_RECIPIENT,
  settlement_preference: "public",
};
const btcRequest = {
  from_chain_id: 42161,
  to_chain_id: BITCOIN,
  from_token: USDC[42161],
  to_token: "native",
  recipient_address: BTC_RECIPIENT.toUpperCase(),
  settlement_preference: "public",
};

const message = (patch: Json): Json => ({
  intentId: "i_0328",
  quoteId: "q_0328",
  wallet: TAKER.address,
  recipient: EVM_RECIPIENT,
  fromChainId: 42161,
  toChainId: 8453,
  fromToken: lower(USDC[42161]!),
  toToken: lower(USDC[8453]!),
  fromAmount: "1000000",
  toAmount: "1000000",
  settlementPreference: "public",
  deadline: NOW + 300,
  ...patch,
});

const firm = (patch: Json, msgPatch: Json = {}): Json => {
  const m = message(msgPatch);
  return {
    quote_kind: "firm",
    quote_id: m.quoteId,
    intent_id: m.intentId,
    to_amount: String(m.toAmount),
    guaranteed_to_amount: String(m.toAmount),
    expected_to_amount: String(m.toAmount),
    delivery: "exact",
    min_to_amount: "995000",
    expires_at: m.deadline,
    expiry_basis: "riddler_ttl",
    eip712: { domain: xochiDomain(m.fromChainId as number), message: m },
    ...patch,
  };
};

const btcMsg = {
  recipient: BTC_RECIPIENT,
  toChainId: BITCOIN,
  toToken: "native",
  toAmount: "995",
  deadline: NOW + 60,
};
const atLeast = (patch: Json = {}, msgPatch: Json = {}): Json =>
  firm(
    {
      to_amount: "995",
      guaranteed_to_amount: "995",
      expected_to_amount: "1000",
      delivery: "at_least",
      min_to_amount: "990",
      expires_at: NOW + 60,
      expiry_basis: "source_quote",
      ...patch,
    },
    { ...btcMsg, ...msgPatch },
  );

const preview = (patch: Json = {}): Json => ({
  quote_kind: "preview",
  expected_to_amount: "1000000",
  to_amount: "1000000",
  min_to_amount: "995000",
  expires_at: NOW + 300,
  ...patch,
});

type QuoteCase = {
  name: string;
  negotiated: boolean;
  route_class: "legacy" | "new_corridor";
  request: Json;
  route: Json;
  now: number;
  signed_pull_nonces?: string[];
  pull_deadline_buffer_cap_seconds?: number;
  response: Json;
  expected: { verdict: string; reason?: string };
};
const accept = { verdict: "accept" };
const reject = (reason: string) => ({ verdict: "reject", reason });
const inv = (name: string, response: Json, expected: QuoteCase["expected"]): QuoteCase => ({
  name,
  negotiated: true,
  route_class: "legacy",
  request: exactRequest,
  route: inventoryRoute,
  now: NOW,
  response,
  expected,
});
const btc = (name: string, response: Json, expected: QuoteCase["expected"]): QuoteCase => ({
  name,
  negotiated: true,
  route_class: "new_corridor",
  request: btcRequest,
  route: btcRoute,
  now: NOW,
  response,
  expected,
});

const exactOutRequest = {
  ...exactRequest,
  swap_kind: "exact_output",
  output_amount: "1000000",
  max_from_amount: "1003000",
};
/** A firm exact-output quote: payout pinned to 1000000, input sized to 1002150. */
const exactOutFirm = (patch: Json = {}, msgPatch: Json = {}): Json =>
  firm({ from_amount: "1002150", ...patch }, { fromAmount: "1002150", ...msgPatch });
const exactOut = (name: string, response: Json, expected: QuoteCase["expected"]): QuoteCase => ({
  ...inv(name, response, expected),
  request: exactOutRequest,
});

// SPEC 0.18 §3.6: the declared pull method is a MUST on liquidate_then_pay, a SHOULD elsewhere.
const longTailRoute = {
  origin: { chain_id: 42161, asset_id: MAGIC_ARBITRUM },
  destination: { kind: "chain", chain_id: 8453, asset_id: lower(USDC[8453]!) },
  privacy_modes: ["public", "stealth"],
  settlement: "liquidate_then_pay",
  quote: "firm",
  execute: true,
};
const longTailRequest = {
  ...exactRequest,
  from_token: MAGIC_ARBITRUM,
  settlement_preference: "stealth",
};
const pullOf = (primaryType: string): Json => ({ primaryType, domain: {}, message: {} });
const ERC3009_PULL = pullOf("ReceiveWithAuthorization");
// SPEC 0.18 §2.3 "No pull without a fill": the firm long-tail quote names its execution order
// and the committed minimum proceeds; its Permit2 pull is the whole `fromAmount`, single-use.
const LONG_TAIL_PULL_DEADLINE = NOW + 300 + 120;
const longTailPull = (patch: Json = {}): Json => ({
  primaryType: "PermitWitnessTransferFrom",
  domain: {},
  message: {
    permitted: { token: lower(MAGIC_ARBITRUM), amount: "1000000" },
    nonce: "7",
    deadline: LONG_TAIL_PULL_DEADLINE,
    ...patch,
  },
});
const MIN_SALE_PROCEEDS = {
  chain_id: 42161,
  asset_id: lower(USDC[42161]!),
  decimals: 6,
  amount: "1004713",
};
const longTailFirm = (patch: Json, settlementPreference = "stealth"): Json =>
  firm(
    {
      payment_method: "permit2",
      pull_authorization: longTailPull(),
      execution_order: "atomic_sale",
      min_sale_proceeds: MIN_SALE_PROCEEDS,
      ...patch,
    },
    { fromToken: lower(MAGIC_ARBITRUM), settlementPreference },
  );
const longTailQuote = (
  name: string,
  response: Json,
  expected: QuoteCase["expected"],
): QuoteCase => ({
  name,
  negotiated: true,
  route_class: "new_corridor",
  request: longTailRequest,
  route: longTailRoute,
  now: NOW,
  response,
  expected,
});

// SPEC 0.19 §2.3: a long-tail shielded quote may name either execution order; the
// execution-order, proceeds and pull checks hold exactly as for stealth.
const longTailShieldedQuote = (
  name: string,
  patch: Json,
  expected: QuoteCase["expected"],
): QuoteCase => ({
  ...longTailQuote(name, longTailFirm(patch, "shielded"), expected),
  request: { ...longTailRequest, settlement_preference: "shielded" },
  route: { ...longTailRoute, privacy_modes: ["public", "stealth", "shielded"] },
});

const QUOTE_CASES: QuoteCase[] = [
  inv("firm-exact-valid", firm({}), accept),
  longTailQuote("long-tail-stealth-permit2-valid", longTailFirm({}), accept),
  longTailQuote(
    "long-tail-solver-fronted-valid",
    longTailFirm({ execution_order: "solver_fronted" }),
    accept,
  ),
  longTailShieldedQuote("long-tail-shielded-atomic-sale-valid", {}, accept),
  longTailShieldedQuote(
    "long-tail-shielded-solver-fronted-valid",
    { execution_order: "solver_fronted" },
    accept,
  ),
  longTailShieldedQuote(
    "long-tail-shielded-pull-then-sell-refused",
    { execution_order: "pull_then_sell" },
    reject("execution_order_unknown"),
  ),
  longTailShieldedQuote(
    "long-tail-shielded-min-proceeds-missing",
    { min_sale_proceeds: undefined },
    reject("min_proceeds_invalid"),
  ),
  longTailShieldedQuote(
    "long-tail-shielded-partial-pull",
    {
      pull_authorization: longTailPull({
        permitted: { token: lower(MAGIC_ARBITRUM), amount: "999999" },
      }),
    },
    reject("pull_amount_mismatch"),
  ),
  longTailShieldedQuote(
    "long-tail-shielded-declares-pimlico",
    { payment_method: "pimlico" },
    reject("payment_method_mismatch"),
  ),
  longTailQuote(
    "long-tail-pull-then-sell-refused",
    longTailFirm({ execution_order: "pull_then_sell" }),
    reject("execution_order_unknown"),
  ),
  longTailQuote(
    "long-tail-execution-order-missing",
    longTailFirm({ execution_order: undefined }),
    reject("execution_order_unknown"),
  ),
  longTailQuote(
    "long-tail-min-proceeds-missing",
    longTailFirm({ min_sale_proceeds: undefined }),
    reject("min_proceeds_invalid"),
  ),
  longTailQuote(
    "long-tail-min-proceeds-zero",
    longTailFirm({ min_sale_proceeds: { ...MIN_SALE_PROCEEDS, amount: "0" } }),
    reject("min_proceeds_invalid"),
  ),
  longTailQuote(
    "long-tail-min-proceeds-json-number",
    longTailFirm({ min_sale_proceeds: { ...MIN_SALE_PROCEEDS, amount: 1004713 } }),
    reject("min_proceeds_invalid"),
  ),
  longTailQuote(
    "long-tail-min-proceeds-other-chain",
    longTailFirm({
      min_sale_proceeds: { ...MIN_SALE_PROCEEDS, chain_id: 8453, asset_id: lower(USDC[8453]!) },
    }),
    reject("min_proceeds_invalid"),
  ),
  longTailQuote(
    "long-tail-min-proceeds-decimals-missing",
    longTailFirm({ min_sale_proceeds: { ...MIN_SALE_PROCEEDS, decimals: undefined } }),
    reject("min_proceeds_invalid"),
  ),
  longTailQuote(
    "long-tail-partial-pull",
    longTailFirm({
      pull_authorization: longTailPull({
        permitted: { token: lower(MAGIC_ARBITRUM), amount: "999999" },
      }),
    }),
    reject("pull_amount_mismatch"),
  ),
  longTailQuote(
    "long-tail-pull-deadline-before-expiry",
    longTailFirm({ pull_authorization: longTailPull({ deadline: NOW + 299 }) }),
    reject("pull_deadline_before_expiry"),
  ),
  longTailQuote(
    "long-tail-pull-deadline-equals-expiry",
    longTailFirm({ pull_authorization: longTailPull({ deadline: NOW + 300 }) }),
    accept,
  ),
  {
    ...longTailQuote(
      "long-tail-pull-nonce-already-signed",
      longTailFirm({}),
      reject("pull_nonce_reused"),
    ),
    signed_pull_nonces: ["7"],
  },
  {
    ...longTailQuote("long-tail-pull-nonce-fresh", longTailFirm({}), accept),
    signed_pull_nonces: ["6", "8"],
  },
  longTailQuote(
    "long-tail-pull-deadline-within-default-cap",
    longTailFirm({ pull_authorization: longTailPull({ deadline: NOW + 300 + 600 }) }),
    accept,
  ),
  longTailQuote(
    "long-tail-pull-deadline-beyond-default-cap",
    longTailFirm({ pull_authorization: longTailPull({ deadline: NOW + 300 + 601 }) }),
    reject("pull_deadline_too_far"),
  ),
  {
    ...longTailQuote("long-tail-pull-deadline-at-venue-cap", longTailFirm({}), accept),
    pull_deadline_buffer_cap_seconds: 120,
  },
  {
    ...longTailQuote(
      "long-tail-pull-deadline-beyond-venue-cap",
      longTailFirm({}),
      reject("pull_deadline_too_far"),
    ),
    pull_deadline_buffer_cap_seconds: 119,
  },
  inv(
    "preview-with-min-sale-proceeds",
    preview({ min_sale_proceeds: MIN_SALE_PROCEEDS }),
    reject("preview_signable"),
  ),
  longTailQuote(
    "long-tail-stealth-declares-pimlico",
    longTailFirm({ payment_method: "pimlico" }),
    reject("payment_method_mismatch"),
  ),
  longTailQuote(
    "long-tail-permit2-label-erc3009-pull",
    longTailFirm({
      pull_authorization: { ...longTailPull(), primaryType: "ReceiveWithAuthorization" },
    }),
    reject("payment_method_mismatch"),
  ),
  longTailQuote(
    "long-tail-payment-method-missing",
    longTailFirm({ payment_method: undefined }),
    reject("payment_method_mismatch"),
  ),
  {
    // SHOULD only: a non-long-tail stealth quote declaring pimlico beside an ERC-3009 pull is a
    // known producer deviation, and a client MUST NOT refuse it on this basis.
    ...inv(
      "non-long-tail-stealth-pimlico-accepted",
      firm(
        { payment_method: "pimlico", pull_authorization: ERC3009_PULL },
        { settlementPreference: "stealth" },
      ),
      accept,
    ),
    request: { ...exactRequest, settlement_preference: "stealth" },
  },
  btc("firm-at-least-valid", atLeast(), accept),
  inv(
    "firm-expected-below-guaranteed",
    firm({ expected_to_amount: "999999" }),
    reject("expected_below_guaranteed"),
  ),
  btc(
    "firm-at-least-expected-below-guaranteed",
    atLeast({ expected_to_amount: "994" }),
    reject("expected_below_guaranteed"),
  ),
  inv(
    "firm-exact-expected-differs",
    firm({ expected_to_amount: "1000001" }),
    reject("exact_expected_differs"),
  ),
  inv(
    "firm-guaranteed-not-signed",
    firm({ guaranteed_to_amount: "999999", expected_to_amount: "999999" }),
    reject("guaranteed_not_signed"),
  ),
  ...["0", "-1", "1e6", "1,000", "01", " 1000000"].map((g) =>
    inv(
      `firm-guaranteed-format-${JSON.stringify(g)}`,
      firm({ guaranteed_to_amount: g }),
      reject("amount_format"),
    ),
  ),
  inv(
    "firm-guaranteed-json-number",
    firm({ guaranteed_to_amount: 1000000 }),
    reject("amount_format"),
  ),
  inv("firm-expected-missing", firm({ expected_to_amount: undefined }), reject("amount_format")),
  inv("firm-delivery-unknown", firm({ delivery: "best_effort" }), reject("delivery_unknown")),
  inv(
    "firm-recipient-mismatch",
    firm({}, { recipient: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" }),
    reject("recipient_mismatch"),
  ),
  inv("firm-recipient-case-only", firm({}, { recipient: lower(EVM_RECIPIENT) }), accept),
  inv("firm-mode-mismatch", firm({}, { settlementPreference: "stealth" }), reject("mode_mismatch")),
  {
    ...inv(
      "firm-mode-not-in-route",
      firm({}, { settlementPreference: "shielded" }),
      reject("mode_not_in_route"),
    ),
    request: { ...exactRequest, settlement_preference: "shielded" },
  },
  inv("firm-from-chain-mismatch", firm({}, { fromChainId: 10 }), reject("route_mismatch")),
  inv("firm-to-chain-mismatch", firm({}, { toChainId: 1 }), reject("route_mismatch")),
  inv("firm-to-token-mismatch", firm({}, { toToken: lower(DAI[8453]!) }), reject("route_mismatch")),
  inv(
    "firm-from-token-mismatch",
    firm({}, { fromToken: lower(DAI[42161]!) }),
    reject("route_mismatch"),
  ),
  inv("firm-expires-at-not-deadline", firm({ expires_at: NOW + 301 }), reject("expiry_mismatch")),
  { ...inv("firm-expired-at-signing", firm({}), reject("expired")), now: NOW + 300 },
  btc("btc-recipient-uppercase-request-equal", atLeast(), accept),
  btc(
    "btc-recipient-other-program",
    atLeast({}, { recipient: "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3" }),
    reject("recipient_mismatch"),
  ),
  btc("btc-to-token-not-native", atLeast({}, { toToken: "bitcoin" }), reject("route_mismatch")),
  inv("preview-valid", preview(), accept),
  ...(
    [
      ["eip712", { domain: {}, message: {} }],
      ["pull_authorization", { type: "permit2" }],
      ["deposit_address", "0x00000000000000000000000000000000000000aa"],
      ["deposit_attestation", { signature: "0x" }],
      ["guaranteed_to_amount", "1000000"],
      ["delivery", "exact"],
    ] as const
  ).map(([field, value]) =>
    inv(`preview-carries-${field}`, preview({ [field]: value }), reject("preview_signable")),
  ),
  btc(
    "new-corridor-response-without-quote-kind",
    firm({ quote_kind: undefined }),
    reject("missing_quote_kind"),
  ),
  inv(
    "negotiated-response-without-quote-kind",
    firm({ quote_kind: undefined }),
    reject("missing_quote_kind"),
  ),
  {
    ...inv("legacy-unnegotiated-without-quote-kind", firm({ quote_kind: undefined }), {
      verdict: "legacy",
    }),
    negotiated: false,
  },
  inv("quote-kind-unknown", firm({ quote_kind: "indicative" }), reject("quote_kind_unknown")),
  // Receive-amount quotes (item 404): the payout is the named output, the input is sized.
  exactOut("exact-output-valid", exactOutFirm(), accept),
  exactOut(
    "exact-output-payout-differs",
    exactOutFirm({}, { toAmount: "999999" }),
    reject("exact_output_mismatch"),
  ),
  exactOut(
    "exact-output-delivery-at-least",
    exactOutFirm({ delivery: "at_least", expected_to_amount: "1000001" }),
    reject("exact_output_mismatch"),
  ),
  exactOut(
    "exact-output-from-amount-missing",
    exactOutFirm({ from_amount: undefined }),
    reject("from_amount_mismatch"),
  ),
  exactOut(
    "exact-output-from-amount-not-signed",
    exactOutFirm({}, { fromAmount: "1002151" }),
    reject("from_amount_mismatch"),
  ),
  exactOut(
    "exact-output-from-amount-above-max",
    exactOutFirm({ from_amount: "1003001" }, { fromAmount: "1003001" }),
    reject("from_amount_above_max"),
  ),
  {
    ...exactOut("exact-output-without-max", exactOutFirm(), reject("from_amount_above_max")),
    request: { ...exactOutRequest, max_from_amount: undefined },
  },
  {
    ...exactOut(
      "exact-output-route-exact-input-only",
      exactOutFirm(),
      reject("swap_kind_not_in_route"),
    ),
    route: { ...inventoryRoute, swap_kinds: ["exact_input"] },
  },
  {
    ...exactOut("exact-output-route-lists-it", exactOutFirm(), accept),
    route: { ...inventoryRoute, swap_kinds: ["exact_input", "exact_output"] },
  },
  {
    ...inv("exact-input-echo-valid", firm({ from_amount: "1000000" }), accept),
    request: { ...exactRequest, from_amount: "1000000" },
  },
  {
    ...inv(
      "exact-input-echo-differs",
      firm({ from_amount: "1000001" }, { fromAmount: "1000001" }),
      reject("from_amount_mismatch"),
    ),
    request: { ...exactRequest, from_amount: "1000000" },
  },
];

const dropUndefined = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const quoteGuarantee = {
  $schema: "./quote-guarantee.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  reasons: [
    "amount_format",
    "delivery_unknown",
    "expected_below_guaranteed",
    "exact_expected_differs",
    "exact_output_mismatch",
    "expired",
    "expiry_mismatch",
    "from_amount_above_max",
    "from_amount_mismatch",
    "guaranteed_not_signed",
    "missing_quote_kind",
    "mode_mismatch",
    "execution_order_unknown",
    "min_proceeds_invalid",
    "mode_not_in_route",
    "payment_method_mismatch",
    "pull_amount_mismatch",
    "pull_deadline_before_expiry",
    "pull_nonce_reused",
    "pull_deadline_too_far",
    "preview_signable",
    "quote_kind_unknown",
    "recipient_mismatch",
    "route_mismatch",
    "swap_kind_not_in_route",
  ],
  cases: dropUndefined(QUOTE_CASES),
};
const quoteGuaranteeSchema = {
  ...header("quote-guarantee", "Xochi firm/preview quote acceptance, SPEC 0.15-0.18 (V2)"),
  ...closed({
    ...fileHeader("quote-guarantee"),
    reasons: list(STRING),
    cases: list(
      closed(
        {
          name: STRING,
          negotiated: BOOL,
          route_class: { enum: ["legacy", "new_corridor"] },
          request: { type: "object" },
          route: { type: "object" },
          now: INT,
          response: { type: "object" },
          expected: verdictSchema,
          signed_pull_nonces: list(STRING),
          pull_deadline_buffer_cap_seconds: INT,
        },
        ["signed_pull_nonces", "pull_deadline_buffer_cap_seconds"],
      ),
    ),
  }),
};

// --- V3: mandate binding ---------------------------------------------------------------------------

// Item 314's signed RouteMandate v2 vector, vendored verbatim from raxol_payments
// `test/fixtures/route_mandate_v2.json` @ b7329a20. Its digest and signature are values this
// repo cannot edit: the runner recomputes the digest from `message` and recovers `human_wallet`.
const ITEM_314_SOURCE = "raxol_payments test/fixtures/route_mandate_v2.json @ b7329a20";
const ITEM_314 = {
  domain: {
    name: "Xochi Mandate",
    version: "2",
    chainId: 1,
    verifyingContract: "0x0000000000000000000000000000000000000000",
  },
  encode_type:
    "RouteMandate(address human_wallet,address agent_wallet,string[] scopes,uint256 max_amount_usd,uint256 max_calls,uint256 expires_at,bytes32 nonce,uint256 origin_chain_id,address origin_token,uint256 origin_amount,string dest_network,string dest_asset,uint8 recipient_mode,bytes recipient,uint256 min_net_out,uint16 max_slippage_bps)",
  message: {
    human_wallet: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
    agent_wallet: "0x2222222222222222222222222222222222222222",
    scopes: ["quote", "execute"],
    max_amount_usd: "100000",
    max_calls: "5",
    expires_at: "1900000000",
    nonce: "0xabababababababababababababababababababababababababababababababab",
    origin_chain_id: "42161",
    origin_token: "0x3333333333333333333333333333333333333333",
    origin_amount: "1000000000000000000",
    dest_network: "eip155:8453",
    dest_asset: "native",
    recipient_mode: "0",
    recipient: "0x4444444444444444444444444444444444444444",
    min_net_out: "995000000000000",
    max_slippage_bps: "50",
  },
  signature:
    "0x878e5b5701f4e81830a7b113bc468b2b9465044670ed2e87a84ce768c1f87f357d2edd4211b0d74760d2e35f36614efa36b0168b43bbeb9a52b285d546503da21c",
  digest: "0xc4b13af07133785ecc97e3ed1f85baf851b292333cbdcdbf964b308bb8d2bfd3",
};

const MANDATE_TYPES = {
  RouteMandate: [
    { name: "human_wallet", type: "address" },
    { name: "agent_wallet", type: "address" },
    { name: "scopes", type: "string[]" },
    { name: "max_amount_usd", type: "uint256" },
    { name: "max_calls", type: "uint256" },
    { name: "expires_at", type: "uint256" },
    { name: "nonce", type: "bytes32" },
    { name: "origin_chain_id", type: "uint256" },
    { name: "origin_token", type: "address" },
    { name: "origin_amount", type: "uint256" },
    { name: "dest_network", type: "string" },
    { name: "dest_asset", type: "string" },
    { name: "recipient_mode", type: "uint8" },
    { name: "recipient", type: "bytes" },
    { name: "min_net_out", type: "uint256" },
    { name: "max_slippage_bps", type: "uint16" },
  ],
};
if (
  ethers.TypedDataEncoder.from(MANDATE_TYPES).encodeType("RouteMandate") !== ITEM_314.encode_type
) {
  throw new Error("MANDATE_TYPES drifted from item 314's encodeType");
}

/** The item 314 vector's human wallet is secp256k1 key 1, public to everyone. */
const HUMAN = new ethers.Wallet("0x" + "0".repeat(63) + "1");
const mandateDigest = (message: Json): string =>
  ethers.TypedDataEncoder.hash(ITEM_314.domain, MANDATE_TYPES, message);
/** A wire envelope whose signature was made under `domain`; the domain itself is not sent. */
const signMandateUnder = (domain: Json, message: Json): Json => ({
  version: 2,
  message,
  signature: HUMAN.signingKey.sign(ethers.TypedDataEncoder.hash(domain, MANDATE_TYPES, message))
    .serialized,
});
const signMandate = (message: Json): Json => signMandateUnder(ITEM_314.domain, message);
/** A truly unversioned (v1-shaped) envelope: no `version` key at all. */
const unversioned = (envelope: Json): Json => {
  const { version: _drop, ...rest } = envelope;
  return rest;
};

const PULL_AMOUNT = "1000000";
const BTC_SCRIPT = "0x0014751e76e8199196d454941c45d1b3a323f1433bd6";
const btcClaims: Json = {
  ...ITEM_314.message,
  agent_wallet: lower(TAKER.address),
  origin_chain_id: "42161",
  origin_token: lower(USDC[42161]!),
  origin_amount: PULL_AMOUNT,
  dest_network: "bitcoin-mainnet",
  dest_asset: "native",
  recipient_mode: "0",
  recipient: BTC_SCRIPT,
  min_net_out: "990",
  max_slippage_bps: "50",
  expires_at: String(NOW + 600),
};
const btcRouteRow = {
  origin: { chain_id: 42161, asset_id: lower(USDC[42161]!) },
  destination: { kind: "chain", chain_id: BITCOIN, asset_id: "native" },
  privacy_modes: ["public"],
  settlement: "provider_route",
  quote: "firm",
  execute: true,
};
/** The authoritative stored order: normalized context, separate from any signed message. */
const btcOrder = {
  quote_id: "q_0328",
  intent_id: "i_0328",
  quote_kind: "firm",
  route_class: "new_corridor",
  route: btcRouteRow,
  wallet: TAKER.address,
  from_chain_id: 42161,
  from_token: lower(USDC[42161]!),
  from_amount: PULL_AMOUNT,
  to_chain_id: BITCOIN,
  to_token: "native",
  recipient: BTC_RECIPIENT.toUpperCase(),
  settlement_preference: "public",
  guaranteed_to_amount: "995",
  expected_to_amount: "1000",
  delivery: "at_least",
  slippage_bps: 50,
  expires_at: NOW + 60,
};
const btcIntent = message({ ...btcMsg, fromAmount: PULL_AMOUNT });

const item314Order = {
  quote_id: "q_0314",
  intent_id: "i_0314",
  quote_kind: "firm",
  route_class: "new_corridor",
  route: {
    origin: { chain_id: 42161, asset_id: ITEM_314.message.origin_token },
    destination: { kind: "chain", chain_id: 8453, asset_id: lower(EIP7528) },
    privacy_modes: ["public"],
    settlement: "inventory",
    quote: "firm",
    execute: true,
  },
  wallet: ITEM_314.message.agent_wallet,
  from_chain_id: 42161,
  from_token: ITEM_314.message.origin_token,
  from_amount: ITEM_314.message.origin_amount,
  to_chain_id: 8453,
  to_token: lower(EIP7528),
  recipient: ITEM_314.message.recipient,
  settlement_preference: "public",
  guaranteed_to_amount: "995000000000000",
  expected_to_amount: "995000000000000",
  delivery: "exact",
  slippage_bps: 50,
  expires_at: NOW + 60,
};
const item314Intent = message({
  intentId: "i_0314",
  quoteId: "q_0314",
  wallet: ethers.getAddress(ITEM_314.message.agent_wallet),
  recipient: ITEM_314.message.recipient,
  fromChainId: 42161,
  toChainId: 8453,
  fromToken: ITEM_314.message.origin_token,
  toToken: lower(EIP7528),
  fromAmount: ITEM_314.message.origin_amount,
  toAmount: "995000000000000",
  deadline: NOW + 60,
});
/** Exactly the X-Xochi-Delegation wire envelope Raxol emits: three keys, no domain. */
const ITEM_314_ENVELOPE = {
  version: 2,
  message: ITEM_314.message,
  signature: ITEM_314.signature,
};

// Stealth: secp256k1 G and 2G, compressed, as the spending and viewing keys.
const SPEND_KEY = "0x0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";
const VIEW_KEY = "0x02c6047f9441ed7d6d3045406e95c07cd85c778e4b8cef3ca7abac09b95c709ee5";
const stealthOrder = {
  ...btcOrder,
  route_class: "legacy",
  route: {
    origin: { chain_id: 42161, asset_id: lower(USDC[42161]!) },
    destination: { kind: "chain", chain_id: 8453, asset_id: lower(USDC[8453]!) },
    privacy_modes: ["public", "stealth"],
    settlement: "inventory",
    quote: "firm",
    execute: true,
  },
  to_chain_id: 8453,
  to_token: lower(USDC[8453]!),
  recipient: "0x00000000000000000000000000000000000000c1",
  settlement_preference: "stealth",
  stealth_spending_pub_key: SPEND_KEY,
  stealth_viewing_pub_key: VIEW_KEY,
  guaranteed_to_amount: "995000",
  expected_to_amount: "995000",
  delivery: "exact",
};
const stealthClaims = {
  ...btcClaims,
  dest_network: "eip155:8453",
  dest_asset: "erc20:" + lower(USDC[8453]!),
  recipient_mode: "1",
  recipient: SPEND_KEY + VIEW_KEY.slice(2),
  min_net_out: "990000",
};
const stealthIntent = message({
  fromAmount: PULL_AMOUNT,
  toAmount: "995000",
  recipient: "0x00000000000000000000000000000000000000c1",
  settlementPreference: "stealth",
  deadline: NOW + 60,
});

type MandateCase = {
  name: string;
  source?: string;
  phase: "authorize" | "pre_pull";
  now: number;
  mandate: Json;
  expected_mandate_digest?: string;
  signed_intent: Json;
  stored_order: Json;
  pull_amount: string;
  executions?: Json[];
  client_claim?: Json;
  re_race?: Json;
  sale_estimate?: Json;
  expected: { verdict: string; reason?: string; record?: Json };
};
type CaseInput = {
  claims?: Json;
  mandate?: Json;
  order?: Json;
  intent?: Json;
} & Partial<
  Pick<
    MandateCase,
    | "phase"
    | "now"
    | "pull_amount"
    | "executions"
    | "client_claim"
    | "re_race"
    | "sale_estimate"
    | "source"
  >
>;

const mc = (name: string, input: CaseInput, verdict: string, reason?: string): MandateCase => {
  const mandate = input.mandate ?? signMandate(input.claims ?? btcClaims);
  // What the verifier hashes: the message under item 314's fixed domain, whatever the signer used.
  let digest: string | undefined;
  try {
    digest = mandateDigest(mandate.message as Json);
  } catch {
    digest = undefined; // a message EIP-712 cannot encode has no digest
  }
  const intent = input.intent ?? btcIntent;
  return {
    name,
    ...(input.source === undefined ? {} : { source: input.source }),
    phase: input.phase ?? "authorize",
    now: input.now ?? NOW,
    mandate,
    ...(digest === undefined ? {} : { expected_mandate_digest: digest }),
    signed_intent: intent,
    stored_order: input.order ?? btcOrder,
    pull_amount: input.pull_amount ?? String(intent.fromAmount),
    ...(input.executions === undefined ? {} : { executions: input.executions }),
    ...(input.client_claim === undefined ? {} : { client_claim: input.client_claim }),
    ...(input.re_race === undefined ? {} : { re_race: input.re_race }),
    ...(input.sale_estimate === undefined ? {} : { sale_estimate: input.sale_estimate }),
    expected:
      verdict === "reject"
        ? { verdict, reason: reason! }
        : verdict === "replay"
          ? {
              verdict,
              record: (input.executions ?? []).find((x) => x.intent_id === intent.intentId)!,
            }
          : verdict === "legacy"
            ? { verdict }
            : {
                verdict,
                record: { mandate_digest: digest, intent_id: intent.intentId, state: "claimed" },
              },
  };
};
const claims = (patch: Json): Json => ({ ...btcClaims, ...patch });
const order = (patch: Json): Json => ({ ...btcOrder, ...patch });
const intent = (patch: Json): Json => ({ ...btcIntent, ...patch });
const BTC_DIGEST = mandateDigest(btcClaims);

const exactOrder = {
  ...btcOrder,
  route: {
    origin: { chain_id: 42161, asset_id: MAGIC_ARBITRUM },
    destination: { kind: "chain", chain_id: 8453, asset_id: lower(USDC[8453]!) },
    privacy_modes: ["public"],
    settlement: "liquidate_then_pay",
    quote: "firm",
    execute: true,
  },
  from_token: MAGIC_ARBITRUM,
  from_amount: "1000000000000000000000",
  to_chain_id: 8453,
  to_token: lower(USDC[8453]!),
  recipient: EVM_RECIPIENT,
  guaranteed_to_amount: "74000000",
  expected_to_amount: "74000000",
  delivery: "exact",
};
const exactClaims = claims({
  origin_token: MAGIC_ARBITRUM,
  origin_amount: "1000000000000000000000",
  dest_network: "eip155:8453",
  dest_asset: "erc20:" + lower(USDC[8453]!),
  recipient: lower(EVM_RECIPIENT),
  min_net_out: "73000000",
});
const exactIntent = message({
  fromToken: MAGIC_ARBITRUM,
  toChainId: 8453,
  toToken: lower(USDC[8453]!),
  fromAmount: "1000000000000000000000",
  toAmount: "74000000",
  deadline: NOW + 60,
});

const tampered = (): Json => {
  const m = signMandate(btcClaims);
  return { ...m, message: { ...(m.message as Json), min_net_out: "1" } };
};

const MANDATE_CASES: MandateCase[] = [
  mc(
    "item-314-vector-binds-stored-order",
    {
      mandate: ITEM_314_ENVELOPE,
      order: item314Order,
      intent: item314Intent,
      source: ITEM_314_SOURCE,
    },
    "accept",
  ),
  mc(
    "item-314-vector-stored-intent-id-mismatch",
    {
      mandate: ITEM_314_ENVELOPE,
      order: { ...item314Order, intent_id: "i_other" },
      intent: item314Intent,
      source: ITEM_314_SOURCE,
    },
    "reject",
    "stored_order_mismatch",
  ),
  mc(
    "item-314-vector-stored-quote-id-mismatch",
    {
      mandate: ITEM_314_ENVELOPE,
      order: { ...item314Order, quote_id: "q_other" },
      intent: item314Intent,
      source: ITEM_314_SOURCE,
    },
    "reject",
    "stored_order_mismatch",
  ),
  mc("at-least-boundary-pass", {}, "accept"),
  mc(
    "stealth-meta-keys-bind",
    { claims: stealthClaims, order: stealthOrder, intent: stealthIntent },
    "accept",
  ),
  mc(
    "stealth-meta-keys-differ",
    {
      claims: { ...stealthClaims, recipient: VIEW_KEY + SPEND_KEY.slice(2) },
      order: stealthOrder,
      intent: stealthIntent,
    },
    "reject",
    "mandate_claims_mismatch",
  ),
  mc("mandate-signature-tampered", { mandate: tampered() }, "reject", "mandate_signature"),
  mc(
    "valid-signature-under-domain-version-1",
    { mandate: signMandateUnder({ ...ITEM_314.domain, version: "1" }, btcClaims) },
    "reject",
    "mandate_signature",
  ),
  mc(
    "item-314-envelope-with-a-domain-key-refused",
    {
      mandate: { ...ITEM_314_ENVELOPE, domain: ITEM_314.domain },
      order: item314Order,
      intent: item314Intent,
    },
    "reject",
    "mandate_malformed",
  ),
  mc(
    "envelope-with-unknown-key-refused",
    { mandate: { ...signMandate(btcClaims), kid: "k1" } },
    "reject",
    "mandate_malformed",
  ),
  mc("mandate-scope-without-execute", { claims: claims({ scopes: ["quote"] }) }, "reject", "scope"),
  mc(
    "retry-of-recorded-execution-replays-its-state",
    { executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_0328", state: "settling" }] },
    "replay",
  ),
  mc(
    "retry-of-completed-execution-replays",
    { executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_0328", state: "completed" }] },
    "replay",
  ),
  mc(
    "second-intent-after-completed-refused-max-calls-5",
    {
      claims: claims({ max_calls: "5" }),
      executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_a", state: "completed" }],
    },
    "reject",
    "mandate_spent",
  ),
  ...(["claimed", "settling", "in_doubt", "refund_pending", "unlisted_future_state"] as const).map(
    (state) =>
      mc(
        `second-intent-while-first-${state}`,
        { executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_a", state }] },
        "reject",
        "mandate_in_use",
      ),
  ),
  ...(["refunded", "failed", "expired"] as const).map((state) =>
    mc(
      `second-intent-after-first-${state}`,
      { executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_a", state }] },
      "accept",
    ),
  ),
  mc(
    "call-budget-spent-by-failed-attempts",
    {
      claims: claims({ max_calls: "2" }),
      executions: [
        {
          mandate_digest: mandateDigest(claims({ max_calls: "2" })),
          intent_id: "i_a",
          state: "failed",
        },
        {
          mandate_digest: mandateDigest(claims({ max_calls: "2" })),
          intent_id: "i_b",
          state: "refunded",
        },
      ],
    },
    "reject",
    "max_calls",
  ),
  mc(
    "other-mandate-executions-do-not-count",
    {
      claims: claims({ max_calls: "1" }),
      executions: [{ mandate_digest: BTC_DIGEST, intent_id: "i_a", state: "completed" }],
    },
    "accept",
  ),
  mc("stored-order-not-firm", { order: order({ quote_kind: "preview" }) }, "reject", "not_firm"),
  mc(
    "route-execute-false",
    { order: order({ route: { ...btcRouteRow, execute: false } }) },
    "reject",
    "route_not_executable",
  ),
  mc(
    "route-preview",
    { order: order({ route: { ...btcRouteRow, quote: "preview", execute: false } }) },
    "reject",
    "route_not_executable",
  ),
  mc(
    "route-row-destination-differs-from-order",
    {
      order: order({
        route: {
          ...btcRouteRow,
          destination: { kind: "chain", chain_id: SOLANA, asset_id: "native" },
        },
      }),
    },
    "reject",
    "route_mismatch",
  ),
  mc(
    "route-row-origin-differs-from-order",
    {
      order: order({
        route: { ...btcRouteRow, origin: { chain_id: 42161, asset_id: lower(DAI[42161]!) } },
      }),
    },
    "reject",
    "route_mismatch",
  ),
  mc(
    "mode-not-in-route-row",
    { order: order({ route: { ...btcRouteRow, privacy_modes: ["stealth"] } }) },
    "reject",
    "mode_not_in_route",
  ),
  mc(
    "stored-expiry-missing",
    { order: order({ expires_at: undefined }) },
    "reject",
    "expiry_mismatch",
  ),
  mc(
    "stored-expiry-mismatch",
    { order: order({ expires_at: NOW + 61 }) },
    "reject",
    "expiry_mismatch",
  ),
  ...(
    [
      ["wallet", { wallet: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" }],
      [
        "recipient",
        { recipient: "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3" },
      ],
    ] as const
  ).map(([field, patch]) =>
    mc(
      `stored-order-vs-signed-intent-${field}`,
      { order: order(patch) },
      "reject",
      "order_mismatch",
    ),
  ),
  ...(
    [
      ["from-chain", { fromChainId: 10 }],
      ["from-token", { fromToken: lower(DAI[42161]!) }],
      ["to-chain", { toChainId: SOLANA }],
      ["to-token", { toToken: "bitcoin" }],
      ["mode", { settlementPreference: "stealth" }],
    ] as const
  ).map(([field, patch]) =>
    mc(
      `signed-intent-vs-stored-order-${field}`,
      { intent: intent(patch) },
      "reject",
      "order_mismatch",
    ),
  ),
  mc(
    "stored-order-from-amount",
    { order: order({ from_amount: "999999" }) },
    "reject",
    "amount_binding",
  ),
  mc("pull-amount-differs", { pull_amount: "1000001" }, "reject", "amount_binding"),
  mc(
    "mandate-origin-amount-differs",
    { claims: claims({ origin_amount: "999999" }) },
    "reject",
    "amount_binding",
  ),
  ...(
    [
      ["agent-wallet", { agent_wallet: "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc" }],
      ["origin-chain", { origin_chain_id: "10" }],
      ["origin-token", { origin_token: lower(DAI[42161]!) }],
      ["dest-network", { dest_network: "solana-mainnet" }],
      ["dest-network-evm", { dest_network: "eip155:8253038" }],
      ["dest-asset", { dest_asset: "erc20:" + lower(USDC[8453]!) }],
      [
        "recipient-bytes",
        { recipient: "0x00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262" },
      ],
      ["recipient-mode", { recipient_mode: "1" }],
    ] as const
  ).map(([field, patch]) =>
    mc(
      `mandate-claims-vs-stored-order-${field}`,
      { claims: claims(patch) },
      "reject",
      "mandate_claims_mismatch",
    ),
  ),
  mc(
    "order-recipient-lowercase-bech32-equal",
    { order: order({ recipient: BTC_RECIPIENT }) },
    "accept",
  ),
  mc(
    "delivery-unknown",
    { order: order({ delivery: "best_effort" }) },
    "reject",
    "delivery_unknown",
  ),
  mc(
    "delivery-misspelled-cannot-skip-pre-pull-gate",
    {
      phase: "pre_pull",
      order: order({ delivery: "atleast" }),
      re_race: { expected_to_amount: "1001" },
    },
    "reject",
    "delivery_unknown",
  ),
  mc(
    "expected-below-guaranteed",
    { order: order({ expected_to_amount: "994" }) },
    "reject",
    "expected_below_guaranteed",
  ),
  mc(
    "exact-delivery-expected-differs",
    { order: order({ delivery: "exact" }) },
    "reject",
    "exact_expected_differs",
  ),
  mc(
    "guaranteed-not-signed",
    { intent: intent({ toAmount: "996" }) },
    "reject",
    "guaranteed_not_signed",
  ),
  mc(
    "guaranteed-below-min-net-out",
    { claims: claims({ min_net_out: "996" }) },
    "reject",
    "min_net_out",
  ),
  mc(
    "min-to-amount-satisfies-g-does-not",
    { claims: claims({ min_net_out: "996" }), client_claim: { min_to_amount: "996" } },
    "reject",
    "min_net_out",
  ),
  mc(
    "at-least-expected-1001-fails-slippage",
    { order: order({ expected_to_amount: "1001" }) },
    "reject",
    "slippage",
  ),
  mc(
    "client-expected-ignored-stored-used",
    { client_claim: { expected_to_amount: "995" }, order: order({ expected_to_amount: "1001" }) },
    "reject",
    "slippage",
  ),
  mc(
    "client-expected-ignored-stored-passes",
    { client_claim: { expected_to_amount: "5000" } },
    "accept",
  ),
  mc("max-slippage-9999-valid", { claims: claims({ max_slippage_bps: "9999" }) }, "accept"),
  mc(
    "max-slippage-10000-rejected",
    { claims: claims({ max_slippage_bps: "10000" }) },
    "reject",
    "slippage",
  ),
  mc("now-at-signed-deadline", { now: NOW + 60 }, "reject", "expired"),
  mc(
    "now-at-mandate-expiry",
    { claims: claims({ expires_at: String(NOW + 30) }), now: NOW + 30 },
    "reject",
    "expired",
  ),
  mc(
    "unversioned-legacy-mandate-new-corridor",
    { mandate: unversioned(signMandate(btcClaims)) },
    "reject",
    "legacy_mandate_new_corridor",
  ),
  mc(
    "unversioned-legacy-mandate-legacy-route",
    {
      mandate: unversioned(signMandate(stealthClaims)),
      order: stealthOrder,
      intent: stealthIntent,
    },
    "legacy",
  ),
  ...([1, 3] as const).map((version) =>
    mc(
      `explicit-version-${version}-on-legacy-route`,
      {
        mandate: { ...signMandate(stealthClaims), version },
        order: stealthOrder,
        intent: stealthIntent,
      },
      "reject",
      "mandate_version_unknown",
    ),
  ),
  mc(
    "valid-signature-under-another-chain-domain",
    { mandate: signMandateUnder({ ...ITEM_314.domain, chainId: 8453 }, btcClaims) },
    "reject",
    "mandate_signature",
  ),
  mc(
    "valid-signature-under-another-verifying-contract",
    {
      mandate: signMandateUnder(
        { ...ITEM_314.domain, verifyingContract: "0x0000000000000000000000000000000000000001" },
        btcClaims,
      ),
    },
    "reject",
    "mandate_signature",
  ),
  mc(
    "valid-signature-under-domain-with-salt",
    { mandate: signMandateUnder({ ...ITEM_314.domain, salt: ethers.ZeroHash }, btcClaims) },
    "reject",
    "mandate_signature",
  ),
  ...(
    [
      ["origin-token-not-an-address", { origin_token: "0xzz" }],
      ["max-calls-negative", { max_calls: "-1" }],
    ] as const
  ).map(([name, patch]) => {
    const m = signMandate(btcClaims);
    return mc(
      `exact-keys-${name}`,
      { mandate: { ...m, message: { ...(m.message as Json), ...patch } } },
      "reject",
      "mandate_malformed",
    );
  }),
  mc(
    "message-with-extra-field",
    { mandate: signMandate({ ...btcClaims, quote_id: "q_0328" }) },
    "reject",
    "mandate_malformed",
  ),
  mc(
    "pre-pull-at-least-rerace-1001-refuses",
    { phase: "pre_pull", re_race: { expected_to_amount: "1001" } },
    "reject",
    "expected_out_of_band",
  ),
  mc(
    "pre-pull-at-least-rerace-1000-proceeds",
    { phase: "pre_pull", re_race: { expected_to_amount: "1000" } },
    "accept",
  ),
  mc(
    "pre-pull-at-least-rerace-below-g-refuses",
    { phase: "pre_pull", re_race: { expected_to_amount: "994" } },
    "reject",
    "expected_out_of_band",
  ),
  mc(
    "pre-pull-at-least-no-rerace-refuses",
    { phase: "pre_pull" },
    "reject",
    "expected_out_of_band",
  ),
  mc(
    "pre-pull-stored-slippage-exceeds-mandate",
    {
      phase: "pre_pull",
      claims: claims({ max_slippage_bps: "49" }),
      order: order({ expected_to_amount: "995" }),
      re_race: { expected_to_amount: "995" },
    },
    "reject",
    "slippage",
  ),
  mc(
    "pre-pull-expired",
    { phase: "pre_pull", now: NOW + 60, re_race: { expected_to_amount: "1000" } },
    "reject",
    "expired",
  ),
  mc(
    "exact-sale-estimate-moves-result-unchanged",
    {
      phase: "pre_pull",
      claims: exactClaims,
      order: exactOrder,
      intent: exactIntent,
      sale_estimate: { expected_to_amount: "80000000" },
    },
    "accept",
  ),
  mc(
    "exact-sale-estimate-drops-mandate-unchanged",
    {
      claims: exactClaims,
      order: exactOrder,
      intent: exactIntent,
      sale_estimate: { expected_to_amount: "60000000" },
    },
    "accept",
  ),
];

/**
 * Steps against one digest, applied in the order an atomic store serializes them. A step's
 * record (accept, or a claim holder's refusal) is upserted into the ledger before the next.
 */
type Step = {
  actor: "worker" | "api_retry";
  phase: "authorize" | "pre_pull";
  signed_intent: Json;
  stored_order: Json;
  now?: number;
  claim_holder?: boolean;
  re_race?: Json;
};
const step = (
  intentId: string,
  actor: Step["actor"],
  phase: Step["phase"],
  extra: Partial<Step> = {},
): Step => ({
  actor,
  phase,
  signed_intent: intent({ intentId }),
  stored_order: order({ intent_id: intentId }),
  ...(actor === "worker" && phase === "pre_pull" ? { claim_holder: true } : {}),
  ...extra,
});
const rec = (intentId: string, state: string, digest = BTC_DIGEST) => ({
  mandate_digest: digest,
  intent_id: intentId,
  state,
});
const lastSlotClaims = claims({ max_calls: "2" });
const LAST_SLOT_DIGEST = mandateDigest(lastSlotClaims);
const RACES = [
  {
    name: "two-intents-race-one-digest",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [step("i_a", "worker", "authorize"), step("i_b", "worker", "authorize")],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "reject", reason: "mandate_in_use" },
    ],
  },
  {
    name: "two-intents-race-for-the-last-call",
    mandate: signMandate(lastSlotClaims),
    executions: [rec("i_x", "failed", LAST_SLOT_DIGEST)],
    steps: [step("i_a", "worker", "authorize"), step("i_b", "worker", "authorize")],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed", LAST_SLOT_DIGEST) },
      { verdict: "reject", reason: "mandate_in_use" },
    ],
  },
  {
    name: "winner-continues-to-the-pull",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [
      step("i_a", "worker", "authorize"),
      step("i_a", "api_retry", "authorize"),
      step("i_a", "worker", "pre_pull", { re_race: { expected_to_amount: "1000" } }),
      step("i_a", "api_retry", "pre_pull", { re_race: { expected_to_amount: "1000" } }),
      step("i_b", "worker", "authorize"),
    ],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "replay", record: rec("i_a", "claimed") },
      { verdict: "accept", record: rec("i_a", "pulling") },
      { verdict: "replay", record: rec("i_a", "pulling") },
      { verdict: "reject", reason: "mandate_in_use" },
    ],
  },
  {
    name: "winner-meets-a-stale-price-before-the-pull",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [
      step("i_a", "worker", "authorize"),
      step("i_a", "worker", "pre_pull", { re_race: { expected_to_amount: "1001" } }),
      step("i_a", "api_retry", "authorize"),
      step("i_b", "worker", "authorize"),
    ],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "reject", reason: "expected_out_of_band", record: rec("i_a", "failed") },
      { verdict: "replay", record: rec("i_a", "failed") },
      { verdict: "accept", record: rec("i_b", "claimed") },
    ],
  },
  {
    name: "winner-expires-before-the-pull",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [
      step("i_a", "worker", "authorize"),
      step("i_a", "worker", "pre_pull", { now: NOW + 60, re_race: { expected_to_amount: "1000" } }),
      step("i_a", "api_retry", "pre_pull", { now: NOW + 60 }),
    ],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "reject", reason: "expired", record: rec("i_a", "expired") },
      { verdict: "replay", record: rec("i_a", "expired") },
    ],
  },
  {
    name: "winner-rereads-a-mismatched-stored-order",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [
      step("i_a", "worker", "authorize"),
      step("i_a", "worker", "pre_pull", {
        stored_order: order({ intent_id: "i_other" }),
        re_race: { expected_to_amount: "1000" },
      }),
      step("i_a", "api_retry", "authorize"),
      step("i_b", "worker", "authorize"),
    ],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "reject", reason: "stored_order_mismatch", record: rec("i_a", "failed") },
      { verdict: "replay", record: rec("i_a", "failed") },
      { verdict: "accept", record: rec("i_b", "claimed") },
    ],
  },
  {
    name: "api-retry-never-runs-the-final-checks",
    mandate: signMandate(btcClaims),
    executions: [],
    steps: [
      step("i_a", "worker", "authorize"),
      step("i_a", "api_retry", "pre_pull", { re_race: { expected_to_amount: "1001" } }),
    ],
    expected: [
      { verdict: "accept", record: rec("i_a", "claimed") },
      { verdict: "replay", record: rec("i_a", "claimed") },
    ],
  },
];

const mandateBinding = {
  $schema: "./mandate-binding.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  normative_reference: "item 314 RouteMandate v2",
  item_314_source: ITEM_314_SOURCE,
  mandate_types: MANDATE_TYPES,
  item_314_encode_type: ITEM_314.encode_type,
  item_314_digest: ITEM_314.digest,
  mandate_domain: ITEM_314.domain,
  execution_states: {
    in_use: "any state but the three below, unknown ones included",
    spent: ["completed"],
    released: ["refunded", "failed", "expired"],
  },
  dest_networks: {
    "bitcoin-mainnet": BITCOIN,
    "solana-mainnet": SOLANA,
    "eip155:<chain_id>": "chain_id",
  },
  recipient_modes: { 0: "public", 1: "stealth", 2: "shielded" },
  reasons: [
    "amount_binding",
    "delivery_unknown",
    "exact_expected_differs",
    "expected_below_guaranteed",
    "expected_out_of_band",
    "expired",
    "expiry_mismatch",
    "guaranteed_not_signed",
    "legacy_mandate_new_corridor",
    "mandate_claims_mismatch",
    "mandate_in_use",
    "mandate_malformed",
    "mandate_signature",
    "mandate_spent",
    "mandate_version_unknown",
    "max_calls",
    "min_net_out",
    "mode_not_in_route",
    "not_firm",
    "order_mismatch",
    "route_mismatch",
    "route_not_executable",
    "scope",
    "slippage",
    "stored_order_mismatch",
  ],
  cases: dropUndefined(MANDATE_CASES),
  races: RACES,
};
const mandateBindingSchema = {
  ...header("mandate-binding", "Xochi RouteMandate v2 binding, SPEC 0.15 (V3)"),
  ...closed({
    ...fileHeader("mandate-binding"),
    normative_reference: STRING,
    item_314_source: STRING,
    mandate_types: { type: "object" },
    item_314_encode_type: STRING,
    item_314_digest: HEX32,
    mandate_domain: { type: "object" },
    execution_states: { type: "object" },
    races: list(
      closed({
        name: STRING,
        mandate: { type: "object" },
        executions: { type: "array" },
        steps: list({ type: "object" }),
        expected: list({ type: "object" }),
      }),
    ),
    dest_networks: { type: "object" },
    recipient_modes: { type: "object" },
    reasons: list(STRING),
    cases: list(
      closed(
        {
          name: STRING,
          source: STRING,
          phase: { enum: ["authorize", "pre_pull"] },
          now: INT,
          // The wire envelope is exactly {version, message, signature}; negative cases add keys.
          mandate: {
            type: "object",
            required: ["message", "signature"],
            properties: { version: INT, message: { type: "object" }, signature: SIG },
          },
          expected_mandate_digest: HEX32,
          signed_intent: { type: "object" },
          stored_order: { type: "object" },
          pull_amount: STRING,
          executions: list(closed({ mandate_digest: HEX32, intent_id: STRING, state: STRING })),
          client_claim: { type: "object" },
          re_race: { type: "object" },
          sale_estimate: { type: "object" },
          expected: closed(
            {
              verdict: { enum: ["accept", "reject", "replay", "legacy"] },
              reason: STRING,
              record: closed({ mandate_digest: HEX32, intent_id: STRING, state: STRING }),
            },
            ["reason", "record"],
          ),
        },
        [
          "source",
          "expected_mandate_digest",
          "executions",
          "client_claim",
          "re_race",
          "sale_estimate",
        ],
      ),
    ),
  }),
};

// --- V4: asset ids -----------------------------------------------------------------------------

const structHash = (m: Json): string =>
  ethers.TypedDataEncoder.hashStruct("XochiIntent", XOCHI_TYPES, m);
const digest = (m: Json): string =>
  ethers.TypedDataEncoder.hash(xochiDomain(m.fromChainId as number), XOCHI_TYPES, m);

const tokenVector = (
  name: string,
  chainId: number,
  discovery: string,
  signed: string,
  wrongSpelling: string | null,
) => {
  const m = message({
    fromChainId: 8453,
    toChainId: chainId,
    fromToken: lower(USDC[8453]!),
    toToken: signed,
  });
  return {
    name,
    chain_id: chainId,
    discovery,
    signed_to_token: signed,
    message: m,
    expected_struct_hash: structHash(m),
    expected_digest: digest(m),
    ...(wrongSpelling === null
      ? {}
      : {
          wrong_spelling: wrongSpelling,
          wrong_spelling_struct_hash: structHash({ ...m, toToken: wrongSpelling }),
        }),
  };
};

const TOKEN_VECTORS = [
  tokenVector("eth-eip7528", 8453, EIP7528, lower(EIP7528), EIP7528),
  tokenVector("weth-base", 8453, WETH[8453]!, lower(WETH[8453]!), null),
  tokenVector("weth-ethereum", 1, WETH[1]!, lower(WETH[1]!), WETH[1]!),
  tokenVector("btc-native", BITCOIN, "native", "native", "NATIVE"),
  tokenVector("sol-native", SOLANA, "native", "native", "11111111111111111111111111111111"),
  tokenVector("solana-usdc-mint", SOLANA, SOLANA_USDC, SOLANA_USDC, SOLANA_USDC.toLowerCase()),
];

const COMPARISONS = [
  { name: "evm-checksum-vs-lower", a: EIP7528, b: lower(EIP7528), equal: true },
  {
    name: "evm-upper-hex-vs-lower",
    a: "0x" + lower(EIP7528).slice(2).toUpperCase(),
    b: lower(EIP7528),
    equal: true,
  },
  { name: "evm-different-address", a: lower(WETH[8453]!), b: lower(EIP7528), equal: false },
  { name: "non-evm-native-exact", a: "native", b: "native", equal: true },
  { name: "non-evm-native-case", a: "native", b: "Native", equal: false },
  { name: "solana-mint-exact", a: SOLANA_USDC, b: SOLANA_USDC, equal: true },
  { name: "solana-mint-lowercased", a: SOLANA_USDC, b: SOLANA_USDC.toLowerCase(), equal: false },
  {
    name: "solana-native-vs-system-program",
    a: "native",
    b: "11111111111111111111111111111111",
    equal: false,
  },
  { name: "evm-shaped-prefix-is-not-evm", a: "0xabc", b: "0xABC", equal: false },
];

const P2WPKH = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const P2WSH = "bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3";
const P2TR = "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0";
const SOL_PUBKEY = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const RECIPIENTS = [
  { name: "btc-p2wpkh-same", chain_id: BITCOIN, a: P2WPKH, b: P2WPKH, expected: "equal" },
  {
    name: "btc-p2wpkh-uppercase",
    chain_id: BITCOIN,
    a: P2WPKH,
    b: P2WPKH.toUpperCase(),
    expected: "equal",
  },
  { name: "btc-p2wsh-same", chain_id: BITCOIN, a: P2WSH, b: P2WSH, expected: "equal" },
  {
    name: "btc-p2tr-uppercase",
    chain_id: BITCOIN,
    a: P2TR,
    b: P2TR.toUpperCase(),
    expected: "equal",
  },
  { name: "btc-p2wpkh-vs-p2wsh", chain_id: BITCOIN, a: P2WPKH, b: P2WSH, expected: "different" },
  { name: "btc-p2wpkh-vs-p2tr", chain_id: BITCOIN, a: P2WPKH, b: P2TR, expected: "different" },
  {
    name: "btc-mixed-case",
    chain_id: BITCOIN,
    a: P2WPKH,
    b: "bc1qW508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4",
    expected: "invalid",
  },
  {
    name: "btc-testnet",
    chain_id: BITCOIN,
    a: P2WPKH,
    b: "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx",
    expected: "invalid",
  },
  {
    name: "btc-bad-checksum",
    chain_id: BITCOIN,
    a: P2WPKH,
    b: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t5",
    expected: "invalid",
  },
  {
    name: "btc-v1-with-bech32-checksum",
    chain_id: BITCOIN,
    a: P2TR,
    b: "bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqh2y7hd",
    expected: "invalid",
  },
  {
    name: "btc-v0-with-bech32m-checksum",
    chain_id: BITCOIN,
    a: P2WPKH,
    b: "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kemeawh",
    expected: "invalid",
  },
  { name: "sol-same", chain_id: SOLANA, a: SOL_PUBKEY, b: SOL_PUBKEY, expected: "equal" },
  {
    name: "sol-case-changed",
    chain_id: SOLANA,
    a: SOL_PUBKEY,
    b: SOL_PUBKEY.toLowerCase(),
    expected: "different",
  },
  {
    name: "sol-not-32-bytes",
    chain_id: SOLANA,
    a: SOL_PUBKEY,
    b: SOL_PUBKEY.slice(0, -1),
    expected: "invalid",
  },
  {
    name: "sol-not-base58",
    chain_id: SOLANA,
    a: SOL_PUBKEY,
    b: "0" + SOL_PUBKEY.slice(1),
    expected: "invalid",
  },
];

const DECODED = [
  { address: P2WPKH, witness_version: 0, program: "0x751e76e8199196d454941c45d1b3a323f1433bd6" },
  {
    address: P2WSH,
    witness_version: 0,
    program: "0x1863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262",
  },
  {
    address: P2TR,
    witness_version: 1,
    program: "0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798",
  },
  { address: SOL_PUBKEY, witness_version: null, program: ethers.hexlify(base58Bytes(SOL_PUBKEY)) },
];

/** 32-byte big-endian decode of a base58 Solana key (ethers' decoder drops leading zeros). */
function base58Bytes(value: string): Uint8Array {
  return ethers.getBytes(ethers.toBeHex(ethers.decodeBase58(value), 32));
}

const assetIds = {
  $schema: "./asset-ids.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  types: XOCHI_TYPES,
  domain_version: "3",
  tokens: TOKEN_VECTORS,
  comparisons: COMPARISONS,
  recipients: RECIPIENTS,
  decoded: DECODED,
};
const assetIdsSchema = {
  ...header("asset-ids", "Xochi signed asset ids and recipient equality, SPEC 0.15 (V4)"),
  ...closed({
    ...fileHeader("asset-ids"),
    types: { type: "object" },
    domain_version: { const: "3" },
    tokens: list(
      closed(
        {
          name: STRING,
          chain_id: INT,
          discovery: STRING,
          signed_to_token: STRING,
          message: { type: "object" },
          expected_struct_hash: HEX32,
          expected_digest: HEX32,
          wrong_spelling: STRING,
          wrong_spelling_struct_hash: HEX32,
        },
        ["wrong_spelling", "wrong_spelling_struct_hash"],
      ),
    ),
    comparisons: list(closed({ name: STRING, a: STRING, b: STRING, equal: BOOL })),
    recipients: list(
      closed({
        name: STRING,
        chain_id: INT,
        a: STRING,
        b: STRING,
        expected: { enum: ["equal", "different", "invalid"] },
      }),
    ),
    decoded: list(
      closed({
        address: STRING,
        witness_version: { type: ["integer", "null"] },
        program: { type: "string", pattern: "^0x[0-9a-f]+$" },
      }),
    ),
  }),
};

// --- V5: route cost --------------------------------------------------------------------------

const price = (usd: string, observedAt: number, fresh = true) => ({
  usd,
  observed_at: observedAt,
  fresh,
});
const ok = (bps: number, at: number) => ({ status: "ok", bps, prices_observed_at: at });
const unavailable = (reason: string) => ({ status: "unavailable", reason });

const longTail = {
  settlement: "liquidate_then_pay",
  from_amount: "1000000000000000000000",
  origin_decimals: 18,
  origin_price: price("0.075458", NOW - 20),
  guaranteed_to_amount: "74000000",
  destination_decimals: 6,
  destination_price: price("1.0", NOW - 5),
  venue: {
    input: "1000000000000000000000",
    expected_output: "75000000",
    output_decimals: 6,
    output_price: price("1.0", NOW - 5),
  },
};
const provider = {
  settlement: "provider_route",
  from_amount: "100000000",
  origin_decimals: 6,
  origin_price: price("1", NOW - 10),
  guaranteed_to_amount: "204900",
  destination_decimals: 8,
  destination_price: price("47905.3", NOW - 30),
  venue: {
    input: "99800000",
    expected_output: "207000",
    output_decimals: 8,
    output_price: price("47905.3", NOW - 30),
  },
};
const ROUTE_COST_CASES = [
  {
    name: "long-tail-magic-to-usdc",
    input: longTail,
    expected: { route_cost: ok(194, NOW - 20), market_impact: ok(61, NOW - 20) },
  },
  {
    name: "provider-usdc-to-btc",
    input: provider,
    expected: { route_cost: ok(185, NOW - 30), market_impact: ok(64, NOW - 30) },
  },
  {
    name: "gain-rounds-toward-zero",
    input: {
      ...provider,
      destination_decimals: 6,
      destination_price: price("1", NOW - 10),
      guaranteed_to_amount: "100123456",
      venue: {
        input: "99800000",
        expected_output: "99900000",
        output_decimals: 6,
        output_price: price("1", NOW - 10),
      },
    },
    expected: { route_cost: ok(-12, NOW - 10), market_impact: ok(-10, NOW - 10) },
  },
  {
    name: "exact-zero",
    input: {
      ...provider,
      destination_decimals: 6,
      destination_price: price("1", NOW - 10),
      guaranteed_to_amount: "100000000",
      venue: null,
      settlement: "inventory",
    },
    expected: { route_cost: ok(0, NOW - 10), market_impact: { status: "not_applicable" } },
  },
  {
    name: "missing-destination-price",
    input: {
      ...longTail,
      destination_price: null,
      venue: { ...longTail.venue, output_price: null },
    },
    expected: {
      route_cost: unavailable("price_unobserved"),
      market_impact: unavailable("price_unobserved"),
    },
  },
  {
    name: "stale-origin-price",
    input: { ...longTail, origin_price: price("0.075458", NOW - 900, false) },
    expected: { route_cost: unavailable("price_stale"), market_impact: unavailable("price_stale") },
  },
  {
    name: "provider-no-venue-estimate",
    input: { ...provider, venue: null },
    expected: { route_cost: ok(185, NOW - 30), market_impact: unavailable("no_venue_estimate") },
  },
  {
    name: "inventory-not-applicable",
    input: {
      settlement: "inventory",
      from_amount: "1000000",
      origin_decimals: 6,
      origin_price: price("1", NOW - 10),
      guaranteed_to_amount: "994001",
      destination_decimals: 6,
      destination_price: price("1", NOW - 10),
      venue: null,
    },
    expected: { route_cost: ok(60, NOW - 10), market_impact: { status: "not_applicable" } },
  },
];

const metricSchema = {
  oneOf: [
    closed({ status: { const: "ok" }, bps: INT, prices_observed_at: INT }),
    closed({
      status: { const: "unavailable" },
      reason: { enum: ["price_unobserved", "price_stale", "no_venue_estimate"] },
    }),
    closed({ status: { const: "not_applicable" } }),
  ],
};
const priceSchema = {
  oneOf: [
    { type: "null" },
    closed({
      usd: { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$" },
      observed_at: INT,
      fresh: BOOL,
    }),
  ],
};
const UNITS = { type: "string", pattern: "^(0|[1-9][0-9]*)$" };
const routeCost = {
  $schema: "./route-cost.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  rounding: "ceil",
  cases: ROUTE_COST_CASES,
};
const routeCostSchema = {
  ...header("route-cost", "Xochi route_cost and market_impact, SPEC 0.15 (V5)"),
  ...closed({
    ...fileHeader("route-cost"),
    rounding: { const: "ceil" },
    cases: list(
      closed({
        name: STRING,
        input: closed({
          settlement: STRING,
          from_amount: UNITS,
          origin_decimals: INT,
          origin_price: priceSchema,
          guaranteed_to_amount: UNITS,
          destination_decimals: INT,
          destination_price: priceSchema,
          venue: {
            oneOf: [
              { type: "null" },
              closed({
                input: UNITS,
                expected_output: UNITS,
                output_decimals: INT,
                output_price: priceSchema,
              }),
            ],
          },
        }),
        expected: closed({ route_cost: metricSchema, market_impact: metricSchema }),
      }),
    ),
  }),
};

// --- Long-tail seller -------------------------------------------------------------------------

const PERMIT2_TYPES = {
  PermitWitnessTransferFrom: [
    { name: "permitted", type: "TokenPermissions" },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    { name: "witness", type: "OriginPullWitness" },
  ],
  OriginPullWitness: [{ name: "orderId", type: "bytes32" }],
  TokenPermissions: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ],
};
const permit2Domain = (chainId: number) => ({
  name: "Permit2",
  chainId,
  verifyingContract: PERMIT2,
});
const ORDER_ID = ethers.keccak256(ethers.toUtf8Bytes("xochi.spec.long-tail-seller.fixture"));
const permit = (spender: string, deadline = NOW + 360): Json => ({
  permitted: { token: MAGIC_ARBITRUM, amount: "1000000000000000000000" },
  spender,
  nonce: "328",
  deadline: String(deadline),
  witness: { orderId: ORDER_ID },
});
const permitDigest = (chainId: number, m: Json): string =>
  ethers.TypedDataEncoder.hash(permit2Domain(chainId), PERMIT2_TYPES, m);

/** Caller pins per venue, obtained outside each venue's channel. Old and new overlap by 3600 s. */
const VENUE = "venue-a";
const OTHER_VENUE = "venue-b";
const OTHER_VENUE_SELLER = "0x6666666666666666666666666666666666666666";
const SELLER_PINS = {
  [VENUE]: {
    42161: [
      { seller: SELLER_OLD, valid_from: NOW - 86400, valid_until: NOW + 3600 },
      { seller: SELLER_NEW, valid_from: NOW, valid_until: NOW + 86400 * 90 },
    ],
    10: [{ seller: SELLER_OPTIMISM, valid_from: NOW - 86400, valid_until: NOW + 86400 * 90 }],
  },
  [OTHER_VENUE]: {
    42161: [{ seller: OTHER_VENUE_SELLER, valid_from: NOW - 86400, valid_until: NOW + 86400 }],
  },
};
/** `/capabilities` discovery of venue-a: never a pin. Lists a seller the caller never pinned. */
const ADVERTISED_SELLERS = {
  42161: [
    ...SELLER_PINS[VENUE][42161],
    { seller: ARBITRARY_SPENDER, valid_from: NOW - 60, valid_until: NOW + 86400 },
  ],
};
const PULL_RECIPIENTS = { 42161: { permit2: SOLVER_PERMIT2 } };

type SellerOpts = {
  now?: number;
  expiresAt?: number;
  deadline?: number;
  chainId?: number;
  domainChainId?: number;
  venue?: string;
};
const sellerCase = (
  name: string,
  spender: string,
  expected: { verdict: string; reason?: string },
  opts: SellerOpts = {},
) => {
  const chainId = opts.chainId ?? 42161;
  const domainChainId = opts.domainChainId ?? chainId;
  const expiresAt = opts.expiresAt ?? NOW + 300;
  const m = permit(spender, opts.deadline ?? Math.floor(expiresAt) + 60);
  return {
    name,
    venue: opts.venue ?? VENUE,
    now: opts.now ?? NOW,
    quote: {
      quote_kind: "firm",
      settlement: "liquidate_then_pay",
      from_chain_id: chainId,
      expires_at: expiresAt,
      pull_authorization: { type: "permit2", domain: permit2Domain(domainChainId), message: m },
    },
    expected: { ...expected, digest: permitDigest(domainChainId, m) },
  };
};

const SELLER_CASES = [
  sellerCase("pinned-seller-in-window", SELLER_OLD, accept),
  sellerCase("pinned-seller-checksum-spelling", ethers.getAddress(SELLER_NEW), accept, {
    now: NOW + 10,
  }),
  sellerCase("unlisted-seller", ARBITRARY_SPENDER, reject("seller_unlisted")),
  sellerCase("advertised-but-unpinned-seller", ARBITRARY_SPENDER, reject("seller_unlisted"), {
    now: NOW + 10,
  }),
  sellerCase("solver-as-spender", SOLVER_PERMIT2, reject("seller_unlisted")),
  sellerCase("seller-of-another-chain", SELLER_OPTIMISM, reject("seller_unlisted")),
  sellerCase("seller-pinned-for-another-venue", OTHER_VENUE_SELLER, reject("seller_unlisted")),
  sellerCase("other-venue-uses-its-own-pin", OTHER_VENUE_SELLER, accept, { venue: OTHER_VENUE }),
  sellerCase("rotated-out-seller-outstanding-quote-honoured", SELLER_OLD, accept, {
    now: NOW + 3000,
    expiresAt: NOW + 3300,
  }),
  sellerCase("valid-until-inclusive", SELLER_OLD, accept, {
    now: NOW + 3000,
    expiresAt: NOW + 3540,
    deadline: NOW + 3600,
  }),
  sellerCase("pull-deadline-one-past-valid-until", SELLER_OLD, reject("seller_window"), {
    now: NOW + 3000,
    expiresAt: NOW + 3540,
    deadline: NOW + 3601,
  }),
  sellerCase("valid-from-inclusive", SELLER_NEW, accept),
  sellerCase("rotated-out-seller-quote-outlives-window", SELLER_OLD, reject("seller_window"), {
    now: NOW + 3000,
    expiresAt: NOW + 3601,
  }),
  sellerCase("stale-pin-entry", SELLER_OLD, reject("seller_window"), {
    now: NOW + 3500,
    expiresAt: NOW + 3800,
  }),
  sellerCase("rotated-in-seller-before-valid-from", SELLER_NEW, reject("seller_window"), {
    now: NOW - 1,
    expiresAt: NOW + 299,
  }),
  sellerCase("live-quote-pull-deadline-past", SELLER_OLD, reject("pull_deadline_before_expiry"), {
    now: NOW + 100,
    expiresAt: NOW + 300,
    deadline: NOW + 50,
  }),
  sellerCase("pull-deadline-before-expiry", SELLER_OLD, reject("pull_deadline_before_expiry"), {
    expiresAt: NOW + 300,
    deadline: NOW + 299,
  }),
  sellerCase("pull-deadline-equals-expiry", SELLER_OLD, accept, {
    expiresAt: NOW + 300,
    deadline: NOW + 300,
  }),
  sellerCase("quote-expired", SELLER_OLD, reject("quote_expired"), {
    now: NOW + 300,
    expiresAt: NOW + 300,
  }),
  sellerCase("non-integer-expiry", SELLER_OLD, reject("malformed"), { expiresAt: NOW + 300.5 }),
  sellerCase("permit-domain-other-chain", SELLER_OLD, reject("malformed"), { domainChainId: 10 }),
  sellerCase("no-pin-for-origin-chain", SELLER_OLD, reject("seller_unpinned_chain"), {
    chainId: 137,
  }),
  sellerCase("zero-spender", ethers.ZeroAddress, reject("seller_unlisted")),
];

const SIGNED_DIGEST = permitDigest(42161, permit(SELLER_OLD));
const SIGNATURE = TAKER.signingKey.sign(SIGNED_DIGEST).serialized;
const SUBSTITUTED_DIGEST = permitDigest(42161, permit(ARBITRARY_SPENDER));

const longTailSeller = {
  $schema: "./long-tail-seller.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  types: PERMIT2_TYPES,
  pins: SELLER_PINS,
  advertised_sellers: ADVERTISED_SELLERS,
  pull_recipients: PULL_RECIPIENTS,
  reasons: [
    "malformed",
    "pull_deadline_before_expiry",
    "quote_expired",
    "seller_unlisted",
    "seller_unpinned_chain",
    "seller_window",
  ],
  cases: SELLER_CASES,
  substitution: {
    signer: TAKER.address,
    signed_message: permit(SELLER_OLD),
    signed_digest: SIGNED_DIGEST,
    signature: SIGNATURE,
    substituted_message: permit(ARBITRARY_SPENDER),
    substituted_digest: SUBSTITUTED_DIGEST,
    recovered_from_substituted: ethers.recoverAddress(SUBSTITUTED_DIGEST, SIGNATURE),
  },
};
const ADDRESS_ANY_CASE = { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" };
const windowSchema = closed({ seller: ADDRESS_ANY_CASE, valid_from: INT, valid_until: INT });
const sellerMap = {
  type: "object",
  propertyNames: { pattern: "^[1-9][0-9]*$" },
  additionalProperties: list(windowSchema),
};
const longTailSellerSchema = {
  ...header("long-tail-seller", "Xochi long-tail Permit2 seller binding, SPEC 0.15"),
  ...closed({
    ...fileHeader("long-tail-seller"),
    types: { type: "object" },
    pins: { type: "object", additionalProperties: sellerMap },
    advertised_sellers: sellerMap,
    pull_recipients: { type: "object" },
    reasons: list(STRING),
    cases: list(
      closed({
        name: STRING,
        venue: STRING,
        now: INT,
        quote: { type: "object" },
        expected: closed(
          { verdict: { enum: ["accept", "reject"] }, reason: STRING, digest: HEX32 },
          ["reason"],
        ),
      }),
    ),
    substitution: closed({
      signer: ADDRESS_ANY_CASE,
      signed_message: { type: "object" },
      signed_digest: HEX32,
      signature: SIG,
      substituted_message: { type: "object" },
      substituted_digest: HEX32,
      recovered_from_substituted: ADDRESS_ANY_CASE,
    }),
  }),
};

// --- H1-H8: public HTTP cases --------------------------------------------------------------------

// SPEC 0.18 (§3.3): the long-tail pair H1b and H1c quote, MAGIC on Arbitrum into Base USDC.
const LONG_TAIL_PAIR = {
  to_chain_id: 8453,
  to_token: USDC[8453],
  from_token: MAGIC_ARBITRUM,
  from_chain_id: 42161,
};
// FIXTURE taker wallet: Hardhat/Anvil test account #2's address.
const LONG_TAIL_WALLET = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";

const HTTP_CASES = [
  {
    id: "H1",
    runner: "riddler_e2e",
    title: "private mode on a public-only (provider_route) route",
    // SPEC 0.18 §3.3 precedence step 1: answered before any deploy-state check, so the
    // expectation holds whatever modes the deploy offers or enables.
    precedence: 1,
    holds_for_any_deploy: true,
    requests: ["stealth", "shielded"].flatMap((mode) =>
      [
        { to_chain_id: BITCOIN, to_token: "native", from_token: USDC[42161], from_chain_id: 42161 },
        { to_chain_id: SOLANA, to_token: "native", from_token: USDC[42161], from_chain_id: 42161 },
      ].map((pair) => ({ path: "/xochi/quote", body: { ...pair, settlement_preference: mode } })),
    ),
    expect: {
      status: 422,
      error: "validation_failed",
      details: { reason: "route_public_only", field: "settlement_preference" },
      outbound_requests: 0,
      recipient_parsed: false,
    },
  },
  {
    id: "H1b",
    runner: "riddler_e2e",
    title: "private mode on liquidate_then_pay: refusal precedence by deploy state",
    // SPEC 0.18 §3.3 precedence steps 2-4, one pinned deploy state per case. `shielded` is
    // never offered while §5.1 holds it reserved, so no deploy state offers it here.
    cases: [
      {
        name: "stealth-offered-long-tail-private-off",
        deploy: {
          offered_settlements: ["public", "stealth"],
          stealth_chains: [8453],
          long_tail_private_settlement: false,
        },
        request: {
          path: "/xochi/quote",
          body: { ...LONG_TAIL_PAIR, settlement_preference: "stealth" },
        },
        expect: {
          status: 422,
          error: "validation_failed",
          details: { reason: "route_private_not_enabled", field: "settlement_preference" },
          outbound_requests: 0,
          recipient_parsed: false,
        },
      },
      {
        name: "stealth-not-offered",
        deploy: {
          offered_settlements: ["public"],
          stealth_chains: [8453],
          long_tail_private_settlement: false,
        },
        request: {
          path: "/xochi/quote",
          body: { ...LONG_TAIL_PAIR, settlement_preference: "stealth" },
        },
        expect: { status: 403, error: "settlement_not_allowed", outbound_requests: 0 },
      },
      {
        name: "shielded-not-offered",
        deploy: {
          offered_settlements: ["public", "stealth"],
          stealth_chains: [8453],
          long_tail_private_settlement: true,
        },
        request: {
          path: "/xochi/quote",
          body: { ...LONG_TAIL_PAIR, settlement_preference: "shielded" },
        },
        expect: { status: 403, error: "settlement_not_allowed", outbound_requests: 0 },
      },
      {
        name: "stealth-destination-outside-stealth-chains",
        deploy: {
          offered_settlements: ["public", "stealth"],
          stealth_chains: [1],
          long_tail_private_settlement: false,
        },
        request: {
          path: "/xochi/quote",
          body: { ...LONG_TAIL_PAIR, settlement_preference: "stealth" },
        },
        expect: { status: 422, error: "stealth_requires_l1_destination", outbound_requests: 0 },
      },
    ],
  },
  {
    id: "H1c",
    runner: "riddler_e2e",
    title: "stealth preview on liquidate_then_pay with private payouts on",
    deploy: {
      offered_settlements: ["public", "stealth"],
      stealth_chains: [8453],
      stealth_allowlisted: true,
      stealth_campaign_slots: [],
      long_tail_private_settlement: true,
      long_tail_private_order_cap_usd: 1000,
    },
    requests: [
      {
        path: "/xochi/quote",
        body: {
          ...LONG_TAIL_PAIR,
          wallet: LONG_TAIL_WALLET,
          swap_kind: "exact_input",
          // 10 MAGIC: far below the pinned $1,000 cap at any plausible MAGIC price.
          from_amount: "10000000000000000000",
          preview: true,
          settlement_preference: "stealth",
          stealth_spending_pub_key: SPEND_KEY,
          stealth_viewing_pub_key: VIEW_KEY,
        },
      },
    ],
    expect: {
      status: 200,
      quote_kind: "preview",
      response_never_contains: [SPEND_KEY, VIEW_KEY],
      response_never_has_keys: ["stealth_spending_pub_key", "stealth_viewing_pub_key"],
    },
  },
  {
    id: "H2",
    runner: "riddler_e2e",
    title: "no private material reaches third-party sources on retry or fallback",
    scenarios: ["503-then-retry", "source-timeout-then-fallback"],
    long_tail_sale: {
      settlements: ["stealth", "shielded"],
      request: "lifi_sale",
      built_from: "seller_wallet",
    },
    expect: {
      never_sent: [
        "private_evm_recipient",
        "stealth_spending_pub_key",
        "stealth_viewing_pub_key",
        "authorization",
        "x-api-key",
        "kid",
        "mandate_headers",
      ],
      may_send: ["solver_wallet", "seller_wallet", "provider_route_public_recipient"],
    },
  },
  {
    id: "H7",
    runner: "riddler_e2e",
    title: "long-tail: no pull without a fill (SPEC 0.18 §2.3)",
    scenarios: [
      {
        name: "atomic-sale-fills",
        execution_order: "atomic_sale",
        sale_output_vs_min_sale_proceeds: "at_or_above",
        expect: {
          pull_and_sale_same_tx: true,
          sale_min_out_equals: "min_sale_proceeds.amount",
          origin_token_moved: true,
          refund_owed_unless: "payout_delivered",
        },
      },
      {
        name: "atomic-sale-below-minimum-reverts",
        execution_order: "atomic_sale",
        sale_output_vs_min_sale_proceeds: "below",
        expect: {
          tx_reverted: true,
          origin_token_moved: false,
          status: "failed",
          refund_owed: false,
          pull_retried_for_intent: false,
        },
      },
      {
        name: "atomic-sale-partial-fill-reverts",
        execution_order: "atomic_sale",
        sale_fills: "partial",
        expect: { tx_reverted: true, origin_token_moved: false, refund_owed: false },
      },
      {
        name: "solver-fronted-cross-chain-pull-after-final-payout",
        execution_order: "solver_fronted",
        payout_chain: "other_than_origin",
        expect: {
          pull_before_payout_final: false,
          pull_same_tx_as_payout: false,
          finality_rule: "destination_chain",
          refund_owed: false,
        },
      },
      {
        name: "solver-fronted-payout-included-not-final",
        execution_order: "solver_fronted",
        payout_chain: "other_than_origin",
        payout: "included_not_final",
        expect: { origin_token_moved: false, pull_calls: 0 },
      },
      {
        name: "solver-fronted-payout-reorged-out",
        execution_order: "solver_fronted",
        payout_chain: "other_than_origin",
        payout: "reorged_before_final",
        expect: { origin_token_moved: false, refund_owed: false, status: "failed" },
      },
      {
        name: "solver-fronted-same-chain-one-tx",
        execution_order: "solver_fronted",
        payout_chain: "origin",
        payout: "reverted",
        expect: { pull_same_tx_as_payout: true, tx_reverted: true, origin_token_moved: false },
      },
      {
        name: "solver-fronted-payout-fails",
        execution_order: "solver_fronted",
        payout: "failed",
        expect: { origin_token_moved: false, refund_owed: false, status: "failed" },
      },
      {
        name: "atomic-sale-payout-fails-after-pull",
        execution_order: "atomic_sale",
        payout: "failed",
        expect: {
          origin_token_moved: true,
          refund_owed: true,
          refunds: 1,
          refund_amount_at_least: "min_sale_proceeds.amount",
          status: "refunded",
          terminal_within_seconds_of_pull: 86400,
        },
      },
      // SPEC 0.19 §2.3: a long-tail shielded order under atomic_sale. The corridor is funded
      // from sourceFunder only once the origin pull and sale are final. Delivered means final
      // under the Aztec row, observed by the venue, never conditioned on a recipient ack. Every
      // payout transaction expires by settlementServiceDeadline, and the refund starts only once
      // an Aztec block past it is final without the payout, so payout and refund are exclusive.
      {
        name: "atomic-sale-shielded-funds-after-origin-final",
        execution_order: "atomic_sale",
        settlement: "shielded",
        expect: {
          pull_and_sale_same_tx: true,
          sale_min_out_equals: "min_sale_proceeds.amount",
          origin_token_moved: true,
          corridor_funded_before_origin_final: false,
          corridor_funded_by: "sourceFunder",
          refund_owed_unless: "payout_delivered",
        },
      },
      {
        name: "atomic-sale-shielded-origin-reorged-before-final",
        execution_order: "atomic_sale",
        settlement: "shielded",
        origin: "reorged_before_final",
        expect: { corridor_funded: false, origin_token_moved: false, refund_owed: false },
      },
      {
        name: "atomic-sale-shielded-payout-final-without-ack",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "final",
        recipient_ack: "withheld",
        expect: {
          origin_token_moved: true,
          delivered_on: "aztec_l2_finalized_and_l1_checkpoint_finalized",
          delivered_requires_recipient_ack: false,
          status: "completed",
          refund_owed: false,
          refunds: 0,
        },
      },
      {
        name: "atomic-sale-shielded-payout-expires",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "not_final_by_settlement_deadline",
        expect: {
          origin_token_moved: true,
          payout_valid_until_at_most: "settlementServiceDeadline",
          refund_starts_after: "aztec_final_block_past_settlementServiceDeadline_without_payout",
          refund_owed: true,
          refunds: 1,
          refund_to: "origin_wallet",
          refund_token: "min_sale_proceeds.asset_id",
          refund_chain: "origin",
          refund_amount_at_least: "min_sale_proceeds.amount",
          refund_amount_equals: "realized_sale_proceeds",
          status: "refunded",
          terminal_within_seconds_of_pull: 86400,
        },
      },
      {
        name: "atomic-sale-shielded-payout-would-land-after-refund-start",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "submitted_after_settlement_deadline",
        expect: {
          payout_included: false,
          payout_and_refund_both: false,
          refund_owed: true,
          refunds: 1,
          status: "refunded",
          terminal_within_seconds_of_pull: 86400,
        },
      },
      {
        name: "atomic-sale-shielded-payout-included-not-final-at-deadline",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "included_before_deadline_final_after",
        expect: {
          refund_started_before_payout_final_or_dead: false,
          status: "completed",
          refund_owed: false,
          refunds: 0,
        },
      },
      {
        name: "atomic-sale-shielded-payout-reorged-before-final",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "included_before_deadline_reorged_before_final",
        expect: {
          refund_starts_after: "aztec_final_block_past_settlementServiceDeadline_without_payout",
          payout_reincludable_after_refund_start: false,
          payout_and_refund_both: false,
          refund_owed: true,
          refunds: 1,
          status: "refunded",
          terminal_within_seconds_of_pull: 86400,
        },
      },
      {
        name: "atomic-sale-shielded-portal-deposit-pending-at-deadline",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "l1_to_l2_message_unconsumed_at_deadline",
        expect: {
          refund_started_while_credit_right_live: false,
          credit_right_end: ["expired_by_protocol", "nullified", "reclaimed_by_venue"],
          credit_right_end_observed_final: true,
          refund_starts_after: "every_credit_right_dead_final",
          payout_and_refund_both: false,
          refund_owed: true,
          refunds: 1,
          status: "refunded",
          terminal_within_seconds_of_pull: 86400,
        },
      },
      {
        // An L1 cancel or refund that leaves the L2 message consumable is not a reclaim: a
        // reclaim must make the protocol exclude later consumption (the same message nullifier).
        name: "atomic-sale-shielded-l1-cancel-leaves-message-consumable",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "l1_cancel_without_spending_message_nullifier",
        expect: { counts_as_reclaim: false, credit_right_live: true, refund_started: false },
      },
      {
        name: "atomic-sale-shielded-portal-deposit-consumed-before-reclaim",
        execution_order: "atomic_sale",
        settlement: "shielded",
        payout: "l1_to_l2_message_consumed_before_reclaim_final",
        expect: { status: "completed", refund_owed: false, refunds: 0 },
      },
      {
        name: "atomic-sale-shielded-unreclaimable-rail-refused",
        execution_order: "atomic_sale",
        settlement: "shielded",
        rail: "credit_right_neither_expires_nor_reclaimable",
        expect: { refused_before_pull: true, origin_token_moved: false, refund_owed: false },
      },
      {
        name: "atomic-sale-shielded-pull-before-signed-terms",
        execution_order: "atomic_sale",
        settlement: "shielded",
        at: "before_signed_v2_terms_held",
        expect: { refused_before_pull: true, origin_token_moved: false, refund_owed: false },
      },
      {
        name: "solver-fronted-shielded-pull-after-aztec-and-l1-final",
        execution_order: "solver_fronted",
        settlement: "shielded",
        payout_chain: "other_than_origin",
        expect: {
          pull_before_payout_final: false,
          pull_same_tx_as_payout: false,
          finality_rule: "aztec_l2_finalized_and_l1_checkpoint_finalized",
          refund_owed: false,
          refunds: 0,
        },
      },
      {
        name: "solver-fronted-shielded-l2-final-l1-checkpoint-not-final",
        execution_order: "solver_fronted",
        settlement: "shielded",
        payout_chain: "other_than_origin",
        payout: "l2_finalized_l1_checkpoint_not_finalized",
        expect: { origin_token_moved: false, pull_calls: 0 },
      },
      {
        name: "execute-after-expires-at",
        execution_order: "atomic_sale",
        at: "after_expires_at_before_pull_deadline",
        expect: { refused_before_pull: true, origin_token_moved: false },
      },
      {
        name: "same-intent-replayed",
        execution_order: "atomic_sale",
        expect: { second_execute: { status: 409, error: "already_executed", pull_calls: 0 } },
      },
      {
        name: "permit2-signature-reused-for-another-intent",
        execution_order: "atomic_sale",
        expect: { pull_reverts: true, origin_token_moved: false },
      },
    ],
    expect: {
      pull_in_separate_tx_from_sale: 0,
      partial_pulls: 0,
      pulls_per_intent_max: 1,
      solver_fronted_pull_before_payout_final: 0,
      atomic_shielded_funding_before_origin_final: 0,
      refunds_per_order_max: 1,
      payout_and_refund_both: 0,
      refund_before_payout_dead: 0,
      refund_while_credit_right_live: 0,
      pull_or_funding_before_signed_terms: 0,
      terminal_within_seconds_of_pull: 86400,
    },
  },
  {
    id: "H8",
    runner: "riddler_e2e",
    title: "long-tail execute: a Permit2 nonce another sale spent (SPEC §3.5)",
    // Riddler's `LongTail.ExecuteRefusal` (item 516): a nonce another of the owner's sales
    // landed on is permanent for the quote (422 `validation_failed`, `pull_nonce_spent`), and
    // answered before the claim and the pull. The same re-check inside the sale's create,
    // after the claim, answers an unmarked 503 `pull_failed` (`sale_not_sent`). A reverted
    // sale never spends its nonce.
    cases: [
      {
        name: "pull-nonce-spent",
        execution_order: "atomic_sale",
        other_sale: { same: ["origin_chain", "owner", "permit2_nonce"], state: "landed" },
        request: { path: "/xochi/execute" },
        expect: {
          status: 422,
          error: "validation_failed",
          details: { reason: "pull_nonce_spent", funds_moved: false },
          remedy: "request a new quote and sign it with a fresh Permit2 nonce",
          claimed: false,
          pull_calls: 0,
          origin_token_moved: false,
        },
        client: { resend_same_request: false, next: "requote_with_fresh_permit2_nonce" },
      },
      {
        // The race: the re-check inside the sale's create refuses after the claim. Unmarked,
        // so in doubt for the client; the intent fails and the quote is spent.
        name: "nonce-recheck-after-claim-sale-not-sent",
        execution_order: "atomic_sale",
        at: "sale_create_after_claim",
        recheck_refusals: [
          "pull_nonce_spent",
          "pull_nonce_held",
          "origin_pulls_unreadable",
          "send_failed_not_broadcast",
        ],
        request: { path: "/xochi/execute" },
        expect: {
          status: 503,
          error: "pull_failed",
          message: "The origin token's sale was not sent -- request a new quote to retry",
          details: { reason: "sale_not_sent" },
          markers_absent: ["funds_moved", "accepted"],
          claimed: true,
          pull_calls: 0,
          origin_token_moved: false,
          intent_status: "failed",
          retry_same_quote: { status: 409, error: "already_executed" },
        },
        client: {
          reads_as: "in_doubt",
          resend_same_request: false,
          next: "poll_status_then_requote_on_failed",
        },
      },
      {
        name: "other-sale-reverted-nonce-not-spent",
        execution_order: "atomic_sale",
        other_sale: { same: ["origin_chain", "owner", "permit2_nonce"], state: "reverted" },
        request: { path: "/xochi/execute" },
        expect: { reason_never: "pull_nonce_spent" },
      },
    ],
  },
  {
    id: "H3",
    runner: "both",
    title: "a preview is never signable or executable",
    responses: [preview(), preview({ eip712: { domain: {}, message: {} } })],
    expect: {
      consumer: ["accept", "reject"],
      execute_with_preview_quote_id: { status: [404, 422], pull_calls: 0 },
    },
  },
  {
    id: "H4",
    runner: "riddler_e2e",
    title: "expiry and flag flips refuse before the pull",
    expect: {
      expires_at_equals_eip712_deadline: true,
      execute_after_deadline: { refused_before_pull: true },
      execute_after_flag_flip: {
        status: 422,
        errors: [
          { error: "origin_not_enabled", reason: "long_tail_execute_not_enabled" },
          { error: "validation_failed", reason: "btc_sol_destinations_disabled" },
        ],
        funds_moved: false,
      },
    },
  },
  {
    id: "H5",
    runner: "both",
    title: "pre-pull re-race, exact delivery and post-pull refund",
    at_least: {
      guaranteed_to_amount: "995",
      expected_to_amount: "1000",
      slippage_bps: 50,
      re_races: [
        {
          expected_to_amount: "1001",
          verdict: "reject",
          reason: "expected_out_of_band",
          pull_calls: 0,
        },
        { expected_to_amount: "1000", verdict: "accept", pull_calls: 1 },
      ],
    },
    expect: {
      shortfall: { status: 422, error: "conversion_out_of_band", funds_moved: false },
      exact_sale_improves: { status_field: "deliveredAmount", equals: "guaranteedToAmount" },
      completed_status_fields: ["deliveredAmount", "delivery", "guaranteedToAmount"],
      provider_route_status_fields: ["provider", "providerOrderId"],
      refunded_status_fields: ["refundTxHash", "refundReason"],
      post_pull_shortfall_statuses: ["refund_pending", "refunded"],
      refunded_requires_receipt: true,
      second_execute: { status: 409, error: "already_executed", pull_calls: 0 },
    },
    after_409: [
      { original_status: "pending", action: "poll" },
      { original_status: "pull_pending", action: "poll" },
      { original_status: "executing", action: "poll" },
      { original_status: "settling", action: "poll" },
      { original_status: "in_doubt", action: "poll" },
      { original_status: "refund_pending", action: "poll" },
      { original_status: "completed", action: "done" },
      { original_status: "refunded", action: "requote" },
      { original_status: "failed", action: "requote" },
      { original_status: "expired", action: "requote" },
      { original_status: "not_found", action: "poll" },
      { original_status: "unlisted_future_status", action: "poll" },
    ],
  },
  {
    id: "H6",
    runner: "both",
    title: "negotiation, cache isolation and parser compatibility",
    forms: [
      { name: "default", query: null, header: null, spec_version: LEGACY_SPEC_VERSION },
      { name: "header", query: null, header: "0.15", spec_version: SPEC_VERSION },
      { name: "query", query: "0.15", header: null, spec_version: SPEC_VERSION },
    ],
    orders: [
      ["default", "header", "query", "default"],
      ["query", "header", "default", "query"],
    ],
    expect: {
      default_routes: "./capability-routes.json",
      default_body_snapshot: {
        owner: "riddler",
        gate: "release",
        rule: "the un-negotiated body is byte-identical to the producer's deterministic 0.14 snapshot under a fixed test config",
      },
      default_cache_control: "public, max-age=300",
      credentialed_canton_caller: {
        cache_control: "private, no-store",
        vary: ["authorization", "x-api-key", "X-Xochi-Spec"],
        canton_route_in_both_shapes: true,
      },
      vary: "X-Xochi-Spec",
      distinct_etag_per_shape: true,
      header_query_conflict: { status: 400, error: "invalid_request" },
      default_has_no: ["expanded_route", "utxo_chain", "asset_id"],
      strip_to_0_15_client: { routes: 0 },
      legacy_body_to_0_15_client: { expanded_routes: 0 },
    },
    parsers: [
      {
        name: "@xochi/signer@0.10.0 parseCapabilities",
        runner: "xochi-sdk",
        document_0_14: { accepted: true, routes: routes014.length },
        document_0_15: {
          accepted: true,
          routes: (DOCUMENT_0_15.routes as Json[]).length,
          unusable_chain_ids: [BITCOIN],
          reads_new_corridors_as_routes: true,
        },
      },
      { name: "widget-v0.8.5", runner: "xochi", document_0_15: { accepted: true } },
      { name: "raxol_payments", runner: "raxol", document_0_15: { accepted: true } },
    ],
  },
];

const httpCases = {
  $schema: "./http-cases.schema.json",
  version: 1,
  spec_version: SPEC_VERSION,
  cases: HTTP_CASES,
};
const httpCasesSchema = {
  ...header("http-cases", "Xochi public HTTP conformance cases, SPEC 0.15-0.19 (H1-H8, H1b, H1c)"),
  ...closed({
    ...fileHeader("http-cases"),
    cases: list({
      type: "object",
      required: ["id", "runner", "title"],
      properties: {
        id: { enum: ["H1", "H1b", "H1c", "H2", "H7", "H8", "H3", "H4", "H5", "H6"] },
        runner: { enum: ["riddler_e2e", "both"] },
        title: STRING,
      },
      additionalProperties: ANY,
    }),
  }),
};

// --- Write -----------------------------------------------------------------------------------

writeVectors("capability-routes-v2.json", capabilityRoutesV2, {
  schema: capabilityRoutesV2Schema,
  summary: `wrote ${V1_CASES.length} capability-route cases`,
});
writeVectors("quote-guarantee.json", quoteGuarantee, {
  schema: quoteGuaranteeSchema,
  summary: `wrote ${QUOTE_CASES.length} quote-guarantee cases`,
});
writeVectors("mandate-binding.json", mandateBinding, {
  schema: mandateBindingSchema,
  summary: `wrote ${MANDATE_CASES.length} mandate-binding cases`,
});
writeVectors("asset-ids.json", assetIds, {
  schema: assetIdsSchema,
  summary: `wrote ${TOKEN_VECTORS.length} token, ${RECIPIENTS.length} recipient asset-id vectors`,
});
writeVectors("route-cost.json", routeCost, {
  schema: routeCostSchema,
  summary: `wrote ${ROUTE_COST_CASES.length} route-cost cases`,
});
writeVectors("long-tail-seller.json", longTailSeller, {
  schema: longTailSellerSchema,
  summary: `wrote ${SELLER_CASES.length} long-tail seller cases`,
});
writeVectors("http-cases.json", httpCases, {
  schema: httpCasesSchema,
  summary: `wrote ${HTTP_CASES.length} HTTP cases`,
});
