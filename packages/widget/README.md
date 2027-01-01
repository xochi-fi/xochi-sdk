# @xochi/widget

[![npm](https://img.shields.io/npm/v/@xochi/widget)](https://www.npmjs.com/package/@xochi/widget)

The complete Xochi trading widget and configurator, extracted from the hosted implementation without changing its iframe boundary. React and React DOM are peers. `@xochi/widget-lib` remains the separate, React-free host loader and wallet bridge.

## Install

Browser floor: Chrome 120, Safari 17.4.

```bash
npm install @xochi/widget react react-dom
```

`@xochi/widget` requires WalletConnect 2.26 or later with React 19. Wagmi 2 pins an older
WalletConnect provider whose transitive React peer range excludes React 19, so add these overrides
to your application's root `package.json` before installing (they are applied by your package
manager):

```json
{
  "overrides": {
    "@walletconnect/core": "^2.26.0",
    "@walletconnect/ethereum-provider": "^2.26.0",
    "@walletconnect/sign-client": "^2.26.0",
    "@walletconnect/universal-provider": "^2.26.0",
    "@walletconnect/utils": "^2.26.0",
    "cuer": "0.0.4"
  }
}
```

`cuer` draws RainbowKit's QR code. RainbowKit 2.2.10 resolves `cuer` 0.0.3, which asks its
`qr` dependency (`~0`) for a borderless code; `qr` 0.6 and later throw on that, and the desktop
WalletConnect QR view unmounts the widget. `cuer` 0.0.4 asks for a border of 1 and works with
every `qr` 0.x.

That is npm's `overrides`; pnpm takes the same map under `pnpm.overrides`, Yarn under
`resolutions`. `@xochi/widget-lib` (the iframe embed API) has no wallet dependencies and needs no
overrides.

Release rehearsal and publication gates: [docs/releasing.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget/docs/releasing.md).

## Rendering

Configure once, before rendering either lazy entry point. One document owns one widget runtime; change settings by reloading, not by changing signing authority in an active trading session.

```tsx
import { Suspense } from "react";
import { createRoot } from "react-dom/client";
import { Widget, configureWidget, applyInitialWidgetTheme } from "@xochi/widget";
import "@xochi/widget/styles.css";

configureWidget({
  apiUrl: "http://localhost:8788",
  development: true,
  // Optional: narrow the built-in pull-recipient pins (never widen them).
  // solverPin: { erc3009Allowlist: ["0x..."], permit2Allowlist: ["0x..."] },
  depositAttestationSigner: "",
  // Optional, off unless exactly true: offer Canton as a destination. Turn it on
  // per deploy (staging), never from capabilities.
  // cantonLive: true,
  // Optional: the reviewed RiddlerEscrow per origin chain, passed to the trade
  // machine only while cantonLive is on; absent, every escrow quote is refused.
  // escrows: { 8453: "0x4438a8b3EE5AAf58343B18629040a4BCB8b0feCb" },
  // Optional, off when unset: Canton receipt check after delivery, and
  // Trade recipient autofill for a Canton destination on the same network.
  // metatarz: { network: "canton:mainnet" },
  // Optional, off unless exactly true: Stealth identity v2 (passkey, no wallet
  // signature). Design only; its strings await approval (docs/stealth-identity-v2.md).
  // stealthIdentityV2Live: true,
});
applyInitialWidgetTheme(window.location.search);
createRoot(document.getElementById("root")!).render(
  <Suspense fallback={null}>
    <Widget />
  </Suspense>,
);
```

Every origin pull is held to `@xochi/client`'s `TRUSTED_PULL_RECIPIENTS` (per chain and method) before any wallet prompt; a quote naming any other `to` or `spender` is refused. `solverPin` only narrows that list: an address it names that the list does not hold is dropped, and a list left empty refuses that method. The empty deposit-attestation signer fails closed. Provision pins independently of quotes and capabilities. Never copy discovery data into a trust anchor.

Serve the configurator at `/` and the widget at `/embed`. Apply the initial frame theme only on `/embed`; do not apply a preview's theme to the configurator document. Unknown hosted routes should retain the host's redirect to `/`.

Call `applyInitialWidgetTheme` on `/embed` before rendering `Widget`: besides the theme, it applies the host's ground (`ground=host`, `@xochi/widget-lib` README "Ground"). A framed document whose host asked for it paints only the widget; any other document keeps its own opaque ground. The frame may paint once before this entry runs (a lazily loaded chunk); `createXochiWidget` keeps a `ground: "host"` iframe invisible until the frame is ready, which comes after it, so no host ever sees that paint. Send the ready handshake (`connectToHost`) only after `applyInitialWidgetTheme` has run.

```tsx
import { Configurator } from "@xochi/widget/configurator";
// Render under Suspense after configureWidget(settings), with the same stylesheet.
```

The configurator mounts a query provider, not trading/wallet/Stealth providers. Its preview is an iframe of the serving origin's `/embed`. `@xochi/widget/configurator-model` exports the shared URL, preset, lock, route-selection and snippet operations. Existing snippets require the host to serve `widget-lib/0.6.0/index.js` and preserve every previously shipped versioned loader URL.

The published `@xochi/widget-lib@0.5.0` host's `updateTheme` changes the visual theme without reloading the iframe or resetting route, form, privacy or wallet state. Wallet dialogs and auto mode follow live theme resolution; runtime security settings remain immutable.

`@xochi/widget/integration` exposes moved wallet/session/presentation modules used by the separately hosted affiliate dashboard. Load it only after configuration. The dashboard itself is not part of this package.

## Runtime settings

`WidgetSettings` accepts API/auth URLs, app version/site metadata, WalletConnect project ID, browser RPC overrides, Arc/Gnosis launch flags, recipient-receipt availability, ERC-3009 and Permit2 allowlists that narrow the built-in pull-recipient pins, and the deposit-attestation signer. Values are copied; signing allowlists cannot be changed by mutating the caller's arrays. A second configuration call is refused.

The host supplies settings, never alternate trading algorithms. Exact route authorization, stale/fallback refusal, privacy preferences, signing checks and recovery live in public code. No Vite environment reads or import-time bridge handshake exist in this package. Mounting the widget owns the bridge; unmounting destroys it and rejects pending requests. Wallet signatures still require the existing explicit user actions.

The shell supplies Peer settings to `configureWidget` before mounting. Keep
them in deployment configuration and out of embed URLs and snippet defaults.

- `peerEnvironment`: `production` (default), `preproduction` or `staging`.
  These select Peer endpoints. Peer has no testnet, so staging still uses Base
  mainnet funds, but for Cash out from a Stealth payment (`deployment`). Live transaction checks require explicit approval.
- `deployment`: `"production"` or `"staging"`. A staging build admits the
  staging-only surfaces (the deployment `look`, World ID in `credentialProof`)
  whatever `peerEnvironment` it trades on, and sells Stealth payments on Base
  Sepolia only. Unset, a build counts as staging
  only when `peerEnvironment` is `"staging"`.
  `widgetLook()` returns the look the settings resolved to.

- `peerReferralCode`: six ASCII alphanumeric characters. Unset sends no referral code. Set it only after legal
  sign-off on Peer referral income and a check against Peer's referral terms.
- `offrampCanaryCapAtomic` and `onrampCanaryCapAtomic`: the most Base USDC
  (canonical atomic units, e.g. `"5000000"` for 5 USDC) one cash-out may deposit
  or one purchase may receive. Each setting accepts a positive string of up to 31 digits without leading zeroes. Unset applies no extra deployment cap.
  An amount over a set cap shows the limit and reads no rails.
- `look`: `"classic"` (default) or `"candidate-d"`, the Candidate D v2.1 look
  for a staging deployment. A reviewed frame can opt in independently through
  `EmbedParams.presentation`; see [Look](#look-candidate-d).

Browser RPC URLs and WalletConnect identifiers are public bundle settings, not a place for secret provider keys. Preserve wallet telemetry opt-outs. The widget never builds Reown AppKit, which reports to pulse.walletconnect.org whatever its analytics option says (`WALLETCONNECT_QR_WALLET_ID` in `src/wagmi.ts`), so a host bundler may replace `@reown/appkit/core` with a module whose `createAppKit` throws. Existing storage namespaces and history/session formats remain unchanged; signing keys are not persisted.

Stealth secret keys live only in memory, scoped to one address on one connector, derived from one
explicit wallet signature and zeroed when locked; key lifecycle, Claims sign-in and live Stealth
destination rules, and the Tron USDT to zk.money rail: [docs/stealth.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget/docs/stealth.md).

### Look: Candidate D

`look: "candidate-d"` renders the whole staging deployment in the Candidate D
v2.1 look. A reviewed host can instead pass
`params: { presentation: "candidate-d" }`; the shell must explicitly allow
that closed value in its deployment settings. The choice is document-local:

```ts
// In a staging deploy, whose settings already carry deployment: "staging".
configureWidget({ ...settings, look: "candidate-d" });

// The /embed URL still must ask for presentation=candidate-d.
configureWidget({ ...settings, embedPresentations: ["candidate-d"] });
```

- **Two narrow gates.** The deployment `look` is honoured only in a staging
  build (`deployment: "staging"`, or `peerEnvironment: "staging"` when
  `deployment` is unset). A typed `presentation: "candidate-d"`
  selects it only for that frame document and only when `embedPresentations`
  admits it. Do not mark a production build as staging. A staging build may
  trade on Peer production (`peerEnvironment: "production"`); Peer has no
  testnet, so either environment moves Base mainnet funds. A production
  build with only the deployment look renders classic. The look's rules ship in its stylesheet but are scoped to
  `data-look` and stay inert. Any value other than `"classic"` or
  `"candidate-d"` fails configuration (`src/look.ts`). An unknown frame
  presentation is dropped by `parseEmbedParams`, so it renders classic in
  production.
- **What changes.** The widget puts `data-look="candidate-d"` on `<html>`
  beside `data-theme`, and every rule of the look's sheets
  (`src/styles/candidate-d/`) is scoped to that attribute, so classic renders
  exactly as before (held by `candidateDShell.browser.test.tsx`). In the look:
  the section bar (Swap, Ramp, Transfer, Claim, Activity, over the same embed
  ids), the swap card, the token and network picker, the recipient menu and
  sheets, the wallet sheet, the quote rows, the Trust row and picker in place
  of Activity's credential section, and the other tabs in the look's tokens.
  The dim, high-contrast (`dark`) and light themes apply to either look.
  Details: `CHANGELOG.md`.
- **The bar it is held to.** Every page and sub-page, at 440 and 360 px and a
  360 px widget at 125 % (288 CSS px), in every theme: nothing scrolls
  sideways, no text under 11 px, nothing uppercase, every control a 44 px tap, every text 4.5:1 on
  what it sits on (`candidateDSweep.browser.test.tsx`). The behaviour suites
  that render the look's markup also run in it (see [Testing](#testing)).
- **World ID needs a launcher.** World ID is a connectable provider only in
  this look's Trust picker. Besides `credentialProof.live: true`,
  `credentialProof.worldId` and a `providerNames` entry mapping World ID's
  provider to `{ "catalog": "world-id" }`, the host must install IDKit and
  pass `worldIdLauncher: launchIdkit` from `@xochi/widget/world-id`
  ([World ID](#credential-proof-erc-8262-0x04), three steps below). Without the launcher, World ID stays under "More
  providers soon" and no IDKit code loads; setting `look: "candidate-d"`
  alone never loads it.

### Credential proof (ERC-8262 0x04)

Off unless the deploy sets `credentialProof.live` exactly to `true`; with `look: "candidate-d"` (staging) it is the Swap panel's Trust row instead of the Activity section; production deploys that leave it unset render and load nothing new (the panel and `@xochi/sdk`'s prover are lazy chunks, and no testnet joins the wallet network menu).

```ts
configureWidget({
  // ...
  credentialProof: {
    live: true,
    chainId: 84532, // or 11155111
    rpcUrl: "https://sepolia.base.org",
    issuerUrl: "https://issuer.example/", // the provider's credential issuer
    // deployment: <ERC-8262 deployments/84532.json>, // optional; defaults to @xochi/sdk's published copy
    // providerNames: { "84532": { "1": "Xochi test issuer", "2": "Test signer B" } }, // optional; by chain, then provider id
    // proofTypes: [4, 9], // optional; 9 adds "Compliance 2 of 3" (0x09)
    // jurisdictionIds: [1, 0], // optional; offered in this order (default: jurisdictionId, else the first)
    // providerNames: { "84532": { "1": { catalog: "human-passport", testSigner: true }, "2": { catalog: "zkpassport", testSigner: true }, "3": { catalog: "world-id", testSigner: true } } }, // or catalog providers (src/credential/providerCatalog.ts): staging's test signers 1 to 3
    // worldId: { appId, rpId, action, environment: "staging", issuerUrl }, // optional, staging only: World ID connectable (see below); with chains, per chain
  },
});
```

Both testnets: replace `chainId`, `rpcUrl`, `issuerUrl` and `deployment` with `chains: [{ chainId: 84532, rpcUrl, issuerUrl }, { chainId: 11155111, rpcUrl, issuerUrl }]` (each may take its own `deployment`; the first is the default). Each chain needs its own issuer, as an issuer serves one chain. The header's chain chip then becomes a menu, styled as the jurisdiction's, and switching it starts that chain's flow afresh (disabled while busy).

World ID (staging only, in the Candidate D Trust picker, `look: "candidate-d"`): `worldId` makes World ID a provider the holder connects from the Trust picker. Its values are the World app's public ones (`appId`, `rpId`, the chain's `action`, `environment` `"staging"` for the simulator) and the chain's World ID issuer (`issuerUrl`, its own origin; `packages/issuer` README "World ID"); the portal's signing key never reaches the widget. The chain's `providerNames` must map exactly one provider outside the deployment config (`OUTSIDE_CONFIG_PROVIDER_IDS`, provider 4 on staging) to `{ "catalog": "world-id" }` without `testSigner`; no config provider may take that form, which reads "Human verified by World ID; credential signed by Xochi's issuer". Connect says first that the record publicly shows the wallet belongs to a verified human; IDKit loads only then. Keep the values in deploy configuration, never in source.

IDKit is not part of the widget. `@worldcoin/idkit-core` is an optional peer (exact `4.6.0`), imported only by `@xochi/widget/world-id`, so a host that does not turn World ID on never installs, bundles or loads it. A host turns World ID on in three steps:

1. install the peer: `npm install @worldcoin/idkit-core@4.6.0`;
2. pass its launcher to `configureWidget`:

   ```ts
   import { launchIdkit } from "@xochi/widget/world-id";

   configureWidget({ ...settings, worldIdLauncher: launchIdkit });
   ```

3. set `credentialProof.worldId` on each chain (above) and allow World's bridge and the World ID issuer in its CSP (below).

Without `worldIdLauncher`, World ID is listed under "More providers soon" and nothing World-specific runs; a World ID record still shows its signer and renews from the World ID issuer (no IDKit needed).

The chain and Oracle come only from an ERC-8262 address file: `deployment`, or `@xochi/sdk`'s published copy, which refuses a chain ERC-8262 has not published. `rpcUrl` and `issuerUrl` must be https; plain http is accepted only for `localhost` and `127.0.0.1` (development and tests). Invalid live settings fail `configureWidget`.

The Activity tab then shows the wallet's credential section. One action:

1. switches the widget's own wallet to the deployment's chain;
2. signs a credential request for the issuer (EIP-191, naming the issuer's origin, the chain, the Oracle, the holder, a fresh 32-byte nonce and the chain time);
3. proves the returned credential in the browser with bb.js;
4. asks the holder to confirm: one line (`Permanent public record on <chain>; costs gas.`), an expandable "What this reveals" in four lines (public: wallet, provider, type, root; private: attribute, expiry, documents, trades; filed under the jurisdiction, a label only for 0x04, counts 24 h; permanent, cannot be deleted, costs gas), one full-width Send proof, and under it `Not now · send by HH:MM`. Not now sends nothing. The receipt card closes while confirming. The confirm expires 40 minutes after the proof time (the Oracle's `MAX_PROOF_AGE` is 1 h; the rest is for the wallet), and Send proof re-checks the proof's age against chain time, so a stale proof is never sent;
5. submits it with `@xochi/sdk`'s `submitBundle` from that wallet.

The section's header reads `Credential`, with the chain as a right-aligned chip (`Base Sepolia testnet` when viem marks the chain a testnet; the chain alone at 360 px). A credential whose attribute is `TEST_CREDENTIAL_ATTRIBUTE` (`request.ts`, ASCII `XOCHI_TEST`, what `packages/issuer` issues) is still type 1 on chain, so the claim reads `(test)` and the details say "type 1 (test: no KYC done)": ERC-8262 defines no test type.

A wallet relayed from the embedding page is refused, as for Stealth. Under the header (and the proof choice, when offered) is the attestation's oracle receipt: one monospace line in an inset well (`[ok] KYC basic (test) - Provider 1   23h 59m`; `[..] proving 4.1 s`, `[!] ... expires in 1h 12m`, `[x] ... expired | withdrawn | invalidated`, `[ ] No credential proof`; on a narrow line the provider is cut before the claim, and the tail never). While busy the line says the phase and the action keeps its label; while confirming it keeps the chain state. Under it, one line (`Public: wallet, provider. Private: credential.`, with `what it reveals`, `details` at 360 px) opens a compact card, one short line per row: Proven (the on-chain type; on a testnet "type 1 (basic KYC); no KYC done"), By (`providerNames[id]` with its id, or `Provider <id>`, and the credential root; 0x09 names each signer the same way), On (Oracle and tx linked to the chain's explorer; "tx not found", or "tx unread retry" after an RPC failure), Public / Private, Unlocks, and Expires (time left first and never cut, then the date, and a thin bar over the 24 h TTL). Each state change (proving, ready to send, recording, recorded, expires soon, expired, withdrawn, invalidated) is read once by a polite live region; the ticking clock is not. Renew is the section's button any time the proof is valid (secondary until two hours before expiry, then primary) and after it expires; it goes through the same confirm step, whose line reads `Renews: a new public, permanent record on <chain>; the old one stays.` The confirm's public line names the provider (`Xochi test issuer #1`) from `providerNames`. `Proved in N s` shows until the receipt reads `[ok]`. A failed status refresh stays on screen with a retry, next to the last status read.

The Oracle stores only `publicInputsHash`, so the provider, type and root come from the `submitCompliance` calldata of the transaction that recorded the attestation. The widget keeps that transaction's hash in `localStorage` (key `xochi:credential-receipt:<chainId>:<oracle>:<jurisdictionId>:<holder>`, nothing else) as soon as the wallet sends it, then the hash of the one that landed (a sped-up replacement's), so a slow or timed-out wait loses nothing; saving drops any hash kept for another wallet, so the browser never links two. It uses the hash only when the transaction succeeded, came from the holder to this Oracle as a 0x04 for this jurisdiction, and `keccak256(publicInputs)` equals the live attestation's hash. Without a hash that passes (another device, cleared site data, a renewal elsewhere) it finds the transaction on chain: the attestation's `timestamp` is its recording block's, so it searches back from the head for the block with that timestamp (never reading genesis, which public nodes prune), then reads the Oracle's `ComplianceVerified` log (holder, jurisdiction and proof hash indexed) in one 50-block window around it (under public RPCs' `eth_getLogs` range caps), holds the hash it names to the same checks, and keeps it. Only when that finds nothing does the receipt say the provider is unknown, rather than guess.

UNLOCKS reads an optional list from the `GET /api/capabilities` envelope, `erc8262.unlocks` at the top level or under `features` (strings or `{ "label" }`, at most 6, `src/credential/unlocks.ts`); absent or malformed, it says "nothing yet", plus "fees unchanged" while `trust_economics_live` is off.

An issuer must refuse a request that names another origin, chain or Oracle, or is more than 300 s old or 60 s ahead of chain time, and must accept each nonce only once (`src/credential/request.ts` has the rules).

When the issuer refuses, the section shows one short sentence (what happened, and when to retry) and a small support line with a short label and the issuer's code (`Rate limit · RATE_LIMITED_IP · HTTP 429`). A wait is yellow: while its retry time is pending the prove action stays, disabled (at full opacity, so the time reads 4.5:1) and naming the time (`Prove credential after 3:06 PM`, with the date when it is not today, as the 24 h new-holder limit can be). The support line is 11 px. A refusal no retry can fix (bad signature, wrong deployment, origin not allowed, wrong issuer address, no client address, malformed request) is red and hides the action. A retry clock time is rounded up to the next minute, so it is never early; the refusal and the lock belong to the wallet that asked and clear when the address changes. For example:

| Code                               | Shown                                                       |
| ---------------------------------- | ----------------------------------------------------------- |
| `RATE_LIMITED_IP_DAILY_NEW_HOLDER` | Daily limit reached. Try tomorrow.                          |
| `RATE_LIMITED_HOLDER`              | Too many requests for this wallet; try again after 3:06 PM. |
| `ISSUER_BUSY`                      | The credential service is busy; try again in a few seconds. |
| `ISSUER_FULL`                      | Service full. Try later.                                    |
| `REQUEST_EXPIRED`                  | The request expired before it arrived; try again.           |

Every code and its copy: `credentialRefusalNotice` in `src/credential/summary.ts`. Refusals are version 1 of the refusal body in `src/credential/request.ts` (`{ version, code, message, retryAfterSeconds?, error }`, plus `Retry-After` for rate limits and a busy queue, exposed to CORS). The widget also reads an issuer older than version 1 (`{ "error": "<reason>" }`) by its known reasons, else by HTTP status, and keeps a code it does not know verbatim in the support line.

#### Hosting the credential proof

The widget's own page (the iframe document) needs this CSP while the feature is live:

| Directive                | Needs                                                                          | Why                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `script-src`             | `'wasm-unsafe-eval'`                                                           | bb.js and the ACVM compile WebAssembly                                                                 |
| `worker-src`             | `'self'`                                                                       | bb.js proves in module Web Workers loaded from the widget's own origin                                 |
| `connect-src`            | `data:`, the `rpcUrl` and `issuerUrl` origins, and `https://crs.aztec.network` | the bb.js wasm, chain reads, the credential request, and the proving parameters (the CRS)              |
| `connect-src` (World ID) | `https://bridge.worldcoin.org` and each `worldId.issuerUrl` origin             | IDKit's request and polling through World's bridge; the RP context and the World ID credential request |

The browser build of bb.js that `@xochi/sdk` pins (`@aztec-foundation/bb.js` 6.0.0) bundles its wasm as a `data:application/gzip` URL and loads it with `fetch()`, so `connect-src` must allow `data:`. Without it the proof fails at Barretenberg start ("Fetch API cannot load data:..."). `data:` names no network host, so it adds no destination for the page's requests. bb.js can load the wasm from a URL instead (`Barretenberg.new({ wasmPath })`), but `@xochi/sdk`'s prover does not pass one yet, and the single-threaded wasm a non-isolated frame needs ships only as that `data:` URL, so the wasm cannot be self-hosted yet.

On the first proof, bb.js downloads its proving parameters (the CRS) from `https://crs.aztec.network`: up to about 64 MB, or 16 MB on iOS. It caches them in the widget origin's IndexedDB (`g1Data`, `g2Data`, `grumpkinG1Data`). This is public data, not a secret, but Aztec's server sees the user's IP address. The browser build of bb.js that `@xochi/sdk` pins has this URL built in, so the CRS cannot be self-hosted yet. A deploy that must not contact `crs.aztec.network` should leave the feature off.

xochi-widget's checked-in headers allow `'wasm-unsafe-eval'`, `worker-src 'self' blob:` and `connect-src 'self' https: wss:`, which covers the RPC, the issuer and the CRS but not `data:`: a deploy that turns the feature on must add `data:` to `connect-src`.

COOP/COEP only buys multi-threaded proving, and an embedded iframe rarely gets it. The widget frame is cross-origin isolated (`crossOriginIsolated === true`) only if all of these hold:

- the top-level host page sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` or `credentialless`;
- every frame between the host page and the widget does the same;
- the widget document sends COEP itself, and is served with `Cross-Origin-Resource-Policy: cross-origin` or CORS;
- the iframe delegates isolation with `allow="cross-origin-isolated"`. Its default allowlist is `'self'`, which excludes a cross-origin widget.

These headers cost more than speed:

- COOP `same-origin` on the host cuts the `window.opener` link that popup wallets use to answer the page.
- COEP `require-corp` blocks every cross-origin image or frame that lacks a CORP header, such as token logos (`img-src https:`) and wallet icons. `credentialless` avoids that only in browsers that support it.

The widget does not need isolation: without it, bb.js runs single-threaded (the first figures below).

Measured browser proving time for 0x04 (`npm run measure:credential-proof -w @xochi/widget`: request, prove in the page, submit, read back; Playwright Chromium 159 headless, Apple M1, 8 GB): about 6 s cold and 4.3 s warm without cross-origin isolation (an embedded frame's usual state, single-threaded bb.js); about 4.2 s cold and 1.9 s warm with COOP/COEP (multi-threaded). Each figure covers SDK import (cold only), Barretenberg start, circuit load, witness and UltraHonk proof.

#### Compliance proof (0x09)

With `proofTypes: [4, 9]` the section shows a segmented control with fixed labels: `Credential` (0x04, the default) and `Compliance M of N` (`Compliance 2/3` at 360 px), M the highest floor among the offered jurisdictions (`MIN_MULTI_PROVIDER_THRESHOLDS`: US 2) and N the deployment's registered providers; `jurisdictionIds` adds the jurisdiction as a chip menu at its end, and the chosen jurisdiction's own M of N is in the card's Proven row. The prove button names the choice (`Prove credential`, `Prove compliance (2 of 3)`). For 0x09 the action signs a compliance-signals request (as the credential request, plus the jurisdiction; `POST <issuerUrl>/compliance-signals`), checks the answer names the deployment's `configHash` (and, for a schema-2 deployment, one of its `providerSetHashes`), that every returned slot is a distinct provider signing with its registered key, and that at least M signed, proves `COMPLIANCE_MULTI_SIGNED` in the browser and asks for the same confirm. Its "What this reveals" names the providers that signed (`Providers 1, 2`, with `test signals, no screening done` on a testnet), keeps scores, documents and trades private, and states the claim: `Risk under the US threshold, signed by 2 of 3; counts 24 h.` (0x09 proves risk under the jurisdiction's threshold and writes its compliance slot, so it is not a label as the 0x04 filing is). The confirm's deadline counts from the signed timestamp. The receipt reads `[ok] Compliance US (test) - Providers 1, 2`, By `Providers 1, 2 (2 of 3)`, decoded from the transaction's active `signer_pubkey_hash` words by the deployment's registered providers; its tx hash is kept under `xochi:credential-receipt:<chainId>:<oracle>:<jurisdictionId>:9:<holder>`. Fewer than M providers signing is the issuer refusal `PROVIDER_UNAVAILABLE` ("Too few providers could sign; try again ...").

A test issuer for development and the testnets is `src/test/credentialIssuer.ts` (not shipped); `npm run test:anvil -w @xochi/widget` runs the flow against ERC-8262 deployed by its own scripts on anvil.

## Self-hosting and origin permissions

Source availability does not grant access to a production API, solver or iframe origin. Obtain the required API-origin and service permissions independently. Preserve explicit `frame-ancestors` origins and the existing parent-window/origin/RPC validation. Never add wildcards or loosen validation to make an example work. The deployment host owns security headers and keeps versioned loader files available.

### Account avatars: network egress

The wallet overview (Activity) and the recipient chip draw an account's jazzicon, generated in the page, and over it the avatar of its verified ENS, GNS or WNS name. Lookup rules: `src/lib/recipient/avatar.ts` header. What leaves the page:

| Who                                               | Reads                                                                | Loads (`img-src`, `connect-src`)                                                                                                                                                                                                                    |
| ------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connected account (overview)                  | its `avatar` text record and any NFT ownership, over the mainnet RPC | the record's own https host, or `https://ipfs.filebase.io` / `https://arweave.net` for IPFS and Arweave; for an NFT, its metadata (`connect-src`, no credentials or referrer, 256 KiB cap) and image; then, for ENS, `https://metadata.ens.domains` |
| A recipient just resolved (Send, recipient sheet) | the same record and NFT ownership, over the mainnet RPC              | ENS names only: `https://metadata.ens.domains`. No host the payee chooses is contacted, so a payee cannot log senders' IPs. GNS and WNS recipients get the jazzicon                                                                                 |
| Recent recipients                                 | nothing                                                              | nothing (jazzicon only)                                                                                                                                                                                                                             |

So the page needs `img-src https: data:` and, for the account's NFT metadata, `connect-src https:`; xochi-widget's checked-in headers (`img-src 'self' data: https: blob:`, `connect-src 'self' https: wss:`) allow both. A stricter host may narrow `img-src` to the fixed hosts above, at the cost of the connected account's own record host; whatever it blocks falls back to the jazzicon. Images load without cookies (`crossorigin="anonymous"`) or referrer. Records naming http:, IP literals, localhost, single-label or local-suffix hosts are refused. The IPFS gateway and ENS metadata fallback are `AVATAR_HOSTS` in `avatar.ts`.

## Styles, assets and licenses

Import `@xochi/widget/styles.css` explicitly. The tarball ships its CSS, relative hashed image/font assets and declarations; no private asset checkout is needed. CSS and browser compatibility initialization are declared side effects. Styles preserve the hosted appearance rather than introducing a new design.

Xochi source and the extracted shared subset are MIT. Monaspace fonts remain SIL OFL 1.1 with reserved names and the full notice. RainbowKit's bundled CSS notice is retained. Artwork is covered by the requester's explicit authorization to redistribute the 25 listed files unchanged, not by a claimed MIT license. See `THIRD_PARTY_NOTICES.txt` and `licenses/assets.json` for scope and evidence limits.

## Ramps (Buy and Cash out)

Peer onramp and offramp flows, `readWidgetEmbedConfig` embed narrowing, the host gate, ramp
lifecycle hooks (`createRampEmitter`, `resumeRampEmitter`), rail availability, routing after Buy
and support guidance: [docs/ramps.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget/docs/ramps.md). The release privacy
inspection test is described in [docs/releasing.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget/docs/releasing.md).

## Testing

`npm test -w @xochi/widget` runs on Node 22 through 26 without flags. It runs
every unit suite as classic and also, at the same time (two vitest projects),
the behaviour suites that render markup the look changes (`LOOK_SUITES` in
`vitest.config.ts`) as a staging build in `look: "candidate-d"`
(`src/test/lookCandidateD.ts`, which also fails a listed suite that never
renders the look's markup); a suite asks `src/test/look.ts` for the look's
names rather than naming one look's markup.
`npm run test:browser` runs the Chromium layout suites, the Candidate D sweep
included. A
downstream suite on an older vitest whose jsdom storage is shadowed by Node
25+'s experimental global `localStorage` (the private deploy shell, for one)
needs `NODE_OPTIONS=--no-experimental-webstorage`.

### Private bug reports

**Report a bug** is below the active controls, in failed swap dialogs and on
failed Activity rows. The first click opens a small panel beside it: recent
failures with their time, Feedback and Other (a short text field). The second
click sends. Nothing is sent before that; a failed swap no longer reports
itself. The panel then says "Sent" only when the API accepted the report, or
"Not sent" with "Send again". A note the API refuses is never dropped to get
the rest accepted. The link comes back a few seconds after "Sent".

There are two requests, and the panel says which one applies:

- A general report (`POST /api/bug-reports`) has a random retry ID, the
  current screen or failure class, widget look, a width range, any support
  code for the failure and the text the user typed. It omits cookies,
  referrer, raw error messages, screenshots, balances, addresses and URL
  parameters. A retry reuses the submission ID.
- A report on an order (`POST /api/report`) shares that order's details and the
  wallet address. The panel shows "Shares this order and your wallet." above
  Send. It carries a `submission_id` that a retry reuses. The Worker ignores
  the field until it removes duplicates by it, so until then a retry after a
  lost answer can file the report twice.

The API must allow the frame origin for both paths.
Hosted embeds use the frame's API configuration. The embedding page does
not need a token or a Telegram destination. Deploy the structured intake
and database migration before releasing the widget.
