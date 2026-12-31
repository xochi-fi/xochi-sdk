# Changelog

All notable changes to `@xochi/widget-lib` are documented here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versions follow [SemVer](https://semver.org/).

## [Unreleased]

## [0.19.0] - 2026-12-31

### Added

- `PREFERENCE_CURRENCIES` gains `GBP`, and `currencyForCountry` answers it for the United Kingdom, Jersey, Guernsey and the Isle of Man, which showed USD. A saved or host-supplied currency still wins. A frame on an older version ignores a `xochi:preferences` message that carries GBP, so deploy the frame before a host sends it.

## [0.18.2] - 2026-12-25

### Fixed

- The Peer bridge keeps each captured row's `originalIndex` (its place in the payment app's history, hidden rows included) and `state`. Without them a Revolut payment below a hidden row (a card payment, a top-up) was proved by the wrong index, and Peer's attestation refused it.
- An extension error that names no request (`requestId: ""`, what PeerAuth sends when it cannot start a capture) now crosses as `errorMessage: "error"` instead of being dropped.
- A capture the host refuses reaches the frame's watchers as an error result at once. Not while an earlier capture of this frame is open (its watchers still wait on it), and not when only the frame's own wait ran out (a slow host may still open the extension).
- `PEER_CAPTURE_WINDOW_MS` and `PEER_ENROLL_CAPTURE_WINDOW_MS` are 15 minutes, the extension's own capture deadline: the buyer signs in to the payment app's website first, which often took longer than the old 2 minutes.

## [0.18.1] - 2026-12-23

### Added

- `ramp:terminal` may carry `outcome: "cancelled"`: the user cancelled the order (its `peer` stays `failed`). The bridge passes only that value, and only with `peer: "failed"`; any other `outcome` is stripped and the event still arrives. A host that ignores the field reads the event as before.

## [0.18.0] - 2026-12-21

### Added

- `DIAG_CODES` gains the Worker's item 533 stealth-claim refusals: `claim_unsupported`, `claim_record_invalid`, `claim_reverted`, `claim_not_indexed`, `claim_chain_unsupported` and `claim_unavailable`. Hosts that mirror `DIAG_CODES` (xochi `src/lib/analytics/failures.ts`) add them with this release.
- `DIAG_CODES` gains the item 535 full-balance and sweep refusals: `claim_payout_balance_short`, `claim_sweep_requires_claim`, `claim_sweep_below_minimum`, `claim_sweep_nothing_to_move` and `claim_sweep_unavailable`; hosts mirroring `DIAG_CODES` add them too.

## [0.17.1] - 2026-12-17

### Added

- Export the normalized Peer identity action and enrollment capture window used by the widget bridge.

## [0.17.0]

### Added

- Hosts can pass an optional `{ mobileMetaMask: true }` display hint to `updateProvider` for the current attachment. Older frames ignore it. The bridge clears the hint on account changes, disconnects and provider replacement.

## [0.16.0] - 2026-12-14

### Added

- `EmbedParams.presentation` is a typed per-frame opt-in to `"candidate-d"`. Unknown URL values are dropped and typed encoders refuse them; the parameter changes only presentation, never the API, Peer environment, wallet authority or frame policy.

## [0.15.0] - 2026-12-14

### Added

