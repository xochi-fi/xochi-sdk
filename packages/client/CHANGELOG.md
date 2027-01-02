# Changelog

All notable changes to `@xochi/client` are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Fixed

- `amountAboveMaximumRetry` stays under every cap that applies. A cap that leaves nothing to send after its margin now returns `null`; it used to be skipped, so the retry could exceed it.

## [0.18.0] - 2027-01-02

**Every app that calls `execute`, with or without the state machine, should pass the new `canSend` check on the first send.** Without it, `execute` still sends an order that has expired. Example: README, ["Last check before sending"](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/README.md#last-check-before-sending).

### Added

- `execute(request, { canSend })`: your last check, run right before the request is sent. Only `true` sends: on any other answer, a promise included, nothing is sent and `execute` rejects.
- `executeDeadlineMs(quote)`, for that check: the first moment (epoch ms) an order may no longer be signed or sent. It is the earliest of the quote's expiry and the deadlines in what the user signs, or `null` when one of them cannot be read.
- `withheld: true` on the machine's `ExecuteReplied` message says that your `canSend` stopped the first send. The machine then takes the order back instead of polling for it.

### Fixed

- The machine refuses a signature that arrives 90 seconds or more after the wallet was asked, even when the timer has not fired yet (a sleeping tab). Setting the device clock back to before the wallet was asked also ends the attempt.
- The machine stops signing at the earliest deadline in the order. It used to look only at the quote's expiry. This also covers the wait between two WalletConnect taps, so the machine now keeps the `expiry` timer running while an order is being signed: run it like the other timers.
- Cancel between two WalletConnect taps discards the first signature. It used to do nothing there. A change of `wallet.stepwise` while signing also ends the attempt.
- A deadline written in hexadecimal is read. An order with a deadline that cannot be read is not signed or resent. Both used to be skipped.

## [0.17.0] - 2026-12-31

### Added

- `USDC_E_ADDRESSES` exposes the read-only bridged USDC contract addresses for Optimism, Polygon and Arbitrum One without adding them to `TOKENS`.

## [0.16.0] - 2026-12-31

Pins `@xochi/signer` 0.19.0 for signing-domain validation and route limits.

### Added

- `tokenLabel` displays bridged USDC as `USDC.e` and leaves other token symbols unchanged.
- The route model offers a firm long-tail sale paid in WETH, public or Stealth (item 664), under `expandedRoutes.longTail` alone; ETH payouts and WETH bought any other way still need `expandedRoutes.eth`. `RouteModelOptions` takes the machine's `longTailSellers` and `longTailDeployment`.

- MAGIC on Arbitrum One is in the token registry (fee class volatile). `TokenInfo.longTail` marks a token that trades only as a long-tail sale; a host that lists `TOKENS` hides marked tokens unless it offers those sales.
- `ExpandedRoutePolicy` carries the row's `settlement` and the chain's advertised `sellers` on a firm long-tail sale, so a change in either withdraws a held quote.
- An available route from the route model carries `maxOrderUsd`, its row's own limit on one order (`max_order_usd`), when the row states one. Needs the `@xochi/signer` release that parses it.

### Fixed

- A token the matrix states with other decimals than the registry entry at its address is dropped. The stated precision used to be the one amounts were shown and typed in.
- A preview that turns firm (the route changed, or a wallet connected) asks for one firm quote, not two. So does a form that asks again while its own firm quote is loading.
- A refusal to a request marked `spec_version=0.15` is read, with its reason, whether or not it states `quote_kind`; it used to end in "Invalid response format" when the kind was left out. A kind other than the one asked for, and a solvable quote without one, are still refused.
- A quote refused without a reason this client knows reads "This trade could not be quoted." and is final: `classifyFailure` returns `declined`, not `quote_expired`, and it no longer reads the prose of the `unknown` category.
- When a quote is loading and the form can no longer ask for one (the wallet left a private quote, a long-tail sale turned Shielded), the intent goes back to `idle` without the old quote. It used to stay `quoting`.
- "Connect a wallet to quote this route" is final too, not `quote_expired`.
- A quote refused over zk.money's limit per send keeps its reason, `amount_above_cap`. It was dropped, so a client could not say what the limit is.
- `trustedLongTailSellerPins(null, pins)` from an untyped caller trusts none; it threw.
- A Tron-origin quote taken from a 0.15 matrix goes out as it does from a 0.14 one: the route model attaches no `ExpandedRoutePolicy` to a firm row with a deposit-funded origin, so the request is not marked `spec_version=0.15`, which the Worker refuses there.
- Without a wallet, an ordinary firm row of a 0.15 matrix is priced as a preview again, and upgrades to the firm quote once a wallet connects. Only a firm row of a new kind (Bitcoin or Solana payout, ETH payout, long-tail sale) still asks for the wallet first.

### Changed

- A token trades, on either side and in a preview too, only when the matrix states the chain, address, symbol and decimals this client holds for it (`tradedToken`); any other token is dropped with its routes. Besides the registry that is bridged USDC on Optimism, Polygon and Arbitrum, native ETH where it is the chain's own asset, BTC, SOL, and USDC on Solana. A new token needs a client release before it is offered.
- An expanded quote request (`expandedQuote`) for a token this client does not hold at the stated chain and address is refused before it is sent, a hand-built one included: `validateSwapParams` answers, and `getQuote` rejects, with "This route is not available right now." An ordinary request is not affected.
- A quote whose signing domain is missing, or not on its origin chain, is refused when it arrives. Needs the `@xochi/signer` release that checks it.
- With `expandedRoutes.longTail` off, a token the registry marks `longTail` is listed nowhere, whatever class the matrix gives it.
- A firm long-tail row is listed only when every seller window the matrix advertises for its origin chain is inside the host's pins, so a caller that passes no `longTailDeployment` lists none. A long-tail row without `public` is dropped. A long-tail preview is public only.
- A firm long-tail quote whose `execution_order` is not `atomic_sale` is refused, at the quote and before every wallet prompt. SPEC §2.3 also allows `solver_fronted`, but nothing the taker signs then binds the displayed minimum proceeds.
- This client does not place Shielded long-tail orders: `shielded` on a long-tail route is refused before the quote request and before every wallet prompt. The route model still lists a row that offers it.

## [0.15.0] - 2026-12-24

Requires `@xochi/signer` ^0.18.0.

### Added

- `HELD_MOVE_7702_DELEGATES` (the payout delegates plus `SIMPLE_7702_ACCOUNT` on 100 and 4663), `PIMLICO_ERC20_PAYMASTER_V08` and `TRUSTED_ERC20_PAYMASTERS` (chains 1, 10, 137, 8453, 42161, 100, 4663, and Base Sepolia 84532 for testnet): pins for the widget's held-move check. Payout scans keep `TRUSTED_7702_DELEGATES`.

## [0.14.3] - 2026-12-23

### Added

- `TRUSTED_STEALTH_FACTORIES` lists Robinhood Chain (4663) with the v0.8 `SIMPLE_ACCOUNT_FACTORY` (Riddler item 368). Checked read-only on three 4663 RPCs against Ethereum, Base, Arbitrum One and Polygon: the same runtime codehash, account implementation and v0.8 EntryPoint, and the same `getAddress` counterfactuals. `trustedStealthChains()` now returns `[1, 137, 4663, 8453, 42161]`, so a client that scans and claims by it covers 4663 too, through `claim/prepare` and `claim/submit` only. `TRUSTED_7702_DELEGATES` is unchanged: Riddler pins the delegate on 4663 for held moves only, so 4663 has no sponsored `address(P')` claim.

### Changed

- The Tron USDC liquidity notice is shorter (`shared/destination-liquidity.ts`).

## [0.14.2] - 2026-12-23

### Added

- `TRUSTED_STEALTH_FACTORIES` lists Polygon (137) with the v0.8 `SIMPLE_ACCOUNT_FACTORY` (Riddler item 368). Checked read-only on two 137 RPCs against Ethereum, Base and Arbitrum One: the same runtime codehash, account implementation and v0.8 EntryPoint, and the same `getAddress` counterfactuals. `trustedStealthChains()` now returns `[1, 137, 8453, 42161]`, so a client that scans and claims by it covers 137 too, through `claim/prepare` and `claim/submit` only. `TRUSTED_7702_DELEGATES` is unchanged: 137 has no sponsored `address(P')` claim.

## [0.14.1] - 2026-12-22

### Changed

- A held quote survives a wallet chain switch. The wallet's chain is no longer part of the trade identity (`tradeKey`) or the wallet watcher, and `decideSignPreflight` no longer refuses a quote taken while the wallet sat on another chain: the request never carries that chain and the signed EIP-712 domain binds the origin chain, which the preflight still checks before every prompt (`wrong_chain`). Switching onto the origin after quoting no longer costs a second quote (for a zk.money tag, a second one-time deposit address). An account change still resets, and so does a chain change mid-signature (`signing`, or a held intent signature awaiting the pull). A `wrong_chain` refusal clears once the wallet is on the chain it named. `decideSignPreflight`'s `quotedChainId` input is optional and ignored (deprecated); `IntentState.quotedChainId` is still recorded.

## [0.14.0] - 2026-12-21

### Added

- `CLAIM_ERROR_CATEGORIES` and `ClaimErrorCategory` (`shared/claimErrors.ts`): the Worker's stealth-claim `error_category` vocabulary, a copy of `@xochi/shared`'s, including the item 533 categories `claim_unsupported`, `claim_record_invalid`, `claim_reverted`, `claim_not_indexed`, `claim_chain_unsupported` and `claim_unavailable`.
- Full-balance claim and full sweep (Riddler item 535, draft wire): `prepareStealthClaim` takes `StealthClaimPrepareBody`: `ownershipProof` and `proofIssuedAt`, and `fullBalance` only with `action: "transfer"` (the default) or `action: "sweep"` without it; `PreparedStealthClaim.sweep` and `payoutAmount`; `SubmittedStealthClaim.payoutAmount` and `claimed`. `checkPreparedSweep` runs `@xochi/signer`'s `verifySweepUserOp` under `claim_op_unverified`; `checkPreparedClaim` takes `fullBalance` through its expectation.
- `CLAIM_ERROR_CATEGORIES` gains the Worker's item 535 categories (`@xochi/shared` adds them in lockstep): `claim_payout_balance_short`, `claim_sweep_requires_claim`, `claim_sweep_below_minimum`, `claim_sweep_nothing_to_move`, `claim_sweep_unavailable`. `ClaimRefusalDetailsSchema`: the `details` the Worker passes through (`balance`, `to_amount` on `claim_payout_balance_short`; `value_usd`, `min_usd` on `claim_sweep_below_minimum`). `classifyClaimError` reads them from the Worker's response (`errorCategory` and `body.details`) and returns `{ category, retryable, details }`.

## [0.13.1] - 2026-12-20

### Added

- `TRUSTED_LONG_TAIL_SELLERS` pins Riddler production's Arbitrum AtomicSeller (item 546): `https://riddler.axol.io`, origin chain 42161, seller `0x8Cb3C058Ba992e0A0E1e3Ea2AeE821aE1979206D`, `valid_from` 1797751773 (its deploy block timestamp, tx `0x3012fab3…c4ff`), `valid_until` `Number.MAX_SAFE_INTEGER` (no rotation planned; the largest bound the window shape admits, so it covers every quote's `expires_at + pull_deadline_buffer_seconds`). Every other deployment and chain still trusts no seller.

