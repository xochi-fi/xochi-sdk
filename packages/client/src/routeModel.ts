// Copyright (c) 2025-2026 Xochi Contributors
// SPDX-License-Identifier: MIT

import {
  CANTON_INSTRUMENTS,
  NATIVE_ETH_ASSET_ID,
  isSolanaPublicKey,
  type AdvertisedRouteQuery,
  type CapabilityRoute,
  type RoutePrivacyMode as CapabilityRoutePrivacyMode,
  type SolverCapabilities,
  type VmType,
} from "@xochi/signer";
import {
  isCantonDestinationChainId,
  isChainId,
  isProviderPayoutChainId,
  BITCOIN_MAINNET_CHAIN_ID,
  TRON_CHAIN_ID,
  isSelectableChainId,
  type ExtendedChainId,
  type SelectableChainId,
} from "./shared/chains.js";
import { validateAddressForVm } from "./shared/vmValidation.js";
import {
  findTokenByAddress,
  findTokenBySymbol,
  getTokenInfoForChain,
  type TokenInfo,
} from "./shared/tokens.js";
import { pinnedAdvertisedSellers, type LongTailSellerWindow } from "./shared/longTailSellers.js";
import { sellerPins, type LongTailSellerConfig } from "./longTailPins.js";
export interface RouteToken extends Omit<TokenInfo, "longTail"> {
  chainId: ExtendedChainId;
  logoUri?: string;
}
/**
 * `longTailSellers` and `longTailDeployment` are the machine's own settings: a
 * firm long-tail row is offered only when every seller window advertised for
 * its origin chain is inside those pins, so without them none is.
 */
export interface RouteModelOptions extends LongTailSellerConfig {
  /**
   * The caller's launch gate per chain and role, applied after the matrix
   * offers a chain. Canton MainNet (`CANTON_MAINNET_CHAIN_ID`) is asked about
   * as a destination only and is offered only when this answers true for it:
   * a UI without a party-recipient input must answer false.
   */
  chainEnabledForRole(chainId: number, role: "origin" | "destination"): boolean;
  requestedSpecVersion?: "0.15";
  expandedRoutes?: { longTail?: boolean; eth?: boolean; btcSol?: boolean };
  presentationTokens: Readonly<Partial<Record<SelectableChainId, readonly RouteToken[]>>>;
}
import { capabilityVmType } from "./capabilities.js";
import { stealthDestinationChains } from "./capabilities.js";

export type CapabilityState = "live" | "stale" | "fallback" | "failed";
type RoutePrivacyMode = CapabilityRoutePrivacyMode;

export interface RouteLeg {
  chainId: SelectableChainId;
  token: RouteToken;
}

export interface ChainDestination extends RouteLeg {
  kind: "chain";
}

export interface ZkMoneyDestination {
  kind: "zk_money";
  token: RouteToken;
}

export type ExecutableRouteDestination = ChainDestination | ZkMoneyDestination;

export interface ExpandedRoutePolicy {
  newCorridor: boolean;
  longTail: boolean;
  quote: "firm" | "preview" | "none";
  execute: boolean;
  fromAssetId: string;
  toAssetId: string;
  /** The row's settlement method. */
  settlement?: string;
  /** The seller windows advertised for a firm long-tail row's origin chain. */
  sellers?: readonly LongTailSellerWindow[];
}

export type ResolvedRouteAvailability =
  | {
      status: "available";
      privacyModes: readonly RoutePrivacyMode[];
      expanded?: ExpandedRoutePolicy;
      /**
       * The route serves a receive-amount (`exact_output`) quote (item 404): the
       * Worker's flag on the exact row, never for zk.money or a long-tail sale.
       */
      exactOutput: boolean;
    }
  | { status: "unavailable"; reason: string }
  | { status: "unknown"; reason: string };

export interface ResolvedRouteModel {
  state: CapabilityState;
  originChainIds: readonly SelectableChainId[];
  destinationChainIds: readonly SelectableChainId[];
  originTokens: ReadonlyMap<SelectableChainId, readonly RouteToken[]>;
  destinationTokens: ReadonlyMap<SelectableChainId, readonly RouteToken[]>;
  zkMoneyDestination: ZkMoneyDestination | null;
  /** Rows whose endpoints have usable picker metadata, including unquotable rows. */
  listedRoutes: readonly CapabilityRoute[];
  resolve(origin: RouteLeg, destination: ExecutableRouteDestination): ResolvedRouteAvailability;
}

