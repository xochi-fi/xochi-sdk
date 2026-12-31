# @xochi/widget-lib

[![npm](https://img.shields.io/npm/v/@xochi/widget-lib)](https://www.npmjs.com/package/@xochi/widget-lib)

Embeds the Xochi swap widget in an iframe with an EIP-1193 wallet bridge, auto-resize and lifecycle events, and implements the frame's end of that bridge. No runtime deps; ESM + CommonJS with types.

> **Embedding is origin-allowlisted.** Production currently allows `https://xochi.fi`; other host origins must be approved before their frames will load.

## Install

```bash
npm install @xochi/widget-lib
```

## Usage

```ts
import { createXochiWidget } from "@xochi/widget-lib";

const widget = createXochiWidget(document.getElementById("xochi")!, {
  params: { fromChainId: 1, toChainId: 8453, sellSymbol: "USDT", buySymbol: "USDC", amount: "250" },
  provider: window.ethereum, // any EIP-1193 provider; omit for none
  autoConnect: false, // default: connect only on the user's click
  walletUi: "host",
  onConnectRequest: () => openWalletModal(),
  onStatusChange: (status) => {
    if (status.state === "error") showWidgetError(status.message);
  },
  // origin: "https://widget.xochi.fi" (default)
  listeners: {
    "trade:signed": ({ tradeRef }) => console.log("signed", tradeRef),
    "trade:submitted": ({ tradeRef }) => console.log("submitted", tradeRef),
    "trade:completed": ({ tradeRef }) => console.log("settled", tradeRef),
    "trade:failed": ({ tradeRef, error }) => console.warn("failed", tradeRef, error),
    // Only with `failureEvents: true` (off by default).
    "diag:failure": ({ kind, flow, stage, code }) => count(`${kind}:${flow}.${stage}:${code}`),
  },
  failureEvents: true,
});

widget.updateTheme("contrast"); // no reload; wallet and trade state stay intact
widget.updateParams({ sellSymbol: "USDC" }); // reloads the frame
widget.updateProvider(otherProvider); // or null
widget.destroy();
```

`walletUi` defaults to `"widget"`, which preserves the standalone widget's wallet and account controls. Set it to `"host"` only when the surrounding page owns that UI; hosted mode requires `onConnectRequest` and throws synchronously without it. A host-owned iframe stays hidden until the frame acknowledges protocol v1 and the requested ownership. Every iframe load or fresh `xochi:ready` starts a new bounded handshake and hides hosted UI again. `onStatusChange` reports `loading`, `ready`, or a bounded error after `WIDGET_READY_TIMEOUT_MS` (10 seconds), so a host can offer retry instead of leaving a blank frame. The iframe calls `onConnectRequest` when a disconnected trade needs the host to connect a wallet. `updateProvider` attaches or replaces the provider without recreating the iframe; replacement emits a detach/attach transition and invalidates requests still pending on the prior wallet.

### Swap lifecycle

`trade:signed` fires once for a quoted swap after its final wallet signature is accepted by the frame, before the execute request. It carries only `tradeRef`. A pull route fires after the pull signature, including wallets that require a separate confirmation for that prompt. `trade:submitted` still reports API acceptance, which can arrive later or never arrive.

The event uses the existing protocol v1 handshake. Older hosts ignore it and continue receiving the other trade events. New hosts receive it only from frames that implement it. Exhaustive TypeScript switches over `XochiWidgetEvent` can handle the added case.

### Frame parameters

`params` sets what the frame opens on; `{}` opens it on its own defaults. `encodeEmbedParams` writes them as `embedUrl` and `createXochiWidget` do, and `parseEmbedParams` reads them back.

| Field                     | Query key    | Value                                                                                           | Unset                     |
| ------------------------- | ------------ | ----------------------------------------------------------------------------------------------- | ------------------------- |
| `fromChainId`             | `fromChain`  | chain id, a positive integer of at most 12 digits                                               | the frame's default route |
| `toChainId`               | `toChain`    | chain id                                                                                        | the frame's default route |
| `sellSymbol`              | `sell`       | token symbol, 1-16 letters or digits, any case                                                  | the frame's default route |
| `buySymbol`               | `buy`        | token symbol                                                                                    | the frame's default route |
| `amount`                  | `amount`     | plain decimal string, in `sell`                                                                 | none                      |
| `settlement`              | `settlement` | `"public"` or `"stealth"`                                                                       | `"public"`                |
| `theme`                   | `theme`      | `EMBED_THEMES`: `"auto"` (follows the OS), `"light"`, `"dim"`, `"contrast"`                     | `"auto"`                  |
| `ground`                  | `ground`     | `EMBED_GROUNDS`: `"frame"`, or `"host"` to show the host page around the card (see Ground)      | `"frame"`                 |
| `presentation`            | same         | `EMBED_PRESENTATIONS`: `"candidate-d"`; opt in only a reviewed host surface                     | deployment default        |
| `layout`                  | `layout`     | `EMBED_LAYOUTS`: `"full"`, or `"swap"` for the swap card without its tab row                    | `"full"`                  |
| `howItWorks`              | `howItWorks` | boolean, written `1` or `0`; `false` hides the How it works disclosure                          | shown                     |
| `height`                  | `height`     | whole pixels within `EMBED_HEIGHT` (480 to 1600); the frame scrolls inside it                   | grows to its content      |
| `locks`                   | `lock`       | `EMBED_LOCKS` the user cannot change: `"fromChain"`, `"sell"`, `"amount"`, `"toChain"`, `"buy"` | none                      |
| `fromChains`, `toChains`  | same         | chain ids each leg may use                                                                      | any the frame offers      |
| `sellTokens`, `buyTokens` | same         | token symbols each leg may use                                                                  | any the frame offers      |
| `ref`, `promo`            | same         | referral and promo codes, uppercase, `EMBED_CODE_PATTERN`                                       | none                      |

With `initialTab: "send"`, set `receive: true` to open Receive. The iframe URL
writes this as `initialTab=send&receive=1`.

- The route, amount and settlement are defaults the user can change, unless `locks` names them, and only within the allow-lists. The frame checks each against what it can serve and ignores, silently, any value it cannot. Locking `amount` locks `fromChain` and `sell` too, since the amount is in them.
- `locks` and the four allow-lists are lists of 1 to `MAX_EMBED_LIST` (32) entries, none repeated (symbols compare in any case). The frame ignores a list it cannot read whole. `locks` is written in `EMBED_LOCKS` order, and lists are written with plain commas. Locks and allow-lists are conveniences, not policy: a user who edits the URL is not bound by them.
- With `height`, `createXochiWidget` mounts the iframe at that height, and the frame lays out at it.
- `presentation` changes only this frame's visual composition. It does not select an API, Peer environment, wallet authority or origin policy. Omit it on standalone surfaces that retain the deployment default.
- `ref` and `promo` go with every quote and the server decides. A code the server cannot use still prices, as if absent. `normalizeEmbedCode` turns a typed code into its stored form, or `null`. `EMBED_CODE_PATTERN` is the pattern of `@xochi/client`'s `REFERRAL_CODE_REGEX` and `PROMO_CODE_REGEX`; this package's tests hold them equal.
- `encodeEmbedParams`, `embedUrl` and `createXochiWidget` throw a `TypeError` naming the field for a value the frame would ignore, and for an unknown key; `createXochiWidget` also throws one for a non-https origin (except localhost). `parseEmbedParams` never throws: it drops what is malformed. Keys are written route first, in table order.

### Ground

By default (`ground: "frame"`) the frame paints its own opaque ground across the whole iframe, so the widget reads on any host page. Pass `ground: "host"` to make everything outside the widget transparent: the card, its tab row and its pickers paint, and your page shows around them.

- **Opt in only when the page behind the iframe suits the widget's theme.** The card and every picker keep an opaque ground in any theme, but the text outside the card (the tab labels, the account chip) sits on your page. Use a dark page with `dim` or `contrast` and a light page with `light`. With `auto`, follow the OS in your page as well (`prefers-color-scheme`).
- `createXochiWidget` sets the iframe's `color-scheme` to `normal` while `ground` is `"host"`, which the frame's document matches in every theme. Without that match a browser paints an opaque canvas behind the frame. Do not override it. A host that frames `embedUrl(...)` without `createXochiWidget` must set `color-scheme: normal` on its `<iframe>` itself. Without it, on a page that declares `color-scheme: dark`, the whole frame paints white:

  ```css
  iframe.xochi-widget {
    color-scheme: normal;
  }
  ```

  Such a host also misses the first-paint guard below, so its frame may show its own ground for a moment while it loads.

- `updateTheme` needs nothing more: the iframe's `color-scheme` does not change with the theme, so switching never flashes.
- While a picker or dialog is open only its own opaque panel paints (the card under it is hidden), so the frame never shows as a rectangle around it.
- The frame applies the ground from the URL when its entry runs `applyInitialWidgetTheme` (`@xochi/widget`), which may come after its stylesheet has painted once. So with `ground: "host"`, `createXochiWidget` keeps the iframe `visibility: hidden` (laid out, so your page does not move) from each load until the frame is ready, and shows it as it is if it never gets ready. No paint of the frame's own ground ever reaches your page. Since the frame's own loading state is invisible too, render yours in that space from `onStatusChange`: a quiet loading line while `loading`, and the message with a retry on `error` (the configurator's preview does both). Only the veil is lifted: a `visibility` you set on the iframe yourself is left alone, with or without the opt-in. A document opened outside a frame always keeps its own ground.

### Overlay viewport

Pass `viewport: {}` to report the visible vertical portion of the iframe to the widget during the host's scroll and resize. If a sticky header can cover the iframe, pass that element as `viewport: { header }`. The Candidate D token and network picker uses these bounds for its overlay so its result list can scroll within the visible area. The iframe keeps its reported content height. Older frames ignore the message, and hosts that omit the option retain the iframe-relative overlay.

Room is opt-in per host: `viewport: { room: true }` (with `header` as before). Only then does the host offer `viewportRoom`; a frame that acknowledges it (`connectToHost({ viewportRoom: true })`) receives `room`, the visible space the page leaves empty below its content under the iframe, in px, with each `xochi:viewport` (`onViewport` gives `{ top, bottom, room }`). The Xochi widget then grows the frame into that space while its Trust picker needs it, instead of scrolling the picker over empty page. Without the opt-in nothing changes: no offer, no `room`, no extra observers, and the frame stays its reported height. A frame that does not acknowledge it never receives `room`, so older frames are unaffected; a frame that claims it from a host that did not offer it fails the handshake.

Room is best effort. Opting in is the host's call, for a page whose foot you have checked. How it is measured:

- Below the page's own content under the iframe: the host walks up from the iframe (through a shadow root to its host element) and counts each in-flow sibling below it and each ancestor's bottom padding and border. Space a layout only stretches to fill (`min-height: 100vh`, an `auto` margin) counts as content, so such a page reports less room or none. A page that already scrolls reports none, and so does a page with more than 500 siblings to read under the frame.
- Above what the host pins at its viewport's foot: hit testing every 32 px across the frame's columns, on the bottom row and in a band up to 80 px above it, finds any `position: fixed` or `sticky` element in the viewport's lower half (a bottom nav, a floating bar, a launcher, a cookie banner, also inside an open shadow root) and lowers the bottom to that element's top.
- Again on every scroll and resize, and, while room is negotiated, on any change in `<body>`'s size or its children (a `ResizeObserver` and a `MutationObserver`), so content or a banner added while nothing is open is counted.

What it cannot see, so a host with one of these should not opt in, or should keep it out of the frame's columns:

- an element hit testing skips (`pointer-events: none`);
- a bar inside a closed shadow root, or more than four open shadow roots deep;
- a bar or launcher entirely higher than 80 px above the viewport's bottom edge, or narrower than 32 px between two probes;
- a tall fixed panel whose top is in the viewport's upper half (an open chat panel): ignored on purpose, so a full-page fixed background never removes the room; such a panel covers the frame anyway;
- a fixed element shown by a style or class change on an existing element, or added deeper than `<body>`'s own children (the `MutationObserver` watches those only, not the whole page), until the next scroll, resize or `<body>` change;
- content the host adds while the overlay is open: a frame that has grown keeps that height until its overlay closes, so such a page can scroll until then.

### Runtime themes

Use `params.theme` for the initial paint and `widget.updateTheme(theme)` for subsequent changes. Both accept `EmbedTheme`: `"auto"`, `"light"`, `"dim"` or `"contrast"`. Invalid runtime values throw a `TypeError`. For a host with `dim` / `dark` / `light` themes, map them to `dim` / `contrast` / `light`.

`updateTheme` sends `xochi:theme` only after the frame's ownership acknowledgement. Before readiness, calls coalesce to the latest value; that value is replayed after each accepted load/ready handshake. Theme updates never change the iframe URL, reload its document, replace the wallet, restart the provider handshake, or invalidate a pending wallet request.

`updateParams` is still route navigation: changed encoded params reload the frame and reset the runtime override to the new `params.theme`, or the URL default (`"auto"`) when omitted. Identically encoded params are a true no-op and preserve the runtime override. A theme-only host preference change should therefore call `updateTheme`, not `updateParams`.

The frame app must apply `host.theme()` / `host.onTheme()` to its existing theme state, with the runtime value taking precedence over URL params. `theme()` is `null` until a valid theme message arrives; use the parsed URL theme in the meantime. `onTheme` reports changed values only and returns an unsubscribe; `destroy` removes its observers.

**Compatibility and rollout:** deploy the frame app using this SDK and its runtime theme subscription before updating hosts to rely on `updateTheme`. This is an additive message on protocol v1, not a version bump: older hosts still work with newer frames; older frames ignore runtime themes and retain URL behavior, so readiness alone does not prove runtime theme support. Custom TypeScript implementations must add `XochiWidget.updateTheme`, `HostConnection.theme` and `HostConnection.onTheme`; exhaustive `HostMessage` switches must handle `xochi:theme`.

### Preferences

A host with its own country, language and currency picker passes them to the frame so both show the same choice. Seed the URL with `params.country` and `params.locale`, then call `widget.updatePreferences({ country, locale, currency })` with the first choice and on every change. `params.fiatCurrency` sets the first paint's currency too and prevents Cash out from switching to USD automatically. For Cash out to use the host’s display currency initially, omit `fiatCurrency` and send `updatePreferences`. Cash out can then switch to USD and ignores display changes after an amount or app is chosen. Values come from `PREFERENCE_COUNTRIES`, `PREFERENCE_LOCALES` and `PREFERENCE_CURRENCIES`; anything else throws a `TypeError`. Send `locale: "zh"` for Chinese: the frame picks Simplified or Traditional from the reader's own browser languages (`resolveLocale`).

`updatePreferences` sends `xochi:preferences` after the ownership acknowledgement, coalesces before it, and replays the latest value after every handshake, including the reloads `updateParams` causes. It never reloads the frame. A framed widget that receives preferences (or the URL keys) follows them and shows no picker of its own; opened directly, it shows its own.

`detectPreferences` and `resolvePreferences` recommend defaults from `navigator.languages`, the `Intl` locale and the time zone only. They make no network request. Explicit choices win field by field.

The frame app reads `host.preferences()` / `host.onPreferences()`. Older frames ignore the message.

### Runtime navigation

Pass `onNavigationChange` to opt in to live navigation. The callback receives distinct selections from the frame as `TradeNavigation`: a Trade mode, Transfer (`send`) with its Receive selection, Activity, or Claims. Seed the iframe with `params.initialTab`, `params.initialMode`, and `params.receive`.

When host history changes, call `widget.updateNavigation(selection)`. It returns `true` when the current frame has acknowledged navigation support and the selection was sent. The frame applies it in place without publishing a navigation event. A `false` result lets the host apply opening params to a fresh frame, including with older widgets.

A custom frame can opt in with `connectToHost({ navigation: true })`, subscribe with `onNavigation`, and call `emitNavigation` for selections made in the frame. Navigation remains an optional protocol v1 capability.

### Frame side

`connectToHost` is the other end of the bridge, run inside the frame. The Xochi widget uses it; this package's tests run it against `createXochiWidget`.

```ts
import { connectToHost, mintTradeRef } from "@xochi/widget-lib";

const host = connectToHost(); // null when the window is not framed
// connectToHost({ hostOrigin: "https://host.example" }) accepts that host only
if (host) {
  host.provider; // EIP-1193 provider proxied to the host's wallet; 4900 while none is attached
  host.onAvailability((available) => {}); // the host attached or detached its wallet
  host.onAutoConnect(() => connectHostWallet()); // only when the host passed autoConnect: true
  host.walletUi(); // "widget" until the handshake, then the host's ownership choice
  host.onWalletUi((walletUi) => {}); // ownership changed, even if no wallet is attached
  host.requestConnect(); // asks a host-owned wallet surface to connect
  host.theme(); // null until a runtime theme arrives; use the URL theme before that
  const stopTheme = host.onTheme((theme) => applyEmbedTheme(theme));
  host.resize(document.body.getBoundingClientRect().height);
  const tradeRef = mintTradeRef(); // once per trade, on every event of it
  host.emit({ name: "trade:submitted", tradeRef });
}
```

- `onAutoConnect` calls back once per attachment of the host wallet, never on a repeated `xochi:provider`, so a user who disconnects in the frame stays disconnected until the host re-attaches.
- `onWalletUi` reports ownership changes from valid provider handshakes independently of wallet availability, including a disconnected host-owned surface.
- A v1 frame applies `walletUi` before sending `xochi:provider:ack`; a v1 host does not expose host-owned UI or accept its operational messages before that acknowledgement.
- `requestConnect` queues at most one call before the handshake pins the host origin. It sends only when the handshake says `walletUi: "host"`; widget-owned mode ignores it.
- `emit` throws a `TypeError` for an event the host would drop, and cuts a `trade:failed` error to `MAX_ERROR_MESSAGE_LENGTH`.
- Wallet errors reject as `HostRpcError` (`name` `"ProviderRpcError"`, `code`, optional `data`).

## Security model

- Messages are handled only if `event.source` is this iframe's window **and** `event.origin` is the configured origin; every post after origin pinning names that origin as `targetOrigin`.
- Hosted connect callbacks run only after a compatible frame acknowledges host wallet ownership, and only for an exact `xochi:connect:request` message from this iframe's window and the configured widget origin. Malformed, oversized, cross-source and cross-origin messages are ignored.
- Runtime themes are exact `{ type: "xochi:theme", theme: EmbedTheme }` messages. The frame validates against `EMBED_THEMES` after its existing JSON/size, parent-window and pinned-origin checks; malformed, oversized, wrong-source, wrong-origin and pre-handshake updates are ignored.
- Protocol v1 adds `protocolVersion` and a host-generated `handshakeId` to `xochi:provider`; the frame must echo both with the applied `walletUi` in `xochi:provider:ack`. An old, stale, or incompatible host-owned frame stays hidden and reaches a bounded error instead of restoring its own wallet UI.
- Only `ALLOWED_RPC_METHODS` reach the wallet; others get `4200` without reaching it. Every connection, signature, chain switch and transaction still prompts. Two allowed reads never prompt: `wallet_getCapabilities` shows the frame what the host's wallet supports (enough to tell some wallets apart), and `wallet_getCallsStatus` answers for any batch id the frame names. A batch sent with `wallet_sendCalls` prompts like the transactions it carries.
- Inbound JSON is capped at `MAX_MESSAGE_LENGTH` (128 KiB); at most `MAX_PENDING_RPC` (16) wallet requests may be pending until the wallet settles them, across frame reloads. There is no per-request deadline (a prompt waits on a person), so an unanswered prompt holds its slot.
- Wallet events (`accountsChanged`, `chainChanged`, `disconnect`) reach the frame only after it has connected in the current load: `autoConnect: true`, or its own `eth_requestAccounts` / `eth_accounts` returned accounts.
- Lifecycle events carry `tradeRef`, an opaque reference the frame mints per trade (`TRADE_REF_PATTERN`: `tr_` + 32 lowercase hex, random), the same on every event of one trade. It is not the intent id and the API knows nothing of it, so the events let the host correlate a trade but not read it from the Worker. Events whose `tradeRef` does not match the pattern are dropped.
- The events carry no intent id, but a host that supplies `provider` sees the full signed `XochiIntent`, `intentId` included, when the frame asks that wallet to sign it (`eth_signTypedData_v4`). Only a wallet the frame owns keeps the intent id from the host.
- With the `viewport` option the frame learns which part of it is on screen (`top`, `bottom`), and, where the host opted in to room and `viewportRoom` is negotiated, `room`: the distance from the page's content under the frame to the host's fold. Together they tell the frame the host's viewport height and scroll offset more precisely than its own size does; pass the option only to a frame you trust with that.
- `diag:failure` events are off unless the host passes `failureEvents: true`, which the frame reads from `xochi:provider` and honours only from an origin its `acceptsFailureEventsFrom` accepts (the widget app accepts first-party hosts only, as for Canton). Otherwise the frame does not post them, they are never queued before the handshake, and the host ignores any that arrive. Each event is rebuilt on both ends from the closed vocabulary in `diag.ts` (`DIAG_STAGES`, `DIAG_CODES`, `DIAG_CHAIN_IDS`, `DIAG_AMOUNT_BUCKETS`); a value off it, or any extra field, rejects the whole event, so it can carry no id, reference, address, hash, amount or text. `amountBucket` is a USD range index, on swap and deposit only. A code in `DIAG_ONCHAIN_CODES` (an outcome public on-chain, such as `reverted` or `refunded`) carries neither `chainId` nor `amountBucket`, since either could tie the event to that transaction.
- The Peer extension bridge (`peerExtension`, `peer.ts`) is off unless the host passes the extension, and the frame uses it only from an origin its `acceptsPeerExtensionFrom` accepts. The frame may make only the calls in `PEER_EXTENSION_METHODS` (`getState`, `getVersion`, `requestConnection`, `authenticate`, `watchMetadata`, `unwatchMetadata`); anything else gets `4200` without reaching the extension. `authenticate` accepts only a buyer-TEE capture of `transfer_<platform>` or the matching standalone enrollment action returned by `peerIdentityAction(platform)` for a 0x address, attested by one of `PEER_ATTESTATION_ORIGINS` (`-32602` otherwise), and opens a capture window (`PEER_CAPTURE_WINDOW_MS` for transfers or `PEER_ENROLL_CAPTURE_WINDOW_MS` for enrollment, closed early when the frame stops watching): only that capture's results, for its platform, cross, while the frame watches. One capture is open at a time (another `authenticate` gets `-32005`), the host runs at most `MAX_PEER_IN_FLIGHT` calls per frame and ignores a repeated id, and a connect prompt that never settles is answered `false` after `PEER_CONNECT_TIMEOUT_MS`. Both ends rebuild each result from the fields Buy reads, each visible row with its `originalIndex` (its place in the app's history, which Peer proves a Revolut payment by) and `state`; hidden rows, the seller credential capture, unknown row fields and extension error text never cross (an error crosses as `errorMessage: "error"`, with or without a `requestId`), nor do keys or session tokens. The buyer capture's `encryptedSessionMaterial` (ciphertext for Peer's attestation service) does, up to `MAX_PEER_METADATA_LENGTH` (1 MiB). Extension failures reach the frame as `-32603` with the bridge's own message.
- The frame side, `connectToHost`, posts only `xochi:ready` before the handshake (to `"*"`, or to `hostOrigin` when given). It pins the origin of the first well-formed `xochi:provider` from `window.parent` (only `hostOrigin`, when given; never the opaque `"null"`), then handles only messages from that window and origin and posts only to it. It applies the host's limits before asking: off-allowlist methods (`4200`), bad params (`-32602`), requests over `MAX_MESSAGE_LENGTH` (`-32600`) and more than `MAX_PENDING_RPC` in flight (`-32005`) are refused with the host's own code and message, without posting anything. Host messages over `MAX_MESSAGE_LENGTH` are dropped (an answer that size rejects its request with `-32603`), and host error messages are cut to `MAX_ERROR_MESSAGE_LENGTH`.

## Tabs and ramp integration

`WidgetTab` is `trade | send | activity | claims`. Trade has Buy (`onramp`),
Swap (`swap`), and Cash out (`offramp`). `send`, whose tab reads Transfer,
supports Wallet address (`address`) and Stealth (`stealth`).

```ts
import { createXochiRampWidget } from "@xochi/widget-lib";

const widget = createXochiRampWidget(container, {
  direction: "onramp", // default; opens Trade / Buy
  listeners: {
    "ramp:status": ({ rampRef, peer, xochi }) => {
      // Correlate only; rampRef cannot authorize or retrieve an operation.
    },
  },
});
widget.updateParams({
  initialTab: "trade",
  tabs: ["trade", "send", "activity", "claims"],
  initialMode: "offramp",
  modes: ["onramp", "swap", "offramp"],
  sendDestinations: ["address", "stealth"],
  fiatCurrency: "USD",
  rampProviders: ["peer"],
});
```

The offramp facade opens Trade / Cash out for payouts to the user's own
payment account. `updateParams` retains the iframe element and
navigates its document when the encoded parameters change, as it does for existing
parameters; it restarts frame readiness and wallet handshaking. For wallet changes
use `updateProvider`.

The new defaults are `initialTab`, `initialMode`, and `fiatCurrency` (three uppercase
currency letters, validated against live offers before execution). The narrowing
lists are `tabs`, `modes`, `sendDestinations` (`address | stealth`), and
`rampProviders` (Phase 1: `peer`). These lists only hide surfaces; they never grant
capability, eligibility or executable rail availability. Omission uses frame defaults;
an explicit empty list hides every entry. URL parsing drops unknown defaults and
unknown list entries, including legacy `payment_app`, and deduplicates lists. An
all-unknown or oversized restriction remains empty. Encoding rejects unknown values, duplicates and
oversized lists. Existing trade `amount` has no meaning for ramp amounts.

Ramp events extend `XochiWidgetEvent` on the existing `xochi:event` channel:

- `ramp:started`: `rampRef`, `direction` (`onramp | offramp`).
- `ramp:status` and `ramp:terminal`: `rampRef`, `peer`, optional `xochi`. `ramp:terminal` may carry `outcome: "cancelled"` when the user cancelled the order (its `peer` is `failed`, and no `diag:failure` follows). The bridge passes only that value on a `failed` terminal; any other `outcome` is dropped from the event, which still arrives.
- `ramp:recovery-required`: `rampRef`, `leg` (`peer | xochi`), `code`.

Leg states are the normalized `ramp/1` states in `RAMP_LEG_STATES`; recovery codes
are limited to `RAMP_RECOVERY_CODES`, matching `ramp/1` error codes. Unknown codes
must be normalized to `internal` by the trusted adapter before emitting. The frame
mints `rampRef` with `mintRampRef`: `ramp_` and 128 random bits in lowercase hex.
It is opaque and non-authorizing. Both bridge ends rebuild validated public fields;
invalid events are rejected by the emitter and ignored by the host. Events exclude
amounts, assets, provider IDs and handles, URLs, payment/identity/proof data,
signatures and raw provider errors. Address and stealth sends never emit ramp events.

**Protocol v1 is retained.** The ramp events and URL fields are additive; the handshake and
wallet RPC contract are unchanged. A v1 host decoder ignores the four ramp names and still accepts
trade events, and older frames ignore unsupported URL keys and modes (a frame from the prior release
candidate falls back to Swap on `initialMode=offramp` without mode narrowing). v1 readiness confirms
bridge compatibility only: deploy the compatible frame before using the Cash out entry point.
Custom TypeScript exhaustive event switches must add the new union members.

### Peer extension bridge

Buy needs the Peer browser extension, which injects `window.peer` into the top
frame only, so a cross-origin widget frame cannot reach it. A first-party host
lends it with `peerExtension`, called in the top frame:

```ts
import { createPeerExtensionSdk } from "@zkp2p/sdk";

createXochiRampWidget(container, { peerExtension: createPeerExtensionSdk() });
// Or load the SDK only when the frame first asks (Buy's checkout):
createXochiRampWidget(container, {
  peerExtension: () => import("@zkp2p/sdk").then((sdk) => sdk.createPeerExtensionSdk()),
});
```

The frame then reads readiness, connects and captures through the host
(`xochi:peer`, answered by `xochi:rpc:result`; a capture's result arrives as
`xochi:peer:metadata`), and Buy completes in place. Only a frame that trusts
the host as first party uses it (`connectToHost({ acceptsPeerExtensionFrom })`;
the widget app accepts its first-party hosts only, as for Canton). Without it,
including on every third-party host, Buy offers "Open Buy", which opens the
widget origin in a new tab (`target="_blank"`, `rel="noopener"`).

### Migrate a hosted embed

Use `@xochi/widget-lib@0.6.0` or later with a hosted shell serving `@xochi/widget@0.1.0` or a later
compatible widget at `/embed`, and deploy that shell first. A frame that predates these parameters
ignores `initialTab`, `initialMode`, `modes` and the other new keys, so `createXochiRampWidget`
silently opens Swap and no ramp events fire. A standalone or legacy Swap embed can keep
`layout=swap`. With the full layout the widget opens on Trade > Swap; set `initialTab: "trade"` and
`initialMode: "offramp"` to land on Cash out, or use
`createXochiRampWidget(container, { direction: "offramp" })`. The original Trade/Swap events remain
on the same bridge.

An iframe waits for the origin-pinned current handshake before offering new Peer execution. Legacy
handshakes leave ramp entry points unavailable. Activity can recover submitted operations even after
ramp entry points are hidden.

### Secret boundary

Integrators own the [ramp/1 secret boundary](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/ramp/README.md#secret-boundary). Public identifier fields carry only
locally minted, non-authorizing references; never copy provider session/order
handles into them. Widget events, logs and telemetry must exclude Peer
cookies/OAuth codes, payment credentials/handles, identity documents or
attributes, proof material/session IDs, bearer URLs/recovery tokens, raw provider
responses/errors, wallet private keys/signatures, and Xochi read tokens. A string
matching `RAMP_REF_PATTERN` does not make a provider secret public. Never log
input or diagnostics from an untrusted provider.

Changes: [CHANGELOG.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget-lib/CHANGELOG.md).

## License

MIT