## [0.13.0] - 2026-12-20

Requires `@xochi/signer` `^0.16.0` (was `^0.15.0`): it imports `assertLongTailFirmQuote`, `signedPullRecord` and the `ProceedsToken` types, which 0.15.x lacks.

### Added

- Firm long-tail quotes run `@xochi/signer`'s `assertLongTailFirmQuote` at ingest (`checkSignableQuote`) and before every wallet prompt (SPEC 0.19 §2.3, item 523): the SPEC 0.18 terms (`execution_order_unknown`, `payment_method_mismatch`, `min_proceeds_invalid`, `pull_deadline_too_far`, `pull_nonce_reused`), the proceeds-token allowlist (`proceeds_token_unlisted`) and the `atomic_sale` orderId recompute (`order_id_mismatch`, `atomic_sale_terms_invalid`). Refusals are `pull_mismatch` with the spec reason in the logged message.
- `TRUSTED_PROCEEDS_TOKENS` and `trustedProceedsTokens` (`shared/longTailProceeds.ts`): per origin chain, the registry tokens of `LONG_TAIL_PROCEEDS_SYMBOLS` (USDC, USDT, DAI, WETH, USDG, PYUSD, EURe, EURC, ZCHF; RAXOL excluded). `MachineConfig.longTailProceedsTokens` narrows it; `MachineConfig.longTailPullDeadlineBufferCapSeconds` sets the pull deadline cap.
- `Model.signedPullNonces`: every Permit2 pull signed this session, keyed by `pullNonceKey` and valued by its Permit2 deadline. A reused nonce refuses only until that deadline passes (Riddler reissues a lapsed nonce, for example after a reverted sale); lapsed entries are dropped when the next pull is recorded.
- `TRUSTED_PROCEEDS_TOKENS` entries carry the registry's decimals; a quote whose `min_sale_proceeds.decimals` differ is refused (`min_proceeds_invalid`). `MachineConfig.longTailProceedsTokens` is a list of addresses (`ProceedsTokenNarrowing`) and keeps the allowlist's decimals.
- The proceeds floor (SPEC 0.19 §2.3, SHOULD): a firm long-tail quote whose proceeds token is not the destination's symbol in this build's registry (`proceeds_symbol_mismatch`), or whose `min_sale_proceeds` in destination decimals, rounded down, is below the signed `toAmount` (`proceeds_below_payout`), is refused at ingest and before every prompt. The machine passes its token registry (`getTokenInfoForChain`) as `tokenRegistry`.
- `IntentState.longTailTerms`: the `VerifiedLongTailQuote` of the held firm long-tail quote (minimum proceeds with pinned decimals and registry symbol, payout leg, execution order, seller, Permit2 deadline), set at ingest for the confirm surface; null on every other quote.
- Schema and wire: `execution_order` and `min_sale_proceeds` (`ExecutionOrderSchema`, `MinSaleProceedsSchema`, closed key set) on the quote payout fields, mapped to `QuoteResponse.executionOrder` and `QuoteResponse.minSaleProceeds` (verbatim) on an executable quote.

### Changed

- The long-tail seller window and pull-nonce lapse read the machine's stamped clock (`Msg.now`), not the wall clock, so a replayed message log judges them as they were judged.