type RouteRole = "origin" | "destination";
type ValidatedTokens = ReadonlyMap<SelectableChainId, ReadonlyMap<string, RouteToken>>;

const ETHEREUM_CHAIN_ID: SelectableChainId = 1;
const ROUTES_NOT_LOADED = "Routes could not be loaded";

function tokenKey(chainId: number, symbol: string): string {
  return `${chainId}:${symbol.length}:${symbol}`;
}

function routeScalarsKey(
  originChainId: number,
  originToken: string,
  destination:
    | { kind: "chain"; chainId: number; token: string }
    | { kind: "zk_money"; token: string },
): string {
  const origin = tokenKey(originChainId, originToken);
  return destination.kind === "chain"
    ? `${origin}>chain:${tokenKey(destination.chainId, destination.token)}`
    : `${origin}>zk_money:${destination.token.length}:${destination.token}`;
}

function routeKey(route: CapabilityRoute): string {
  return routeScalarsKey(route.origin.chainId, route.origin.token, route.destination);
}

function destinationQuery(
  destination: ExecutableRouteDestination,
): AdvertisedRouteQuery["destination"] {
  return destination.kind === "chain"
    ? {
        kind: "chain",
        chainId: destination.chainId,
        token: destination.token.symbol,
      }
    : { kind: "zk_money", token: destination.token.symbol };
}

function queryKey(origin: RouteLeg, destination: ExecutableRouteDestination): string {
  return routeScalarsKey(origin.chainId, origin.token.symbol, destinationQuery(destination));
}

function uniqueChainIds(
  capabilities: SolverCapabilities,
  role: RouteRole,
  options: RouteModelOptions,
): readonly SelectableChainId[] {
  const counts = new Map<number, number>();
  for (const chain of capabilities.chains) {
    counts.set(chain.chainId, (counts.get(chain.chainId) ?? 0) + 1);
  }

  return capabilities.chains.flatMap((chain) =>
    counts.get(chain.chainId) === 1 &&
    isSelectableChainId(chain.chainId) &&
    // Canton is destination-only (SPEC.md §3.3), whatever the matrix says.
    !(role === "origin" && isCantonDestinationChainId(chain.chainId)) &&
    (!isProviderPayoutChainId(chain.chainId) ||
      (role === "destination" && options.expandedRoutes?.btcSol === true)) &&
    capabilityVmType(capabilities, chain.chainId) !== null &&
    options.chainEnabledForRole(chain.chainId, role)
      ? [chain.chainId]
      : [],
  );
}

function presentationToken(
  chainId: SelectableChainId,
  symbol: string,
  address: string,
  vm: VmType,
  TOKENS: RouteModelOptions["presentationTokens"],
): RouteToken | undefined {
  const sameAddress = (candidate: RouteToken): boolean =>
    candidate.symbol === symbol &&
    (vm === "evm"
      ? candidate.address.toLowerCase() === address.toLowerCase()
      : candidate.address === address);
  return (
    TOKENS[chainId]?.find(sameAddress) ??
    Object.values(TOKENS)
      .flatMap((tokens) => tokens ?? [])
      .find((candidate) => candidate.symbol === symbol)
  );
}

/** The registry marks the token at `address`, or the one of that symbol, long-tail. */
function markedLongTail(chainId: number, address: string | undefined, symbol: string): boolean {
  return (
    isChainId(chainId) &&
    (findTokenBySymbol(chainId, symbol)?.longTail === true ||
      (address !== undefined && findTokenByAddress(chainId, address)?.longTail === true))
  );
}

/**
 * A long-tail origin is the token the registry has under that address and that
 * symbol. A preview signs nothing, so it may also name one the registry has under neither.
 */
function longTailOriginNamed(origin: RouteToken, quote: ExpandedRoutePolicy["quote"]): boolean {
  if (!isChainId(origin.chainId)) return false;
  const registered = findTokenByAddress(origin.chainId, origin.address);
  return (
    registered === findTokenBySymbol(origin.chainId, origin.symbol) &&
    (registered !== undefined || quote === "preview")
  );
}