- EIP-5792 wallet batches over the host bridge: `wallet_getCapabilities`, `wallet_sendCalls` and `wallet_getCallsStatus` join the closed RPC allowlist. The frame can ask whether the connected wallet supports atomic calls, submit a batch and follow its status; the host still validates and forwards only the declared methods (#442).

## [0.14.1] - 2026-12-14

### Added

- `DIAG_CODES` gains `claim_op_refused`, the Worker's new stealth-claim refusal (422: the bundler refused the signed op before broadcasting it; the widget re-prepares a first `eip7702` op once on it, item 416). Hosts that mirror `DIAG_CODES` add it with this release.

## [0.14.0] - 2026-12-14

### Added

- Peer extension bridge (protocol v1, negotiated, opt-in per host): `createXochiWidget({ peerExtension: createPeerExtensionSdk() })` (or a loader of it, resolved on the frame's first call, so the SDK stays out of the page's bundle until Buy needs it) lends the top frame's Peer extension to a frame that accepts the host (`connectToHost({ acceptsPeerExtensionFrom })`, `HostConnection.peerExtension()` / `onPeerExtension`). Six calls cross (`PEER_EXTENSION_METHODS`) over `xochi:peer`; a capture's result arrives as `xochi:peer:metadata`, only for the platform the frame's `authenticate` opened and only within `PEER_CAPTURE_WINDOW_MS`. Both ends rebuild every value from checked fields (`peer.ts`); seller credential captures and extension error text never cross. The host waits up to `PEER_INIT_WAIT_MS` for a late `peer#initialized` before reading state. A host without the option, and a frame that does not acknowledge it, behave exactly as before. README "Peer extension bridge", "Security model".
- Reader preferences (`preferences.ts`): `PREFERENCE_COUNTRIES` (ISO 3166-1 minus the Terms section 9 jurisdictions and the seven territories with no permanent population), `PREFERENCE_LOCALES` (18 choices, one `zh` whose script `resolveLocale` picks from the reader's browser languages), `PREFERENCE_CURRENCIES` (`USD`, `EUR`, `CHF`), and browser-only detection (`detectPreferences`, `resolvePreferences`: `navigator.languages`, `Intl` locale, time zone; no network). `preferencesBadge` is the currency alone: language is detected for `<html lang>` but not offered until translations exist. `locale` and `country` frame parameters. `XochiWidget.updatePreferences` sends the additive `xochi:preferences` message on protocol v1; frames read `HostConnection.preferences()` / `onPreferences()`. README "Preferences".

## [0.13.0] - 2026-12-13

### Added

- `viewport: { room: true }` and `viewportRoom` (protocol v1, negotiated, opt-in per host): only a host that passes `room: true` offers it, and a frame that opts in (`connectToHost({ viewportRoom: true })`) and acknowledges it receives `room` on each `xochi:viewport` (`onViewport`: `ViewportInsets`): the visible space the page leaves empty below its own content under the iframe (through a shadow root to its host) and above any fixed or sticky bar, banner or launcher the host pins at its viewport's foot that hit testing finds, measured again on scroll, resize and changes to `<body>`. Room is best effort: README "Overlay viewport" lists what it cannot see (`pointer-events: none` bars, closed shadow roots, bars above the probed band or between probes, tall fixed panels, bars shown by a style change, content added while an overlay is open), and opting in is the host's call. A host without the opt-in, and any frame that does not acknowledge it, behave exactly as before; an acknowledgement from a frame the host did not offer it to is a protocol mismatch. README "Overlay viewport", and "Security model" for what `room` tells the frame.

### Changed

- README "Ground": with `@xochi/widget` after 0.10.0, an open picker or dialog paints only its own panel (the card under it hidden), not a column of the frame's ground.

## [0.12.0] - 2026-12-12

### Added

- `ground` frame parameter (`EMBED_GROUNDS`: `"frame"`, the default, or `"host"`). With `ground: "host"` the frame paints only the widget and the host page shows around it; opt in only when your page behind the iframe suits the widget's theme, since the tab labels sit on it. `createXochiWidget` then sets the iframe's `color-scheme` to `normal`, which the frame matches in every theme, so no host CSS is needed and `updateTheme` never flashes an opaque canvas. It also keeps the iframe `visibility: hidden` from each load until the frame is ready (shown as it is on a failure), so no paint of the frame's own ground reaches the host, even when the frame marks its document after its first paint. It lifts only the veil it set: a `visibility` the host sets on the iframe is never removed. A host framing `embedUrl` itself must set `color-scheme: normal` on its iframe. README "Ground".

## [0.11.1] - 2026-12-11

### Added

- Negotiate optional host-run Canton wallet connection on protocol v1. A host with `cantonRecipients` and `onCantonConnect` advertises `cantonConnect`; a first-party frame acknowledges it and sends `xochi:canton-connect`, answered by `xochi:rpc:result` with a `CantonConnectResult`. On `connected` the host shares the verified party before answering. Frames that do not acknowledge it are unaffected.

## [0.11.0] - 2026-12-11

### Added

- Opt-in `viewport` option for `createXochiWidget`: the host reports the iframe's visible vertical insets (`xochi:viewport`, protocol v1, below an optional sticky `header`) on scroll and resize, and the frame reads them with `HostConnection.onViewport`. The iframe keeps its reported content height; older frames ignore the message.

## [0.10.0] - 2026-12-08

### Added

- Report the final wallet authorization of a quoted swap as `trade:signed` on protocol v1, with the same opaque `tradeRef` as its other lifecycle events.

## [0.9.0] - 2026-12-03

### Added

- Negotiate optional live navigation on protocol v1. Hosts can use `onNavigationChange` and `updateNavigation` to synchronize history with a compatible frame.

## [0.8.2] - 2026-12-02

### Added

- Hosts can set `receive: true` to forward `receive=1` in the iframe URL.

## [0.8.1] - 2026-12-02

### Added

- Expose `trade:started` and `trade:quoted` through the v1 widget bridge. Both events carry the same opaque trade reference as the execution and settlement events.

### Fixed

- Send the provider acknowledgement and queued lifecycle events before notifying handshake observers. Queue lifecycle events emitted from capability predicates until that acknowledgement.

## [0.8.0] - 2026-11-30

Runtime-additive on protocol v1. Custom TypeScript implementations of `HostConnection` must add `failureEvents`; exhaustive `XochiWidgetEvent` switches must handle `diag:failure`. Older frames ignore the new option; older hosts never ask for the event.

### Added

- Hosts can opt into `diag:failure` events with `failureEvents: true`: coded reports of where a flow failed or stalled (`kind`, `flow`, `stage`, `code`, an optional supported `chainId`, and on swap or deposit an optional USD range index `amountBucket` into `DIAG_AMOUNT_BUCKETS`: `lt10`, `10_100`, `100_1k`, `1k_10k`, `gt10k`). A code whose outcome is public on-chain (`DIAG_ONCHAIN_CODES`: reverted, refunded, in doubt, ...) carries neither a chain nor a range. Every field comes from a closed vocabulary (`DIAG_STAGES`, `DIAG_CODES`, `DIAG_CHAIN_IDS`, `DIAG_AMOUNT_BUCKETS`) and both ends rebuild the event from it, refusing any other value or field. The frame posts them only to a host that asked and that its new `acceptsFailureEventsFrom` option accepts (none when absent), never queues them before the handshake, and the host drops them without the option.

## [0.7.0] - 2026-11-30

Runtime-additive on protocol v1. Custom TypeScript implementations of `XochiWidget` and `HostConnection` must implement the new Canton recipient methods. Exhaustive message switches must handle `xochi:canton-party` and `xochi:canton-verify`.

### Added

- Hosts can opt into Canton recipient sharing with `cantonRecipients: true`. First-party frames acknowledge support in the provider handshake, and hosts can read the negotiated capability in the ready status.
- A host can share a verified MainNet party through `updateCantonParty`. The frame binds the party to a handshake epoch and authority generation, clears it on revocation or teardown, and can request fresh verification before submitting a trade. The bridge checks that the verification reply still belongs to the same authority.

## [0.6.0] - 2026-11-20

Runtime-additive on protocol v1. Custom TypeScript implementations of `HostConnection` must add `hostProtocol` and `onHostProtocol`; exhaustive `XochiWidgetEvent` switches must handle the four `ramp:*` names. Deploy a frame that understands the new URL fields before hosts rely on them; older frames ignore them.

### Added

- Tab and Trade mode embed params: `initialTab` (`WIDGET_TABS`: `trade | send | activity | claims`), `initialMode` (`TRADE_MODES`: `swap | onramp | offramp`), `fiatCurrency` (three uppercase letters), and the narrowing lists `tabs`, `modes`, `sendDestinations` (`SEND_DESTINATIONS`: `address | stealth`) and `rampProviders` (`peer`). Lists only hide surfaces, never grant availability; an explicit empty list hides every entry. URL parsing drops unknown defaults and list entries (including legacy `payment_app`) and deduplicates; encoding rejects unknown values, duplicates and oversized lists.
- `createXochiRampWidget(container, { direction })` opens Trade in Buy (`onramp`, default) or Cash out (`offramp`).
- Ramp lifecycle events on the existing `xochi:event` channel: `ramp:started`, `ramp:status`, `ramp:terminal`, `ramp:recovery-required`. Both bridge ends rebuild only the validated public fields; invalid events are refused by the frame and ignored by the host. `rampRef` is minted by `mintRampRef` (`RAMP_REF_PATTERN`), opaque and non-authorizing. Exported `RAMP_LEG_STATES`, `RAMP_RECOVERY_CODES` and the `RampWidgetEvent`, `RampDirection`, `RampLegState`, `RampLegName` types.
- `HostConnection.hostProtocol()` reports which protocol the pinned host speaks: `"pending"` before a well-formed `xochi:provider` pins the origin, `"legacy"` for a host that sends no `protocolVersion`, `"current"` for `WIDGET_PROTOCOL_VERSION`. `onHostProtocol(listener)` observes the change and returns an unsubscribe; destroy removes the listeners. The frame app uses it to refuse ramp execution until a current host is pinned. No protocol version bump.

## [0.5.0] - 2026-11-10

Runtime-additive on protocol v1. Custom TypeScript implementations must add `XochiWidget.updateTheme`, `HostConnection.theme` and `HostConnection.onTheme`; exhaustive `HostMessage` switches must handle `xochi:theme`.

### Added

- `widget.updateTheme(theme: EmbedTheme)` changes the frame's theme without navigation, wallet/provider handshake changes, trade state loss, or invalidating pending wallet requests. Calls before readiness coalesce to the latest value, replayed after every accepted ownership acknowledgement.
- `HostConnection.theme()` returns the runtime theme, initially `null`; `onTheme(listener)` observes changed values and returns an unsubscribe. The frame accepts only exact `xochi:theme` messages with an `EMBED_THEMES` value from its pinned parent origin after the provider handshake, under the existing JSON size cap. Destroy removes theme listeners.

### Changed

- Actual `updateParams` navigation resets any runtime theme override to the new URL's explicit theme or its default when omitted. Identically encoded params preserve the current override. URL themes still paint before the runtime bridge is ready.
- Deploy the updated frame app and its theme subscription before hosts rely on runtime updates. New frames remain compatible with old hosts; old frames ignore the additive message and keep their URL theme. No protocol version bump.

## [0.4.0] - 2026-11-09

Runtime-additive: widget-owned wallet UI remains the default and existing RPC methods remain unchanged. TypeScript consumers that implement `HostConnection` must add `walletUi`, `onWalletUi` and `requestConnect`; exhaustive `FrameMessage` switches must handle `xochi:connect:request`, versioned `xochi:ready`, and `xochi:provider:ack`. `XochiWidget` implementations must add the bounded readiness status behavior described below.

### Added

- Hosts can set `walletUi: "host"` with an `onConnectRequest` callback to own the persistent wallet and account UI. The callback is required synchronously in hosted mode, and connect requests are accepted only from the configured widget origin and iframe source.
- The provider handshake carries wallet UI ownership. `HostConnection.walletUi()` exposes it, `onWalletUi()` observes changes independently of wallet availability, and `requestConnect()` asks the host to open its wallet UI through the new `xochi:connect:request` message. At most one request waits for origin pinning; widget-owned and malformed requests are ignored.
- Protocol v1 requires a frame to acknowledge the applied wallet ownership before a host-owned iframe becomes visible or may use host RPC. `onStatusChange` reports `loading`, `ready`, and bounded protocol, ownership, load, or timeout failures; `WIDGET_READY_TIMEOUT_MS` is 10 seconds. Older host-owned frames fail visibly instead of hanging or rendering a second wallet UI. New frames remain compatible with older hosts.
- Exported the `WalletUi` type.

### Changed

- Every iframe load or fresh `xochi:ready` starts a bounded handshake, hides host-owned UI, and invalidates responses for the prior frame document. Provider acknowledgements echo a host-generated handshake id, so a stale document cannot satisfy a later load.
- Replacing one attached provider with another emits a detach/attach transition, invalidates requests pending on the prior wallet authority, and allows auto-connect to run against the replacement.
- The frame posts its ownership acknowledgement before availability or wallet-ownership listeners can issue bridge requests.

## [0.3.1] - 2026-11-01

Additive: `createXochiWidget` and every existing export behave as before.

### Added

- `connectToHost`, the frame's end of the bridge, so this package owns both ends of the protocol and tests them against each other. It returns the host wallet as an EIP-1193 `provider`, `available` / `onAvailability`, `autoConnect` / `onAutoConnect`, `resize`, `emit` and `destroy`, or `null` in a window nobody framed. It puts on the wire, byte for byte, what the Xochi widget's own frame sent, held by a test against messages recorded from it. Its origin and source checks match the widget's; it also never pins the opaque `"null"` origin, accepts an optional `hostOrigin` to pin that origin only, and applies `ALLOWED_RPC_METHODS`, `MAX_PENDING_RPC`, `MAX_MESSAGE_LENGTH` and `MAX_ERROR_MESSAGE_LENGTH` itself, refusing with the host's own codes and messages before posting anything.
- `HostRpcError` (the provider's rejection), `mintTradeRef` (a fresh `TRADE_REF_PATTERN` reference) and the types `HostConnection`, `HostConnectionOptions` and `HostProvider`.

## [0.3.0] - 2026-10-31

Additive: a URL of route keys alone is written and read exactly as before.

### Added

- The widget frame's own embed keys join the route keys in `EMBED_PARAM`, `EmbedParams`, `parseEmbedParams`, `encodeEmbedParams`, `embedUrl` and `createXochiWidget`'s `params`, so this package is their one definition: `theme`, `layout`, `howItWorks`, `height`, `lock` (field `locks`), `fromChains`, `toChains`, `sellTokens`, `buyTokens`, `ref` and `promo`. They are written after the route keys, in that order. `parseEmbedParams` drops a malformed value, and `encodeEmbedParams` throws a `TypeError` naming the field. Rules: README "Frame parameters".
- New exports: `EMBED_THEMES` / `EmbedTheme`, `EMBED_LAYOUTS` / `EmbedLayout`, `EMBED_LOCKS` / `EmbedLock`, `EMBED_ALLOW_FIELDS` / `EmbedAllowField`, `EMBED_HEIGHT` (480 to 1600 px), `MAX_EMBED_LIST` (32), `EMBED_CODE_PATTERN` (the pattern of `@xochi/client`'s `REFERRAL_CODE_REGEX` and `PROMO_CODE_REGEX`, held equal by a test), `normalizeEmbedCode` and `parseEmbedHeight`.
- `createXochiWidget` mounts the iframe at `params.height` when one is set, and `updateParams` resizes it to a new one, because a fixed-height frame lays out at its iframe's height.

## [0.2.0] - 2026-10-31

### Changed

- **Breaking:** `trade:submitted`, `trade:completed` and `trade:failed` carry `tradeRef` instead of `intentId`: an opaque reference the frame mints per trade (`tr_` + 32 lowercase hex), the same on every event of that trade and meaningless to the Worker API, so the events do not hand the host page the intent id. A host that supplies `provider` still sees the full signed `XochiIntent`, `intentId` included, when the frame asks that wallet to sign it (`eth_signTypedData_v4`); only a wallet the frame owns keeps the intent id from the host. `trade:failed` always has a `tradeRef`; it is not nullable. Events without a `tradeRef` matching the new exported `TRADE_REF_PATTERN`, an `intentId`-only event included, are dropped. Migration: read `tradeRef` where you read `intentId`. Upgrade host and frame together: a 0.2.0 host drops a 0.1.x frame's events and a 0.1.x host drops a 0.2.0 frame's events, both silently.

## [0.1.1] - 2026-10-25

### Changed

- Takes `Promise.withResolvers` from `ES2024.Promise`; `engines.node` is `>=22`.
- Packaging: npm provenance releases from `release.yml` (`widget-lib-v*` tag); tarball ships `CHANGELOG.md`; TS 6.

### Fixed

- Provider events reach the frame only after it connects in the current load (`autoConnect`, or its own `eth_requestAccounts` / `eth_accounts` returned accounts).
- `MAX_PENDING_RPC` counts wallet requests until they settle, across frame reloads; there is no per-request deadline, so a never-settled request holds its slot.
- A wallet rejection with a hostile error object (throwing getter, revoked Proxy) is answered `-32603 Internal error` instead of leaving the frame without a reply and the slot held.