### Fixed

- A preview quote carrying `min_sale_proceeds` is invalid as a whole (SPEC 0.18 §3.6); it was accepted.

## [0.12.2]

### Changed

- Route model: a `liquidate_then_pay` row with a private mode in `privacy_modes` is kept rather than discarded (SPEC 0.18.0 §6.1). Only a `provider_route` row must be exactly `["public"]`; both stay exact-input only.

## [0.12.1]

### Fixed

- Ignore obsolete Swap quotes when leaving the form and request a fresh price when returning after a failed estimate. Keep pending orders and settled receipts intact when the form restores an amount.

## [0.12.0]

### Added

- Wallet-bound high-fee quote review fields, single-attempt token submission, and authenticated preference reset.

### Fixed

- Pending and cached quotes stay scoped to the current wallet session. High-fee review credentials are only returned for executable review envelopes from a firm quote request.
- Quote errors use client-owned messages for recognized categories and a generic message for unknown declines. Raw error bodies and HTTP reason phrases stay out of quote results and diagnostics.

## [0.11.0]

### Added

- Handle the relay proof challenge for Tron allocations while preserving request authority and the allocation key across retries. Export the proof-aware fetch wrapper for first-party clients.

### Changed

- Require signer `^0.15.0` so consumers resolve the signer source used for release validation.

## [0.10.0] - 2026-12-14

### Added

- `TRUSTED_PULL_RECIPIENTS`: the reviewed per-chain, per-method origin-pull recipients for Riddler production (the XochiPull USDC proxies, the XochiPullPermit2 proxy where deployed, and the solver wallet), with `RIDDLER_SOLVER_WALLET`, `XOCHI_PULL_PERMIT2` and `XOCHI_PULL_USDC`. `trustedPullRecipients(narrowing?)` builds a `pullRecipients` pin from it with an entry for every supported chain; a narrowing keeps only listed addresses and can never add one.

### Changed

- With `MachineConfig.pullRecipients` set, `checkSignableQuote` refuses a pull whose origin chain has no entry in it (`pull_mismatch`, at ingest). It used to be left to `solverPin` at the approval step.

## [0.9.0] - 2026-12-14

### Changed

- `checkSignableQuote` pins the served type lists at ingest, before the escrow, long-tail and direct branches: the `XochiIntent` types must be `XOCHI_TYPES` and a `pull_authorization`'s types one of `PULL_AUTHORIZATION_SCHEMAS` (`@xochi/signer` `assertKnownSchema`), so the browser refuses exactly what the CLI signer refuses. An extra or retyped field is `intent_mismatch` or `pull_mismatch`, and the machine fails the intent with nothing to sign (#438).

## [0.8.1] - 2026-12-14

### Changed

- Requires `@xochi/signer` `^0.14.0` (was `^0.13.0`), so a consumer that pins signer 0.14.0 (`@xochi/widget` 0.13.0) resolves one signer. No source change.

## [0.8.0] - 2026-12-14

Requires `@xochi/signer` `^0.13.0` (was `^0.12.0`).

### Changed

- `LIQUIDITY_HINT_BUCKETS_USD` is axol-io/Riddler#1601's ladder plus `0`: 0, 1, 5, 10, 25, 50, 100, 250, 500, 1k, 2.5k, 5k, 10k, 25k, 50k, 100k (was 100..10k). `bucketLiquidityHintUsd` keeps a figure under $100 (it dropped it), returns `0` for one under $1 ("the route takes nothing right now"), and drops a negative one. `mapQuoteResponse` therefore reads an `X-Xochi-Liquidity-Hint-USD` of `0`, `1`, ..., `100000` as `liquidityHintUsd`. Every rung is a Riddler rung, so re-rounding a Riddler value is exact.
- `classifyDecline`'s liquidity copy names the route instead of "No route to fill this trade right now. ... Try a different amount or tokens.": "Not enough liquidity. Up to ~$X on this route." with a ceiling, "No liquidity on this route. Try later." at `0`, and "Not enough liquidity on this route right now." without one. It never suggests another privacy mode.
- `TRUSTED_7702_DELEGATES` also lists Arbitrum One (42161) and Base Sepolia (84532), each pinned to Simple7702Account `0xe6Cae83B…08555B` (runtime codehash and `entryPoint()` checked on chain 2026-12-13). Arbitrum still launches on SimpleAccount payouts; the entry only makes a 7702 claim possible once Riddler switches the chain. 84532 has no trusted factory, so the legacy scan set does not grow.

## [0.7.0] - 2026-12-13

Requires `@xochi/signer` `^0.12.0` (was `^0.11.0`): its `parseCapabilities` reads `exact_output`, which 0.11.0 drops.

### Added

- Receive-amount quotes (item 404), wrongly listed under 0.6.0: #413 merged after 0.6.0 was tagged (#415), so the published 0.6.0 never sets `exactOutput` on a resolved route and `@xochi/widget` 0.10.0 keeps Receive read-only on every route. `QuoteRequest` takes `swapKind: "exact_output"` with `outputAmount` (exactly one of `fromAmount` / `outputAmount`, matched to the kind); the transport sends `swap_kind` + `output_amount` and keeps exact-input bodies byte-identical. `QuoteResponse.fromAmount` decodes the Worker's served `from_amount`. The machine's `QuoteRequested` takes `side: "pay" | "receive"`; a receive amount is quoted exact-output, refused on a deposit origin, long-tail sale, provider payout, Canton or zk.money tag, and held to the served terms at ingest: the payout must equal the typed amount, the served input must be stated, and the signer bounds the signed `fromAmount` by the taker-held `max_from_amount`: while the confirm surface is open it is the input the user is confirming, so a silent refresh may lower the input but a raised one is refused. `IntentState` gains `quotedAmount` and `quotedSide`; `quotedFromAmount` is the input the quote serves. The route model's available routes carry `exactOutput`.
- `TRUSTED_STEALTH_FACTORIES` lists Arbitrum One (42161) with the v0.8 `SIMPLE_ACCOUNT_FACTORY` (Riddler item 274). Checked read-only on two 42161 RPCs against Base and Ethereum: the same runtime codehash, account implementation and v0.8 EntryPoint, and the same `getAddress` counterfactuals. `trustedStealthChains()` now returns `[1, 8453, 42161]`, so a client that scans and claims by it covers 42161 too. Claims there go through `claim/prepare` and `claim/submit` only; a test fails if any chain reaches the server-signed `/xochi/claim`, which Riddler refuses off 8453 and 1.

## [0.6.0] - 2026-12-12

### Added

- `getQuote(request, { signal })`: an `AbortSignal` cancels the request. It rejects with the signal's reason, is never retried or logged as a failure, and is neither deduplicated onto nor shared with an identical request, so one caller's cancel cannot reject another's.
- `TRUSTED_LONG_TAIL_SELLERS`: the pinned seller allowlist a firm long-tail quote's Permit2 spender is checked against, keyed by venue, then deployment (the venue base URL's https origin), then origin chain. Ships empty, so no firm long-tail quote is signable. Helpers: `longTailDeploymentKey`, `longTailSellerPinsFor`, `isPinnedLongTailSellerWindow`, `advertisedLongTailSellersPinned`, `pinnedLongTailSeller`, `trustedLongTailSellerPins`.
- Machine config `longTailDeployment` (and the widget setting of the same name) selects the deployment.