function validatedTokensByChain(
  chainIds: readonly SelectableChainId[],
  capabilities: SolverCapabilities,
  role: RouteRole,
  options: RouteModelOptions,
): ValidatedTokens {
  const result = new Map<SelectableChainId, ReadonlyMap<string, RouteToken>>();
  for (const chainId of chainIds) {
    const vm = capabilityVmType(capabilities, chainId);
    const tokens = new Map<string, RouteToken>();
    if (vm === null) {
      result.set(chainId, tokens);
      continue;
    }

    const symbolCounts = new Map<string, number>();
    for (const capability of capabilities.tokens) {
      if (capability.addresses[chainId] === undefined) continue;
      const key = capability.symbol.toLowerCase();
      symbolCounts.set(key, (symbolCounts.get(key) ?? 0) + 1);
    }

    for (const capability of capabilities.tokens) {
      const address = Object.prototype.hasOwnProperty.call(capability.addresses, chainId)
        ? capability.addresses[chainId]
        : undefined;
      const validAddress =
        address !== undefined &&
        (isProviderPayoutChainId(chainId)
          ? (address === "native" &&
              capability.native === true &&
              capability.symbol === (chainId === BITCOIN_MAINNET_CHAIN_ID ? "BTC" : "SOL")) ||
            (vm === "svm" && capability.native !== true && isSolanaPublicKey(address))
          : validateAddressForVm(address, vm).valid);
      const eth =
        capability.symbol === "ETH" || address?.toLowerCase() === NATIVE_ETH_ASSET_ID.toLowerCase();
      if (
        (eth &&
          (role === "origin" ||
            options.expandedRoutes?.eth !== true ||
            capability.symbol !== "ETH" ||
            capability.native !== true ||
            address?.toLowerCase() !== NATIVE_ETH_ASSET_ID.toLowerCase())) ||
        (capability.symbol === "WETH" && capability.native === true) ||
        (options.expandedRoutes?.longTail !== true &&
          ((capability.originClass === "long_tail" && role === "origin") ||
            markedLongTail(chainId, address, capability.symbol))) ||
        symbolCounts.get(capability.symbol.toLowerCase()) !== 1 ||
        !capability.roles.includes(role) ||
        (role === "destination" && capability.symbol === "USDC_E") ||
        address === undefined ||
        !validAddress ||
        // A Canton leg names an instrument this SDK delivers there, verbatim.
        (vm === "cvm" && !(CANTON_INSTRUMENTS[chainId] ?? []).includes(address)) ||
        capability.decimals === null ||
        !Number.isInteger(capability.decimals) ||
        capability.decimals < 0 ||
        capability.decimals > 255 ||
        // The registry's precision is the one amounts are shown and signed in.
        (getTokenInfoForChain(address, chainId)?.decimals ?? capability.decimals) !==
          capability.decimals
      ) {
        continue;
      }

      const presentation = presentationToken(
        chainId,
        capability.symbol,
        address,
        vm,
        options.presentationTokens,
      );
      tokens.set(capability.symbol, {
        address,
        symbol: capability.symbol,
        name: presentation?.name ?? capability.symbol,
        decimals: capability.decimals,
        chainId,
        ...(presentation?.logoUri === undefined ? {} : { logoUri: presentation.logoUri }),
      });
    }
    result.set(chainId, tokens);
  }
  return result;
}

/**
 * The route's privacy modes this client trusts: Stealth only to a trusted
 * Stealth chain, and a Canton destination (SPEC.md §3.3) or a long-tail preview
 * public only, whatever the route advertises.
 */
function trustedPrivacyModes(
  route: CapabilityRoute,
  stealthChains: ReadonlySet<number>,
): readonly RoutePrivacyMode[] {
  if (route.destination.kind === "zk_money") {
    return route.privacyModes.filter((mode) => mode === "public" || mode === "shielded");
  }
  if (
    isCantonDestinationChainId(route.destination.chainId) ||
    (route.rollout?.settlement === "liquidate_then_pay" && route.rollout.quote === "preview")
  ) {
    return route.privacyModes.includes("public") ? ["public"] : [];
  }
  const destinationChainId = route.destination.chainId;
  return route.privacyModes.filter(
    (mode) => mode !== "stealth" || stealthChains.has(destinationChainId),
  );
}

