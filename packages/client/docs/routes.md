# Tokens, capability routes and the route model

## Token metadata

`TOKENS` is the public per-chain metadata registry. `TokenInfo`, `findTokenBySymbol`,
`findTokenByAddress`, `getTokenInfoByAddress`, `getTokenInfoForChain`,
`getTokenDecimals` and `TOKEN_DECIMALS` expose the same address/symbol/decimal
vocabulary to widgets and headless clients. `getTokenInfoForChain` resolves only
an address registered on that exact chain and returns `undefined` otherwise;
Tron addresses remain case-sensitive. The address-only EVM lookup keeps its
explicit display fallback for unknown contracts.

Registry presence means only that metadata can be resolved. It never advertises
a route: use the live capability `routes` contract and `advertisedRoute` before
offering a chain/token pair. `isStableSymbol` is the case-sensitive domain
classification used for dollar-stablecoin pricing and rate checks, not a token
picker or route allowlist.

## Capability routes

`parseCapabilities`, `advertisedRoute` and `routeSupportsPrivacyMode` are re-exported from `@xochi/client` for route discovery:

```ts
const capabilities = parseCapabilities(await response.json());
const route = capabilities
  ? advertisedRoute(capabilities, {
      origin: { chainId: 8453, token: "USDC" },
      destination: { kind: "chain", chainId: 8453, token: "DAI" },
    })
  : null;
const stealth = route?.privacyModes.includes("stealth") === true;
```

When `routes` is present, it is the authoritative selector source for same-symbol and cross-token routes; query the exact typed endpoint and do not reconstruct a cross-product. A served `[]` or malformed present value means no routes. Only an absent field parses as `null` and triggers the legacy conservative downgrade: same-symbol cross-chain corridors may use their existing leg support, cross-token same-chain still requires `conversionPairs[].sameChain`, and cross-token cross-chain remains disabled. A chain destination is never a `zk_money` destination by implication.

### Trusted Stealth chains

`effectiveStealthChains(capabilities.stealthChains, (chainId) =>
stealthFactoryFor(capabilities, chainId))` intersects current solver
advertisement and its per-chain factory with `TRUSTED_STEALTH_FACTORIES` for
quote availability. Missing, untrusted, or mismatched factories and missing
advertisement fail closed to `[]`. `trustedStealthChains()` is different: it
lists every locally trusted chain for scanning and claiming historical payments,
regardless of current quote availability.

A stealth payout to `address(P')` is claimed by delegating that EOA under
EIP-7702. Sign an authorization only to a delegate on `TRUSTED_7702_DELEGATES`
for the payment's chain (`isTrusted7702Delegate`), never to one the server names.

### Executable route model

`resolveRouteModel(capabilities, state, options)` validates chain/token rows and
indexes only exact advertised routes. `state` is `"live"`, `"stale"`,
`"fallback"` or `"failed"`; only live, present typed routes authorize execution.
Duplicate rows, invalid addresses/decimals and untrusted Stealth factories fail
closed. Typed `zk_money` destinations remain distinct from chain destinations.

The required `options.chainEnabledForRole(chainId, role)` applies the consuming
application's launch gates. `options.presentationTokens` supplies names and
optional logos only; route authority always comes from capabilities. A token is
listed, on either side and in a preview too, only when capabilities state the
chain, address, symbol and decimals this client holds for it (`tradedToken` in
`src/shared/tokens.ts`); any other is dropped with its routes. `RouteToken`,
`RouteLeg`, `ExecutableRouteDestination`, `ResolvedRouteModel` and
`ResolvedRouteAvailability` describe this model. An available route's
`maxOrderUsd` is its row's own limit on one order; the general one is
`orderBounds`. A firm long-tail sale (`expandedRoutes.longTail`) also needs
every seller window advertised for its origin chain inside `longTailSellers` and
`longTailDeployment`, the machine's own settings. `TokenInfo.longTail` marks a
token to offer for such sales only: with the option off the model lists it
nowhere, and a host that lists `TOKENS` itself must filter it (MAGIC today). A
firm, executable Tron-origin row carries no `expanded` policy, so its quote is
requested as from a 0.14 document.

Presentation defaults and fallback capability construction remain outside the
client.

`capabilityVmType`, destination/refund address validation, token-role accessors,
`orderBounds` and `servedStealthChains` share the same capability interpretation.
`stealthToggleState` and `shieldedToggleState` let quotes narrow, never expand,
live settlement eligibility. `parseTrustFeatures` accepts only literal `true`;
`effectiveTrustScore` returns zero while trust economics is disabled.

The additional shared vocabulary was extracted from MIT-licensed
`@xochi/shared` (Copyright 2025-2026 Xochi Contributors), under this package's
MIT license. Fee display helpers derive their layers from the existing public
`FEE_SCHEDULE`; they do not maintain an alternate fee schedule. Static address
maps are metadata, never route authorization or a security pin.

Widget presentation stays in `@xochi/widget`: popular-token ordering, offline
origin/destination display lists and estimated fallback USD prices are not client
exports. These preserve the extracted widget's display continuity only; typed
live routes remain the execution authority, and only fresh live prices can feed
market comparisons or the excessive-slippage guard. The fallback lists do not
advertise executable routes.

Token-amount formatting/parsing, address truncation, `formatSupportedTokens` and
its display cap are owned by the widget's formatting utilities, not exported
from the client. `classifyDecline` and `supportedOriginSentence` accept
caller-supplied origin symbols for guidance; without them they give generic
advice, not a static token support claim.