### Changed

- A host's `longTailSellers` now only narrows `TRUSTED_LONG_TAIL_SELLERS`, never adds to it; absent a deployment, no seller is trusted.

## [0.5.0] - 2026-12-11

Requires `@xochi/signer` `^0.11.0` (was `^0.10.0`).

### Added

- `@xochi/spec` 0.15 quote terms on `QuoteResponse`: `quoteKind` (`firm` | `preview`), `expectedToAmount`, `guaranteedToAmount`, `delivery` (`exact` | `at_least`), `routeCostBps` and `marketImpactBps` (only from an `ok` metric). A preview's `toAmount` falls back to its `expected_to_amount`, and a preview never carries a guarantee or delivery.
- `QuotePayoutFieldsSchema` and `QuotePayoutMetricSchema`: `QuoteExecutableResponseSchema` and `QuotePreviewResponseSchema` declare the 0.15 terms (`quote_kind`, `expected_to_amount`, `guaranteed_to_amount`, `delivery`, `expires_at`, `expiry_basis`, `route_cost`, `market_impact`), in the Worker's shape, so the Worker's `client-parity` check holds. `recipient_address` also accepts a BTC or SOL payout echo.
- Expanded routes in the route model (`ExpandedRoutePolicy`): long-tail origins, ETH and WETH payouts, and BTC and SOL provider payouts, each behind a host switch (`expandedRoutes.longTail` / `eth` / `btcSol`, all off by default) and V1 eligibility; frozen legacy routes still match by producer class and chain-local endpoints.
- BTC and SOL destinations: `ProviderPayoutChainId`, `isProviderPayoutChainId`, `SelectableChainId` includes them. Validation accepts `native` (or a Solana mint) and mainnet recipients only; a Stealth or Shielded request is refused as unavailable for the route.
- The machine binds firm payouts (`assertFirmPayoutFloor`), rechecks live quote authority before signing, and runs the long-tail seller check (`longTailSellers` config) before every wallet prompt.

### Changed

- A typed preview is never signable or executable, and a firm quote whose terms do not match the request is refused at ingest.

## [0.4.1] - 2026-12-04

### Fixed

- Read approximate quote liquidity from the validated public bucket header. Legacy inventory amounts stay out of quote guidance, while policy caps and replenishment retry timing retain their separate behavior.

## [0.4.0] - 2026-11-30

Requires `@xochi/signer` `^0.10.0` (was `^0.9.0`).

### Added

- `SIMPLE_7702_ACCOUNT` (`0xe6Cae83B…08555B`, eth-infinitism Simple7702Account for EntryPoint v0.8), `TRUSTED_7702_DELEGATES` (chains 1 and 8453) and `isTrusted7702Delegate`: the per-chain delegates a stealth EOA may sign an EIP-7702 authorization to when claiming an `address(P')` payment. Fails closed on an unlisted chain.

## [0.3.1] - 2026-11-29

### Added