function exactToken(tokens: ValidatedTokens, chainId: number, symbol: string): RouteToken | null {
  return isSelectableChainId(chainId) ? (tokens.get(chainId)?.get(symbol) ?? null) : null;
}

function sameToken(left: RouteToken, right: RouteToken): boolean {
  return (
    left.chainId === right.chainId &&
    left.symbol === right.symbol &&
    left.decimals === right.decimals &&
    sameAssetId(left.chainId, left.address, right.address)
  );
}

function containsExactToken(tokens: readonly RouteToken[], selected: RouteToken): boolean {
  return tokens.some((token) => sameToken(token, selected));
}

function sameAssetId(chainId: number, left: string, right: string): boolean {
  return isChainId(chainId) ? left.toLowerCase() === right.toLowerCase() : left === right;
}

// Producer 0.14 endpoint classes and destination restrictions in V1 (f4307f7).
// Picker support also requires a selectable chain and usable deployment metadata.
const LEGACY_ENDPOINTS: ReadonlyMap<string, readonly number[]> = new Map([
  ["USDC", [1, 10, 137, 8453, 42161, 5042, 11155111, 84532, 11155420, 421614]],
  ["USDT", [1, 10, 137, 8453, 42161, 728126428, 11155111, 11155420, 84532, 421614]],
  ["USDG", [4663]],
  ["WETH", [1, 10, 8453, 42161, 137, 4663, 11155111, 11155420, 84532, 421614]],
  ["PYUSD", [1, 42161]],
  ["EURe", [1, 42161, 100]],
  ["EURC", [1, 8453, 5042]],
  ["ZCHF", [1, 8453]],
  ["RAXOL", [4663]],
  ["DAI", [1, 10, 8453, 42161]],
  ["USDC_E", [10, 42161, 137]],
]);
const LEGACY_TESTNETS = new Set([11155111, 84532, 11155420, 421614]);

/** Match the whole advertised mode set against one frozen 0.14 route class. */
function isFrozenLegacyRoute(route: CapabilityRoute): boolean {
  const { origin, destination, privacyModes } = route;
  if (!LEGACY_ENDPOINTS.get(origin.token)?.includes(origin.chainId)) return false;

  if (destination.kind === "zk_money") {
    return (
      destination.token === "DAI" &&
      ((!LEGACY_TESTNETS.has(origin.chainId) && privacyModes.every((mode) => mode === "public")) ||
        (origin.token === "USDC" && privacyModes.every((mode) => mode === "shielded")))
    );
  }
  if (destination.token === "CC") {
    return (
      origin.chainId !== TRON_CHAIN_ID &&
      (isCantonDestinationChainId(destination.chainId) || destination.chainId === 4149314359) &&
      privacyModes.every((mode) => mode === "public")
    );
  }
  const stealthDestination =
    isChainId(destination.chainId) || LEGACY_TESTNETS.has(destination.chainId);
  if (
    !LEGACY_ENDPOINTS.get(destination.token)?.includes(destination.chainId) ||
    !privacyModes.every((mode) => mode === "public" || (mode === "stealth" && stealthDestination))
  )
    return false;
  if (origin.token === destination.token) {
    return origin.token === "DAI"
      ? destination.chainId === ETHEREUM_CHAIN_ID
      : origin.token !== "USDC_E" && origin.chainId !== destination.chainId;
  }
  return destination.token !== "WETH" && destination.token !== "USDC_E";
}

function expandedTerms(route: CapabilityRoute) {
  const row = route.rollout;
  if (!row) return null;
  const { settlement, quote, execute, fromAssetId, toAssetId, swapKinds } = row;
  if (
    typeof settlement !== "string" ||
    !["provider_route", "liquidate_then_pay", "inventory", "escrow", "quote_through"].includes(
      settlement,
    ) ||
    (quote !== "firm" && quote !== "preview" && quote !== "none") ||
    typeof execute !== "boolean" ||
    (execute && quote !== "firm") ||
    typeof fromAssetId !== "string" ||
    fromAssetId.trim() === "" ||
    typeof toAssetId !== "string" ||
    toAssetId.trim() === "" ||
    // SPEC 0.18 §6.1: a provider_route row is public-only; a liquidate_then_pay row carries
    // the deploy's offered modes, public among them. Both stay exact-input only.
    (settlement === "provider_route" &&
      (route.privacyModes.length !== 1 || route.privacyModes[0] !== "public")) ||
    (settlement === "liquidate_then_pay" && !route.privacyModes.includes("public")) ||
    ((settlement === "provider_route" || settlement === "liquidate_then_pay") &&
      (!Array.isArray(swapKinds) || swapKinds.length !== 1 || swapKinds[0] !== "exact_input"))
  )
    return null;
  return { settlement, quote, execute, fromAssetId, toAssetId } as const;
}