- Quote-bounds hints on an `amount_too_large` decline (axol-io/Riddler#1533, #1535): `QuoteResponseSchema` accepts the Worker's top-level `max_from_amount`, `max_to_amount` (canonical decimal integer strings, base units) and `leg`; a malformed hint is dropped by `mapQuoteResponse` itself (the path the transport takes), never failing the decline. `QuoteResponse` maps them, with the existing `max_order_usd`, to `maxOrderUsd`, `maxFromAmount`, `maxToAmount` and `limitLeg`. `amountAboveMaximumRetry` returns the retry amount: the smaller of `max_from_amount` (read unless `leg` is `destination`, since Riddler's pair-cap refusal sends no `leg`; it holds at that quote's price) less `MAX_FROM_AMOUNT_MARGIN_BPS` (0.3%) and `max_order_usd` converted at a caller price less `MAX_ORDER_USD_MARGIN_BPS` (1%), floored to base units, so a small price move does not decline the retry again. It takes the declined `fromAmount` and returns null unless the retry is strictly below it, and returns null when `max_order_usd` is served but cannot be converted (no price). `IntentState.declinedRequest` records the origin chain, token and amount a held decline answered. A destination-leg cap gets no unit retry (`max_to_amount` needs a rate the decline does not carry). Helpers `parseBaseUnits`, `usdToBaseUnitsFloor`, `formatBaseUnits`, and `BASE_UNIT_PATTERN` (`^[1-9][0-9]{0,77}$`, the Worker's). The matrix's `route_availability[]` is ignored: it parses and changes no route.

### Changed

- `classifyDecline` rounds a `no_liquidity` figure down to xochi's liquidity-hint ladder ($100, 250, 500, 1,000, 2,500, 5,000, 10,000) and omits it below $100, so the prose matches the Worker's. New exports `LIQUIDITY_HINT_BUCKETS_USD` and `bucketLiquidityHintUsd`.

## [0.3.0] - 2026-11-28

### Changed

- **Breaking (types):** `QuoteResponse` is now `ExecutableQuoteResponse | PreviewQuoteResponse`. An executable quote carries `intentId` and `quoteId`; a preview (`preview: true`, declined previews included) carries neither. `QuoteResponseSchema` is the matching union of the new `QuoteExecutableResponseSchema` and `QuotePreviewResponseSchema`. `getQuote` accepts an ID-less preview and still accepts a preview that carries IDs, which it drops. An executable quote missing either ID is refused. Narrow on `quote.preview` before reading the IDs.

## [0.2.1] - 2026-11-27

### Added

- `getQuoteSupportCode(result)` reads an optional support code from the original declined quote or thrown quote error. The metadata stays out of serialized responses and errors.
- Add `getIntentSupportCode(result)` for eligible failed execute results or errors and opted-in failed intent status results. Use the optional `supportCode` status request with an owner session. Support metadata stays out of serialized results and errors.

### Fixed

- Allow the integrator to configure a chain-specific ERC-3009 recipient list. The trade machine checks the origin-chain pin when ingesting the quote and again before approval. An override replaces the default for that chain and fails closed when empty. Permit2, amount and payout validation retain their existing checks.

## [0.2.0]

### Added

- Publish the provider-neutral `ramp/1` contract with canonical atomic amounts, JSON Schema, and conformance vectors.
- Export `rampClient` for validated commands and recovery, `rampDiscovery` for capability and offer discovery, `rampProvider` for trusted provider adapters, and `rampOperationStore` for operation snapshots, revision checks, and idempotency.

- Independently approved post-onramp routing through `createXochiRampLeg` and `RampClient.offerRoute`. Fresh route quotes require completed, released Peer delivery; expired or failed quotes remain recoverable partial success, while unknown execution permits reconciliation only. Route retry and skip never repeat Peer.

### Changed

- `RampClient` `check_status` on an `in_doubt` leg may now reconcile to `action_required` (the same submitted operation waiting on the user, e.g. a signaled but unpaid Peer intent). A `processing` leg still never regresses, and no reconciliation resubmits.

## [0.1.17] - 2026-11-18

### Fixed

- `getQuote` no longer caches a decline (`can_solve: false`, e.g. `insufficient_liquidity`). It answered every retry within the 15s TTL with the cached refusal, so the widget's Retry did nothing.

## [0.1.16] - 2026-11-15

### Added

- Circle EURC (6 decimals, EUR-referenced) token metadata on Ethereum (`0x1aBaEA1f7C830bD89Acc67eC4af516284b1bC33c`), Base (`0x60a3E35Cc302bFA44Cb288Bc5a4F316Fdb1adb42`) and Arc (`0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1`, listed after USDC), tagged EUR in `currencyOf`. Metadata only; the live capability routes still decide availability.
- Quote and execute contracts on the Canton corridor: `recipient_address` accepts a Canton party (`cantonParty`, the signer's `isCantonPartyId`, verbatim); `QuoteResponseSchema` and `ExecuteResponseSchema` declare `escrow` (`EscrowEnvelopeSchema`: `address`, `order_id`, `fill_deadline` decimal string or integer, other envelope keys passed through; `null` = escrow off) and `refundable_at` (unix seconds). A malformed envelope now fails the body.
- **Canton as a selectable destination** (#116). `SelectableChainId` and `ExtendedChainId` include Canton MainNet (`CantonChainId`, 253340876); it is never a valid source. `CHAIN_SHORT_NAMES` / `EXTENDED_CHAIN_NAMES` name it, `CANTON_COIN` (instrument id, 10 decimals) is its token metadata and `getTokenInfoForChain` resolves it verbatim. `getExplorerTxUrl(253340876, updateId)` links a Canton update id on ccview (`https://ccview.io/updates/<id>`); `getExplorerAddressUrl` has no Canton page and answers empty.
- `IntentState.escrow`: the latest status poll's `EscrowStatusData`, kept across polls that omit it; an attested `cantonUpdateId` is never dropped once seen.

### Changed

- `capabilityVmType` reads Canton MainNet as `cvm` when the matrix serves it as `cvm` (any other pairing of `cvm` and Canton refuses). `resolveRouteModel` offers Canton only as a destination, only when `chainEnabledForRole(253340876, "destination")` answers true, with Canton Coin as its only token and `public` as its only privacy mode. A caller whose `chainEnabledForRole` answers true for unknown chains must answer false for Canton until it has a party-recipient input.
- `QuoteRequest.toChainId`, `Context.toChainId` and `BuildQuoteRequestInput.toChainId` are `SelectableChainId`, which now includes Canton.

### Removed

- **BREAKING:** `DestinationChainId` (0.1.15); use `SelectableChainId`. `AddressableVmType`; use `VmType`.

## [0.1.15] - 2026-11-13

Requires `@xochi/signer` `^0.9.0` (was `^0.8.0`): the escrow binding and Canton helpers below are new in signer 0.9.0.

### Added

- **Escrow execute flow** (SPEC.md §5.2; needs `@xochi/signer` with `assertEscrowQuoteMatchesRequest`). `MachineConfig.escrows` (caller-pinned `RiddlerEscrow` per origin chain) and optional `openAuthSigners` make an escrow-bearing quote signable.
  - Ingest runs the escrow binding (`checkSignableQuote` returns the `VerifiedEscrowOrder`). The release floor is `escrowMinOut`: the signed `toAmount` less the request's slippage.
  - The pull may name only the pinned escrow. The execute carries both signatures, and the venue relays the open.
  - `getIntentStatus` adds `escrow` (`EscrowStatusData`, `decodeEscrowStatus`). `escrowProgress` reads it as `awaiting_open`, `awaiting_delivery`, `delivered`, `claimed`, `refundable`, `refunded`, `expired` or `unknown`.
  - `readEscrowLock` / `parseEscrowLock` read `locks(orderId)`; `escrowRefundableAt` and `escrowRefundCall` cover the permissionless refund; `RIDDLER_ESCROW_ABI` is exported.
- **Canton destinations in requests**: `DestinationChainId` (`SelectableChainId` plus `CantonChainId`), `isCantonDestinationChainId`, and the re-exported `CANTON_MAINNET_CHAIN_ID`, `CANTON_COIN_MAINNET` and `isCantonPartyId`. `validateSwapParams` accepts chain 253340876 with a party recipient, Canton Coin and public settlement. It refuses a party or instrument on any other chain, and names the gateway facade ids 31337 and 30337. `validateAddressForVm(_, "cvm")` validates a party id.
- README "Escrow" notes that a Canton recipient party needs a Canton Coin `TransferPreapproval` (`422 escrow_refused` `recipient_not_preapproved`; unreadable: `503 escrow_unavailable` `recipient_preapproval_unverified`).

### Changed

- A quote carrying an `escrow` envelope is no longer refused outright. It is refused when no escrow is pinned for its origin chain, or when it fails the binding. `QuoteRequest.toChainId`, `Context.toChainId` and `BuildQuoteRequestInput.toChainId` are now `DestinationChainId`.

## [0.1.14] - 2026-11-12

### Added

- PayPal USD (PYUSD, Paxos, 6 decimals) token metadata on Ethereum
  (`0x6c3ea9036406852006290770BEdFcAbA0e23A0e8`) and Arbitrum
  (`0x46850aD61C2B7d64d08c9C754F45254596696984`). Metadata only; the live
  capability routes still decide availability.
- Extract the widget-required MIT shared vocabulary: address maps, fee/tier
  helpers, aggregate-only referral schemas, agent event serialization, pending
  claim schema, and caller-supplied decline guidance.
- Own reusable capability validation, exact executable-route resolution,
  settlement eligibility and fail-closed trust flags in the public client.
  Launch gates and display metadata remain caller-supplied; fallback/stale
  capability snapshots never authorize execution.
- Keep token-amount formatting/parsing, address truncation, supported-token list
  formatting, popular-token ordering, offline token lists and fallback prices
  in the widget. Decline guidance without caller-supplied symbols no longer
  claims a static token set. Display fallbacks never authorize routes or
  excessive-slippage decisions. This is an extraction prerequisite, not
  publication approval; #98's producer and claim-chain prerequisites and
  separate registry approval remain gates.
- Add canonical snake_case `ramp/1` schemas and inferred TypeScript bindings,
  exact atomic-unit parsing, sanitized boundary validation, independently derived
  leg outcomes, revision/idempotency command preflight, and shared JSON conformance
  fixtures. In-doubt operations never permit execute-again. No provider executor,
  durable replay store, wallet signer or new bridge is included.
- Export packed JSON Schema/conformance artifacts for other runtimes. Add a
  separately pinned Peer compatibility example; package compatibility and a
  fail-closed readiness result do not establish live execution or publication.

### Fixed

- Preserve a Tron allocation key across identical amount/context retries and
  invalidate it immediately when canonical tag, refund, owner, chain, asset,
  settlement or amount changes. Stale authentication replies cannot allocate
  the edited trade.

- Optional `getAuthGeneration` prevents stale authenticated error responses from
  expiring a replacement session, including same-token logout/re-authentication.
  The widget supplies its local wallet-session generation; no credentials enter
  the client state machine.
- Keep recoverable failed legs nonterminal while preserving failed/partial-success
  outcomes. Permit only the failed leg's explicit recovery action; never repeat a
  completed sibling, reopen a refunded leg or execute an in-doubt operation again.
  Add canonical recovery, finality, stale-revision and replay conformance vectors.
- Snapshot bounded data descriptors at the `parseRamp` boundary; reject accessors
  without invoking them and contain throwing or revoked Proxies as `invalid_request`.
  Never log or retain escaped provider errors.
- Reject unknown keys in `ramp/1` intents and commands; provider data still drops
  bounded unknown fields. `parseRamp` now checks route assets and recipient against
  the intent, preview pay/receive/fee assets against the leg order, and CAIP-19
  `asset_id` chains. `approve` and `execute_route` require `quote_id`.
  `checkRampCommand` returns `invalid_command` / `invalid_receipt` instead of throwing.
  Schema patterns drop lookahead so RE2 validators accept them.

### Fixed

- Ignore late credential-expiry notifications after bearer replacement or a
  caller-supplied `getAuthGeneration` change, including same-token re-authentication.
- Preserve the host's origin-only bridged-USDC rule in executable route discovery,
  even when a reverse payout is advertised.

## [0.1.13] - 2026-11-09

### Fixed

- Preserve `errorCategory` on API and machine errors. Make `tag_resolution_unavailable` manual-retry only.
- Do not cache tag-derived addresses. Invalidate payable quotes after lookup failures or `tag_unresolved`, including silent refreshes.

## [0.1.12] - 2026-11-09

### Added

- Re-export `parseCapabilities`, the typed route model, `advertisedRoute`, `advertisedConversionPairs`, `ConversionPair`, `routeSupportsPrivacyMode`, and `stealthFactoryFor` from `@xochi/signer`. Hosts can consume authoritative exact `routes[]`, typed legacy conversion fallback, and advertised Stealth factories without a second SDK dependency; absent routes are `null`, while a present malformed value or empty list fails closed to no routes.
- Add public token metadata vocabulary: `TokenInfo`, the per-chain `TOKENS` registry and address/decimal lookups (including verified DAI metadata on Ethereum, Optimism, Arbitrum and Base, plus EURe on Ethereum), Tron-aware resolution, and case-sensitive dollar-stablecoin classification. Chain-aware lookup returns metadata only for a deployment registered on that exact chain; unknown metadata is never fabricated. Registry presence is metadata only and does not advertise a route.
- Add `effectiveStealthChains` for quote-time intersection of solver-advertised destinations and per-chain factories with the local trust anchor, and `trustedStealthChains` for historical scan/claim coverage. Missing or untrusted advertised factories fail closed.

### Changed

- `@xochi/signer` dependency range is `^0.8.0`, so the client resolves the passkey-recipient signer release without installing a second signer line.

## [0.1.11] - 2026-11-08

### Added

- **zk.money tag recipients**: `QuoteRequest.recipientTag` / `Context.recipientTag`, sent as `recipient_tag` (normalised: trimmed, one leading `@` dropped, lowercase; `validateSwapParams` refuses one outside `[a-z0-9-]{1,63}` or beside a `recipientAddress`). The Worker resolves `<tag>.zk.money` and binds the L1 address as the intent recipient; the quote echoes `recipientTag` and `recipientAddress` (`QuoteResponse.recipientTag`). A tag quote is accepted only when the echoed tag equals the one sent and `recipientAddress` is present; that bound address is then the expected intent recipient for the `@xochi/signer` check and the sign-time payout pin. Non-tag quotes are checked exactly as before. The tag is part of the trade key and the quote-cache key, and `IntentDestination.recipientTag` carries it for display.

### Changed

- `@xochi/signer` dependency range is `^0.7.0` (was `^0.6.0`). The client calls no XSP API. `viem` is `^2.57.7` (was `^2.21.0`).

## [0.1.10] - 2026-11-03

Additive: existing disclosure fields and exports are unchanged.

### Added

- **`SettlementDisclosure.label`**: the canonical `Public`, `Stealth` or `Shielded` settlement label, so hosts do not maintain presentation copies that can drift from the SDK's semantics.
- **`destinationDisclosure(destination)`**: derives that disclosure from an `IntentDestination`. A non-shielded Aztec destination is Stealth; only an Aztec destination with `shielded: true` is Shielded.

## [0.1.9] - 2026-11-02

Additive: no existing export changes.

### Added

- **`classifyFailure(error, errorCategory?)`**: a trade failure as a typed `Failure` (`kind`, the served detail worth showing, `retryable`), so a host words the failure without re-deriving which failures may be retried. A declined quote's `errorCategory` wins over its prose, then a `StructuredError`'s HTTP code, then the prose (the Worker's `classifyDecline` sentences and Riddler's raw reasons). `in_doubt` ("do not resubmit") and every final decline are `retryable: false`; an unrecognized `errorCategory` is `declined`. The rules are the xochi widget's, plus the pair-level decline (`pair_unsupported`, keeping the Worker's advice).
- **`isSettlementAvailable`, `settlementRefusalReason`, `settlementFallback`**: read a quote's `settlementOptions`, and decide when a failed stealth or shielded trade should offer Public. `settlementFallback` reads the failure through `classifyFailure`, so the two cannot disagree.

## [0.1.8] - 2026-10-31

### Added

- **Referral and promo codes on the quote request** (xochi#583, #584): `QuoteRequest.ref` / `QuoteRequest.promo`, sent to the Worker as `ref` / `promo` and part of the quote-cache key, so each pair of codes is its own quote. The key's fields are now JSON-encoded rather than joined with `:`, so a `:` inside a code cannot make two requests share a cached quote. The machine's `Context` takes optional `ref` / `promo`; `buildQuoteRequest` sends each trimmed and uppercased, drops only an empty one, and sends any other, malformed or not, so the Worker answers with its verdict. A code change is a trade change: it lets go of the held quote. `validateSwapParams` refuses a code over the Worker's 64-character bound.
- **The Worker's outcome for each code** on `QuoteResponse`: `promo` / `promoNote` (the `promo` sent priced the quote, or did not) and `referralNote` (the `ref` sent was not applied), mapped from the already-typed wire fields. `referral` is the referral the trade will credit, not a verdict on the `ref` sent: the wallet's existing referral binding wins over a submitted code, so to a session of the quoting wallet it can name another code, or one when no `ref` was sent.

### Fixed

- **Origin pull**: the machine now runs the solver pin (`validateSolverPin`) before it asks the integrator for the one-time approval (`ensureApproval`), so a pull the client would refuse to sign never gets an unlimited allowance. The approval covers the same anchor the pin uses, the quoted input (`quotedFromAmount`) before the served `fromAmount`. `validateSolverPin` also refuses a Permit2 pull whose domain names any contract but the canonical Permit2, reported as the existing `SolverPinField` `"pull_type"` (not an authorization kind the client signs); the union is unchanged. Quote ingest already refused both cases through `@xochi/signer`'s `assertIntentMatchesRequest` / `assertPullMatchesIntent`; this is defense in depth at the approval step.

## [0.1.7] - 2026-10-30

### Changed

- `@xochi/signer` dependency range is `^0.6.0` (was `^0.5.1`). The client calls no new signer API, and the signer types it re-exports (`MethodPin`, `PinnedPullRecipients`, `PreparedClaim`) are unchanged. Through `buildDepositAttestationMessage` and `recipientIsDestinationToken` it picks up 0.6.0's case-exact `to_token` / `recipient` handling for values that are not entirely `0x` + hex (Canton parties).

### Fixed

- **Stealth settlement**: an executable quote requested as stealth that carries no `claim_info` is now refused at quote ingest (`untrusted_factory`, "This private quote names no account factory to check") instead of passing as if it were public. `claimInfoError` takes the requested settlement as an optional third argument; without it, or for a public or shielded request, a missing `claim_info` still passes.

## [0.1.6] - 2026-10-29

### Fixed

- **Stealth settlement**: the canonical SimpleAccountFactory is now trusted on Base (8453) as well as Ethereum, matching the solver's advertised capabilities (xochi#683). The allowlist remains per-chain, so the same factory on an unlisted chain is still refused.

## [0.1.5] - 2026-10-29

### Fixed

- **Transport**: Permit2 `PermitWitnessTransferFrom` quotes now validate when their EIP-712 domain omits the optional `version` field. ERC-3009 and XochiIntent v3 versioned domains remain supported.

## [0.1.4] - 2026-10-29

### Changed

- Upgraded the schema runtime to Zod 4.6.7. The client, spec and reference suites pass against the same workspace client and schema version.

### Fixed

- **Machine**: status responses are applied only when their `intent_id` matches the active poll. A stale or misrouted terminal response for another intent can no longer complete or fail the current trade; the mismatch is ignored without advancing the poll, and a later matching response still applies.

## [0.1.3] - 2026-10-29

### Added

- Exported `NOT_SENT_SWEPT_ERROR` for hosts that need to identify the machine's expired-without-send Retry result.

### Changed

- **BREAKING: `IntentState.legsWithheld` is `boolean | null`** (was `boolean`): `null` means no status reply has established whether the current view is anonymous or owner-authorized. Migration: test `legsWithheld === true` before offering SIWE recovery; do not interpret `null` as an owner read.

### Fixed

- A live execute whose later status read returns `quoted` now enters the `not-sent` phase instead of remaining at "Still confirming". The first status read waits for the execute reply, so a pre-acceptance `quoted` row cannot produce that verdict. Status replies older than the latest answered attempt are ignored, preventing them from undoing a newer not-sent verdict.
- Returning to a visible tab restarts an exhausted in-flight status poll with a fresh budget. A live not-sent poll remains bounded by its original ceiling; only a resumed intent without a quote refills its budget on each `quoted` read.
- **Transport**: a valid server-directed `Retry-After` is honored up to the existing 600-second safety ceiling instead of being shortened to `retry.maxDelayMs`; the fallback exponential-backoff cap applies only when no valid integer delta-seconds interval is supplied (zero included). Pending quote deduplication now lasts for the whole request, including long server-directed retry waits.

## [0.1.2] - 2026-10-27

### Added

- Typed wire shapes and a zod decoder for Riddler's shielded terms preview (`POST /xochi/shielded/preview`, Riddler#1296): `ShieldedPreviewResponseSchema`, `ShieldedPreviewSchema`, `ShieldedFeeBreakdownSchema`, `ShieldedNetworkIdentitySchema`, `ShieldedCorridorSchema`, the `ShieldedPreviewRequestWire` / `ShieldedPreviewResponseWire` types and `decodeShieldedPreview(body)`, which also refuses a fee breakdown whose totals do not add up. Shapes only, with no transport method: the preview needs a `quote`-scoped Riddler credential (Worker proxy route: xochi#635). A test holds the schemas' members to the vendored `wire/openapi.json`.

### Fixed

- A wallet signature prompt can be cancelled immediately, and every prompt now times out after 90 seconds. A dismissed WalletConnect request previously left consumers in `signing` forever with no retry action; `CancelSignRequested` returns the unchanged quote to its confirm surface, timeout returns to retry or quote refresh as its expiry allows, and any late signature is ignored.

## [0.1.1] - 2026-10-26

### Added

- `feeBreakdownReconcilable(feeBreakdown)` lets a `getQuote` result reach `assertFeeBreakdownInvariants` (the README example threw).
- `LayeredFeeBreakdownSchema` declares the served optional `discount { source: "tier" | "promo", bps, amount }` (xochi#584). Shape-only: `assertFeeBreakdownInvariants` neither reads nor subtracts it, since `venue_fee`/`routing_fee` are already net of it.
- **Intent read capability** (xochi#563): `ExecuteResponse.readToken` (the served `read_token`, kept only for the executed intent; a malformed one is dropped and the execute still parses). `getIntent` / `getIntentStatus` take `{ readToken }` and send it as `X-Xochi-Read-Token`, pinned to the `baseUrl` origin. Rules: `IntentReadOptions`, README "Transport". New exports `READ_TOKEN_LENGTH`, `READ_TOKEN_PATTERN`, `READ_TOKEN_HEADER`, `IntentReadOptions`, `takeApiErrorReadToken`, `RedirectRefused`, `WithheldIntentRecord`, `mapIntentRead`, `ExecuteReply`, `withheldSettlementConfirmed`.
- A failed execute's `read_token` (served on a 502 when funds may have moved, or on a 2xx that fails validation) is handed out once through `takeApiErrorReadToken(error)`, never as a property of the error. `ApiError.message` is a capped, redacted excerpt of the error body instead of the raw body (README "Transport").
- `getIntentStatus` surfaces the anonymous-view markers as `legsWithheld` and `settlementConfirmed`; the machine shows a confirmed fill as delivered (`substatus: "filled"`) without changing `status` or `terminal` (when the marker counts: `withheldSettlementConfirmed`). `IntentState.legsWithheld` carries each poll's verdict so a host can offer wallet SIWE recovery.
- **Execute backpressure** (xochi#686): `ApiError.notAccepted` marks the Worker's not-accepted refusal, the only execute the machine resends; `execute` stays single-attempt. Pass it as `ErrorReport.notAccepted`: the machine shows the signing slot `{ kind: "busy", retryAt, resend, of }` and resends the identical `ExecuteRequest` from the `execute` timer within `MAX_EXECUTE_RESENDS` (3) and `EXECUTE_RESEND_MARGIN_SECS` (5 s, both in the `@xochi/shared` mirror) of the earliest deadline (`decideExecuteResend`, `executeDeadline`), else "not sent yet". `SignFlow.execute` (`ExecuteAttempt`) holds the request. Rules: README "Fund safety".
- **"Not sent yet", never Retry** (xochi#686): a not-accepted execute the machine stops resending, or the Worker's `200 { success: false, status: "quoted", reconciling: true }`, keeps the intent `executing` with `IntentState.notSent` (phase `not-sent`) and polls until the Worker ends it; `failed` with `not_executed`, or a 404 past `unexecutedFinishAt(quote)`, is Retry. New in the `@xochi/shared` mirror: `QUOTED_EXPIRY_GRACE_SECS` (60 s). Rules, including when not to offer Reset: README "Fund safety".
- **The poll outlasts the Worker's finish of a never-claimed intent** (xochi#686): in `executing` the poll ceiling runs at least until `unexecutedFinishAt(quote)` (the later of the quote's `expiry` and the signed `deadline`, plus `QUOTED_EXPIRY_GRACE_SECS`) and one more poll; a `quoted` read after an execute does not refill the poll budget (README "Fund safety").
- **After an execute, Retry only on the Worker's `not_executed`** (xochi#686): the `@xochi/shared` mirror gains `NOT_EXECUTED_SUBSTATUS` and an optional `substatus` on `ExecuteResponseSchema` and the stream frame (`IntentStatusFrameSchema`, `buildIntentStatusFrame`); `IntentRecord` / `WithheldIntentRecord` carry `substatus`. New: `IntentState.mayHaveMoved`, phase `may-have-moved`, `failureMayHaveMoved`, `ResumeRequested.substatus`, and `ApiError.inDoubt` (for the host's copy and logs; the machine does not read it). Rules: README "Fund safety" and "Transport".

### Changed

- **BREAKING: hosts must schedule the new `execute` timer and render the new `busy` signing slot** (`TimerName` gains `"execute"`, `SigningSlot` gains `{ kind: "busy"; retryAt; resend; of }`). An exhaustive switch over either union stops compiling until it handles the new member; a host that ignores the `execute` timer resends late (README "State machine"). Migration: schedule `execute` like the other timers (one-shot, `ms` from the effect) and render `busy` as a countdown to `retryAt` (phase `submitting`).
- **BREAKING: after an execute, a `failed` offers Retry only with `substatus: "not_executed"`.** Every other `failed` after an execute or a revealed deposit address ends in the terminal "may have moved" view (`IntentState.mayHaveMoved`, phase `may-have-moved`): no Retry, the poll stopped, only Reset leaves it. A resumed `failed` ends there too unless `ResumeRequested.substatus` is `not_executed`. Migration: render `may-have-moved` with Reset only and `not-sent` without Retry (suggested copy: README "Fund safety"), handle both in an exhaustive `SwapPhase` switch, and pass the `substatus` `getIntent` returns at resume.
- **`execute` is pinned to the `baseUrl` origin** (`redirect: "manual"`): a redirect, a foreign answer, or an answer naming no `url` is refused unread as `RedirectRefused` (README "Transport"). An injected `fetch` must return the response it fetched.
- **BREAKING: `getIntent` returns `IntentRecord | WithheldIntentRecord | null`** (was `IntentRecord | null`): a withheld read is the status-only `WithheldIntentRecord` (`legsWithheld: true`) instead of an `IntentRecord` with defaulted tokens, amounts and fees, its `status` decoded as a status poll decodes it (`fill_failed` reads `failed`; an unmodelled status reads `executing` with `unmapped: true`). Migration: narrow with `if (record && !record.legsWithheld)` before reading traded values.
- **BREAKING: `IntentRecord.fromAmount`, `toAmount`, `createdAt` and `updatedAt` are optional** (were `string`) and absent when the server does not serve them, never defaulted to `"0"` / `""`: a missing amount is not zero (SPEC.md §5.1). Code that assigns one to a `string` or calls a string method on it stops compiling. Migration: handle `undefined` (show the value as unknown, never as `0` or an empty date), e.g. `record.fromAmount ?? null`.
- **BREAKING: `ExecuteReplied` carries the execute response without its read token** (`result: Outcome<{ response: ExecuteReply }>`, where `ExecuteReply` is `ExecuteResponse` with `readToken?: never`), so no machine message, model, effect or replay log holds the bearer secret. Migration: `const { readToken, ...response } = await xochi.execute(request)`, keep `readToken` outside the machine, dispatch `{ type: "ExecuteReplied", flow, result: { ok: true, response } }`. Which replies are final or in doubt: README "Fund safety".
- **`QuoteReferralSchema` is a union** matching xochi#618: the named `{ code, name }` line (served only to a caller signed in as the quoting wallet) or the neutral `{ neutral: true, note: REFERRAL_NEUTRAL_NOTE }` line (a `ref` was applied, the caller is not the quoting wallet). New export `REFERRAL_NEUTRAL_NOTE`. Consumers that read `referral.code` must narrow on `"code" in referral` first.
- **Depends on the workspace `@xochi/signer`** (was the unpublished `@riddler/signer`).
- Takes `Promise.withResolvers` from `ES2024.Promise`.
- Packaging: npm provenance releases from `release.yml` (`client-v*` tag); tarball ships `CHANGELOG.md`; TS 6.
- `IntentRecordWire.aztec_note_hash` is `string | null` (optional), matching the Worker, which serves `null` unless the intent settled shielded; `mapIntentRecord` maps `null` to an absent `aztecNoteHash`.
- The `settlementType` description states served shielded behaviour: unavailable while `SHIELDED_SETTLEMENT_LIVE` is off, and when offered recipient-private only (amount, token, solver, timing and source activity public or inferable). `IntentRecordWire.aztec_note_hash` is documented as the Worker's intents-row field (not `/xochi/*`).

### Removed

- `QUOTE_CACHE_TTL_MS` / `TRADING.quoteCacheTtlMs` (30 s, the value the transport's 15 s default avoids).
- `ExecuteRequest.aztecProof` and the `aztec_proof` key of the `execute` body (unused; SPEC.md §3.2). The exported `ExecuteRequest` type stays; a caller passing `aztecProof` in an object literal gets a TypeScript excess-property error.

### Fixed

- Injected transport logging receives a projection of an `ApiError`, never the error object itself.
- **Machine**:
  - A new amount, trade/wallet context change, Reset or `ResumeRequested` drops in-flight quotes (a late reply overwrote the corrected quote; a Tron allocation waiting on sign-in re-quoted over the resumed deposit intent). Entering signing, awaiting-deposit or in-flight drops every quote in flight, and a reply arriving after quoting is logged and dropped.
  - `RefreshRequested` is ignored in those states, and `AllocateRequested` (resolving its ref `ok: false`) outside idle/pending/quoting/quoted; a refresh over the open wallet prompt could fail an executing swap that then never reached `completed`, and an allocation after a completed deposit could reopen it as `quoted` and reveal the settled address again. A failed allocation never reopens a trade as `quoted`. Leaving `executing` ends the sign ceremony, and a status update that moves `signing -> executing` abandons it (a pull approval and signature prompt fired for a swap already in flight).
  - A served `preview` that disagrees with the request is refused, any quote carrying `eip712` is signer-checked, and Confirm is gated on `canSignQuote`. A non-null `escrow` envelope (`QuoteResponse.escrow`) reaches the signer refusals.
  - A held quote cannot be signed, or its deposit address revealed, once the form's amount or trade (chains, tokens, settlement, trust score, slippage, recipient, refund, stealth keys, wallet) no longer matches its quote (`holdsCurrentQuote`; the signing slot reads `unavailable`). The trade key uses the quote request's normalisation, so an edit that leaves the request unchanged (`""` recipient, stealth keys under public settlement) keeps Confirm enabled. The origin-pull solver pin and approval amount use `quotedFromAmount`, not the live amount.
  - A visible stealth hold clears the held public quote; `view().settlement` shows the held quote's settlement (`IntentState.quotedSettlement`).
  - Confirm on a deposit route with under `DEPOSIT_MIN_WINDOW_SECONDS` of attested window left expires instead of revealing the address.
  - `StreamStatus` frames for another intent are ignored; "Sign 2 of 2" after expiry lands in `expired` instead of stranding in `signing`; clearing the amount ends a half-finished two-step ceremony.
- **Transport**: quote and execute bodies are validated against `QuoteResponseSchema` / `ExecuteResponseSchema` (undeclared top-level keys tolerated), so a malformed field is `Invalid response format`, not a raw `TypeError` or silent cast. The per-attempt timeout covers the body, so a stalled body no longer hangs `getIntentStatus` / `execute`; a timed-out or aborted request cancels its body even when an injected `fetch` ignores the signal, and unread non-ok bodies are cancelled. A reason phrase the `Response` constructor rejects (non-ASCII, control bytes) no longer throws out of the re-wrap.