function eligibleRouteRows(
  caps: SolverCapabilities,
  options: RouteModelOptions,
): CapabilityRoute[] {
  const routes = caps.routes ?? [];
  if (caps.specVersion !== "0.15.0") {
    if (caps.specVersion === "0.14.0") {
      return routes.filter((route) => !route.rollout && isFrozenLegacyRoute(route));
    }
    // A reply to a negotiated read must identify its version. Preserve the
    // un-negotiated path for older, versionless capability transports.
    return options.requestedSpecVersion === "0.15" ? [] : routes.filter((route) => !route.rollout);
  }
  const rows = routes.flatMap((route) => {
    const terms = expandedTerms(route);
    if (!terms) return [];
    const origin = {
      chainId: route.origin.chainId,
      symbol: route.origin.token,
      asset: terms.fromAssetId,
    };
    const endpoints =
      route.destination.kind === "chain"
        ? [
            origin,
            {
              chainId: route.destination.chainId,
              symbol: route.destination.token,
              asset: terms.toAssetId,
            },
          ]
        : [origin];
    return [{ route, endpoints }];
  });
  const firstAsset = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const { endpoints } of rows) {
    for (const { chainId, symbol, asset } of endpoints) {
      const key = tokenKey(chainId, symbol);
      const existing = firstAsset.get(key);
      if (existing === undefined) firstAsset.set(key, asset);
      else if (!sameAssetId(chainId, existing, asset)) ambiguous.add(key);
    }
  }
  return rows
    .filter(({ endpoints }) =>
      endpoints.every(({ chainId, symbol }) => !ambiguous.has(tokenKey(chainId, symbol))),
    )
    .map(({ route }) => route);
}

function expandedRoutePolicy(
  route: CapabilityRoute,
  origin: RouteToken,
  destination: RouteToken,
  caps: SolverCapabilities,
  options: RouteModelOptions,
): ExpandedRoutePolicy | null {
  const row = expandedTerms(route);
  if (!row) return null;
  const { settlement, quote, execute, fromAssetId, toAssetId } = row;
  const provider = isProviderPayoutChainId(destination.chainId);
  const tail = caps.tokens.some(
    (token) => token.symbol === origin.symbol && token.originClass === "long_tail",
  );
  const advertisedPull = caps.tokens.find(
    (token) => token.symbol === origin.symbol && token.addresses[origin.chainId] !== undefined,
  )?.pullMethods[origin.chainId]?.method;
  const longTail = settlement === "liquidate_then_pay";
  // WETH a long-tail sale pays out is under the long-tail switch alone.
  const newEthPayout =
    destination.symbol === "ETH" ||
    (destination.symbol === "WETH" && origin.symbol !== "WETH" && !longTail);
  const sellers =
    longTail && quote !== "preview"
      ? pinnedAdvertisedSellers(caps.raw.long_tail_sellers, origin.chainId, sellerPins(options))
      : undefined;
  if (
    (isChainId(origin.chainId) && capabilityVmType(caps, origin.chainId) !== "evm") ||
    (isChainId(destination.chainId) && capabilityVmType(caps, destination.chainId) !== "evm") ||
    ((provider || longTail || newEthPayout) && !isChainId(origin.chainId)) ||
    (tail && !longTail) ||
    provider !== (settlement === "provider_route") ||
    (settlement === "provider_route" && options.expandedRoutes?.btcSol !== true) ||
    (longTail &&
      (options.expandedRoutes?.longTail !== true ||
        (advertisedPull !== undefined && advertisedPull !== "permit2") ||
        !longTailOriginNamed(origin, quote) ||
        sellers === null)) ||
    (newEthPayout && (options.expandedRoutes?.eth !== true || settlement !== "inventory")) ||
    !sameAssetId(origin.chainId, origin.address, fromAssetId) ||
    !sameAssetId(destination.chainId, destination.address, toAssetId)
  )
    return null;
  for (const token of [origin, destination]) {
    const aliases = caps.tokens.filter((entry) => {
      const address = entry.addresses[token.chainId];
      return address !== undefined && sameAssetId(token.chainId, token.address, address);
    });
    if (aliases.length !== 1) return null;
  }
  return {
    quote,
    execute,
    fromAssetId,
    toAssetId,
    newCorridor: provider || newEthPayout || longTail,
    longTail,
    settlement,
    ...(sellers && { sellers }),
  };
}

function routeInventories(
  capabilities: SolverCapabilities,
  origins: ValidatedTokens,
  destinations: ValidatedTokens,
  stealthChains: ReadonlySet<number>,
  options: RouteModelOptions,
): {
  routesByKey: ReadonlyMap<string, CapabilityRoute>;
  listedRoutes: readonly CapabilityRoute[];
  expandedByKey: ReadonlyMap<string, ExpandedRoutePolicy>;
  originEndpoints: ReadonlySet<string>;
  destinationEndpoints: ReadonlySet<string>;
  zkMoneyDestination: ZkMoneyDestination | null;
} {
  const expandedByKey = new Map<string, ExpandedRoutePolicy>();
  const candidates = eligibleRouteRows(capabilities, options).filter((route) => {
    const key = routeKey(route);
    const origin = exactToken(origins, route.origin.chainId, route.origin.token);
    if (origin === null || trustedPrivacyModes(route, stealthChains).length === 0) return false;
    const destination = exactToken(
      destinations,
      route.destination.kind === "chain" ? route.destination.chainId : ETHEREUM_CHAIN_ID,
      route.destination.token,
    );
    if (destination === null) return false;
    if (route.rollout) {
      const policy = expandedRoutePolicy(route, origin, destination, capabilities, options);
      if (policy === null) return false;
      expandedByKey.set(key, policy);
      return true;
    }
    return (
      !isProviderPayoutChainId(destination.chainId) &&
      destination.symbol !== "ETH" &&
      !capabilities.tokens.some(
        (token) => token.symbol === origin.symbol && token.originClass === "long_tail",
      )
    );
  });

  const counts = new Map<string, number>();
  for (const route of candidates) {
    const key = routeKey(route);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const validRoutes = candidates.filter((route) => counts.get(routeKey(route)) === 1);
  const routesByKey = new Map(validRoutes.map((route) => [routeKey(route), route]));

  const originEndpoints = new Set<string>();
  const destinationEndpoints = new Set<string>();
  const zkMoneySymbols = new Set<string>();
  for (const route of validRoutes) {
    originEndpoints.add(tokenKey(route.origin.chainId, route.origin.token));
    if (route.destination.kind === "chain") {
      destinationEndpoints.add(tokenKey(route.destination.chainId, route.destination.token));
    } else {
      zkMoneySymbols.add(route.destination.token);
    }
  }

  const zkMoneySymbol = zkMoneySymbols.size === 1 ? [...zkMoneySymbols][0] : undefined;
  const zkMoneyToken =
    zkMoneySymbol === undefined
      ? null
      : (destinations.get(ETHEREUM_CHAIN_ID)?.get(zkMoneySymbol) ?? null);

  return {
    routesByKey,
    listedRoutes: validRoutes,
    expandedByKey,
    originEndpoints,
    destinationEndpoints,
    zkMoneyDestination: zkMoneyToken === null ? null : { kind: "zk_money", token: zkMoneyToken },
  };
}

function advertisedTokens(
  chainIds: readonly SelectableChainId[],
  candidates: ValidatedTokens,
  endpoints: ReadonlySet<string>,
): ReadonlyMap<SelectableChainId, readonly RouteToken[]> {
  const result = new Map<SelectableChainId, readonly RouteToken[]>();
  for (const chainId of chainIds) {
    const tokens = [...(candidates.get(chainId)?.values() ?? [])].filter((token) =>
      endpoints.has(tokenKey(chainId, token.symbol)),
    );
    if (tokens.length > 0) result.set(chainId, tokens);
  }
  return result;
}

function displayTokens(
  chainIds: readonly SelectableChainId[],
  candidates: ValidatedTokens,
): ReadonlyMap<SelectableChainId, readonly RouteToken[]> {
  const result = new Map<SelectableChainId, readonly RouteToken[]>();
  for (const chainId of chainIds) {
    const tokens = [...(candidates.get(chainId)?.values() ?? [])];
    if (tokens.length > 0) result.set(chainId, tokens);
  }
  return result;
}

/**
 * Resolve the complete trade surface from one capability snapshot. Capability
 * addresses, decimals, typed routes and privacy modes are authoritative. Static
 * token data supplies display metadata only and never grants an endpoint.
 * Bridged USDC is accepted as payment, but never offered as a payout token.
 */
export function resolveRouteModel(
  capabilities: SolverCapabilities,
  state: CapabilityState,
  options: RouteModelOptions,
): ResolvedRouteModel {
  const candidateOriginChains = uniqueChainIds(capabilities, "origin", options);
  const candidateDestinationChains = uniqueChainIds(capabilities, "destination", options);
  const candidateOrigins = validatedTokensByChain(
    candidateOriginChains,
    capabilities,
    "origin",
    options,
  );
  const candidateDestinations = validatedTokensByChain(
    candidateDestinationChains,
    capabilities,
    "destination",
    options,
  );
  const stealthChains = new Set<number>(stealthDestinationChains(capabilities));
  const inventory = routeInventories(
    capabilities,
    candidateOrigins,
    candidateDestinations,
    stealthChains,
    options,
  );
  const showUnconfirmedMetadata = state !== "live" && capabilities.routes === null;
  const origins = showUnconfirmedMetadata
    ? displayTokens(candidateOriginChains, candidateOrigins)
    : advertisedTokens(candidateOriginChains, candidateOrigins, inventory.originEndpoints);
  const destinations = showUnconfirmedMetadata
    ? displayTokens(candidateDestinationChains, candidateDestinations)
    : advertisedTokens(
        candidateDestinationChains,
        candidateDestinations,
        inventory.destinationEndpoints,
      );
  const routesByKey = inventory.routesByKey;

  const resolve = (
    origin: RouteLeg,
    destination: ExecutableRouteDestination,
  ): ResolvedRouteAvailability => {
    if (state !== "live" || capabilities.routes === null) {
      return { status: "unknown", reason: ROUTES_NOT_LOADED };
    }
    if (!containsExactToken(origins.get(origin.chainId) ?? [], origin.token)) {
      return {
        status: "unavailable",
        reason: `${origin.token.symbol} cannot be sent from this chain.`,
      };
    }
    if (destination.kind === "zk_money") {
      if (
        inventory.zkMoneyDestination === null ||
        !sameToken(inventory.zkMoneyDestination.token, destination.token)
      ) {
        return { status: "unavailable", reason: "zk.money is not advertised." };
      }
    } else if (
      !containsExactToken(destinations.get(destination.chainId) ?? [], destination.token)
    ) {
      return {
        status: "unavailable",
        reason: `${destination.token.symbol} cannot be received on this chain.`,
      };
    }

    const exact = routesByKey.get(queryKey(origin, destination));
    if (exact === undefined) {
      return { status: "unavailable", reason: "This exact route is not advertised." };
    }
    const privacyModes = trustedPrivacyModes(exact, stealthChains);
    if (privacyModes.length === 0) {
      return { status: "unavailable", reason: "This route has no available privacy mode." };
    }
    const expanded = inventory.expandedByKey.get(queryKey(origin, destination));
    if (expanded?.quote === "none")
      return { status: "unavailable", reason: "This route is not offering quotes." };
    // The Worker's flag is the authority (it refuses exact_output wherever it is
    // false); these re-checks are defence in depth.
    const exactOutput =
      exact.exactOutput === true && destination.kind === "chain" && expanded?.longTail !== true;
    return {
      status: "available",
      privacyModes,
      // A deposit-funded origin has no signed firm order to require, so its
      // executable row is quoted exactly as an unnegotiated one.
      ...(expanded === undefined ||
      (!isChainId(origin.chainId) && expanded.quote === "firm" && expanded.execute)
        ? {}
        : { expanded }),
      exactOutput,
    };
  };

  return {
    state,
    originChainIds: [...origins.keys()],
    destinationChainIds: [...destinations.keys()],
    originTokens: origins,
    destinationTokens: destinations,
    zkMoneyDestination: inventory.zkMoneyDestination,
    listedRoutes: inventory.listedRoutes,
    resolve,
  };
}
