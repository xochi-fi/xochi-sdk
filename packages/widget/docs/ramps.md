# Ramps: Buy, Cash out and support

## Embed IA and ramp lifecycle hooks

`readWidgetEmbedConfig(search?)`, exported from the existing public entry point and
`src/config.ts`, reads the current frame URL by default. It exposes validated
`initialTab`, `tabs`, `initialMode`, `modes`, `sendDestinations`, `fiatCurrency` and
`rampProviders`. Defaults excluded by a restriction are omitted. Explicit empty
lists remain empty. UI consumers must intersect these restrictions with their
supported surfaces and fresh live capabilities; a default or restriction never
grants executable availability. This config intentionally excludes trade `amount`. Legacy `payment_app`
entries are dropped from `sendDestinations`, including when that leaves an empty
restriction.

The full layout (`layout=full`) reads it once on mount and narrows what it
renders (`src/pages/trade/embedNarrowing.ts`): a tab, mode or destination the
host leaves out is hidden. Trade opens on Swap by default and offers Swap, Buy and Cash out. Send offers Wallet
address and Stealth. Narrowing `rampProviders` to exclude `peer` hides Buy and
Cash out. Stealth send depends on Swap for settlement. Trade and Send are hidden
when their respective lists have no supported options. `initialTab` and
`initialMode` pick among what remains, else Trade and Swap. `layout=swap` ignores
these parameters.

Narrowing removes ways to start a Peer operation, never the way back to one
already submitted: when Buy or Cash out is narrowed out, Activity resumes a
submitted, unsettled purchase or an open cash-out from this browser in a
recovery-only view (`src/pages/trade/RampRecovery.tsx`).

Inside an iframe, no Peer rail is offered until a host on the current widget
protocol has pinned the origin (`src/lib/rampHostGate.ts`, over
`HostConnection.hostProtocol()`). Before the handshake Buy and Cash out
say they are waiting for the host; a legacy loader, which may not drop ramp
events safely, gets a permanent refusal that says why. Recovery never consults
this gate. Outside an iframe there is nothing to check.

## Ramp rail availability

Trade/Buy (`onramp`) and Trade/Cash out (`offramp`) show live Peer rails
through `fetchPeerCapabilities` (`src/ramp/availability/`). The critical facts
(public Base settlement, what the fiat counterparty sees, the Peer/TEE
dependency) are shown before any rail on Buy. Cash out shows them, with the
Peer escrow's address, behind one (i) on every step, beside the amount slider; its setup
step says the account must be the user's own, and shows what the app pays
(`indicative`: read once, never on a timer, and never an estimate to hold). Only an offer that
`checkRampOffer` accepts at the current clock is a radio; every other state (`setup_required`, `temporarily_unavailable`
with `retry_after`, `not_supported`, `availability_unknown`, expired) stays
readable as text with a next step. A timer re-reads the clock at the earliest
`valid_until`, so an expired offer stops being selectable without a reload.
Amount and currency changes refetch; a superseded response is discarded. Only
the visible surface reads Peer, and only with a connected wallet and an amount.
Selecting a rail alone executes nothing.

## Trade / Cash out

Trade/Cash out (`src/ramp/offramp/`) completes a Peer maker cash-out of Base
USDC to the user's own payment-app account. It reads rails through S5's offramp
provider (`createLivePeerOfframpProvider`), whose capabilities overlay seller
readiness on live Peer offers, and drives the lifecycle through S4's
`createRampClient`:

1. Rails, amount and currency. Only a fresh `available` offer can be estimated.
   USD, EUR and GBP are always listed; picking one the chosen app does not pay
   switches to an app that does (`src/ramp/peer/README.md`, "Payout currencies").
   A supported source other than Base USDC first receives a separate fresh Xochi
   quote and wallet approval. Peer remains blocked until the route completes and
   an uncached Base USDC balance read confirms spendable funds in this wallet. An amount over the deployment canary cap
   (`offrampCanaryCapAtomic`) shows its reason and reads no rails.
2. Review, on the line the amount is typed in: the app, an approximate payout
   (never a locked rate or an ETA) and its currency; under it the minimum, the
   estimate's expiry, the payee, and the hold. With a known balance a slider picks
   the amount, from 1 USDC to the smaller of the balance and the canary cap
   (`OfframpPort.limits`, no read: Peer sets no most, and the same least for every
   app). A move is an amount change like typing: nothing is read while it is held,
   and once on release.
   The payee must be the user's own account; it is masked once entered and is
   passed only to the provider-private `setOwnAccount`. An estimate past
   `expires_at` cannot be confirmed.
3. Wallet: each step (`approve_usdc`, `create_deposit`, `withdraw_unmatched`) is
   its own click. The wallet signs exactly the plan S5 hands out for the
   connected account, on Base (a network switch is its own step). A declined
   prompt is recorded as such; any other wallet failure stays `in_doubt` and is
   settled only by status checks or by pasting the transaction's public hash.
4. Order: progress is S5's `orderStatus` (awaiting buyer, matched, partly paid,
   delivered, returned), re-read every 15 seconds and on demand. Unmatched USDC
   can be withdrawn through a separate prepare and wallet approval.

Activity shows a sanitized local summary under `xochi_local_offramps:<wallet>`:
operation reference, rail, currency, USDC amount and bounded status enums only.
A reload resumes the newest open order from S5's protected deposit mapping; it
never prepares another deposit. An order that never reached its deposit step is
marked not started. The live SDK client is built over a wallet client that
refuses to sign; only `sendTransaction` through the user's connector signs.
`peerReferralCode` (unset by default) is attached to deposit creation only when
the deployment sets it.

`xochi_stealth_claim_marks` keeps, for 90 days, a salted hash of each wallet this browser claimed a Stealth payment to and the claim day (no stealth address, amount, transaction or chain), so Cash out can warn "Links your stealth payment to you" after a reload.

Frame flows can use `createRampEmitter(direction)` from `src/lib/rampLifecycle.ts`.
It uses the existing mounted `hostBridge`, mints one opaque `rampRef`, emits
`ramp:started`, and returns `status`, `recoveryRequired` and `terminal` methods for
that reference. Call it once per Peer operation, never for address or stealth sends.
A host hears each fact once: a repeated status is dropped, a recovery code
repeats only after its leg changes state, and nothing follows `ramp:terminal`.
The reference is kept in the sanitized summary (`ramp_ref` for purchases,
`rampRef` for cash-outs), and a reload continues it through
`resumeRampEmitter(ref)`: never a second `ramp:started`, and nothing at all for
a summary stored without one.
Pass normalized `ramp/1` leg states and error codes only. It adds no bridge or
provider session mapping and receives no amounts, assets or provider handles.

## Optional routing after Buy

After Peer confirms delivery of Base USDC (and releases any payout hold), Buy
and the resumed purchase view offer a separate Xochi route, shown as "Move". One
card covers its form, quote, progress and result. The picker uses fresh
live EVM routes, configured wallet networks, existing token metadata and embed
restrictions. It quotes only on an explicit review action. The route has its own
exact payout preview, expiry, wallet approval, progress and receipt, using the
existing `useIntent` quote/sign/execute/poll interpreter and signer checks.

Public payouts go to the receiving wallet. Stealth uses the wallet's existing
keys or PR #201's strict meta-address parser for another recipient; no new crypto
is introduced. The chosen privacy mode and destination are saved with the
purchase before the first quote, so a failed quote or a reload keeps Stealth and
never falls back to Public. Another recipient's address is kept only in memory:
after a reload the card stays on Stealth, to someone else, and asks for their
address again before it can quote.

Peer remains completed on every route failure. A safe failure shows the confirmed
Base USDC wallet and permits a fresh Xochi quote or skip. Unknown submission shows
that funds may have moved and permits status checks only. The route is recorded
in existing Xochi Activity before the wallet boundary, linked by a widget-minted
ramp reference. Reload polls that original Xochi intent and never quotes or signs
again. Missing local evidence remains in doubt; inspect Activity rather than
starting another transfer. No Peer handles, recipient keys, signatures or raw
provider responses are added to the activity record or ramp snapshots.

While Peer or Base is the one to act, Buy reads the order's status every 30
seconds while the page is visible. A read that fails or finds nothing new
changes nothing on screen, and none of them takes focus from another field. That
read never opens the wallet; only the
user's own "Check status" may ask for a signature (Peer shows the payee only to
a signed read). Cash out turns its progress bar amber after 30 minutes without a
buyer; the order stays open and can be withdrawn.

For a local, network-free visual preview, run `npm exec -w @xochi/widget vite --
--host 127.0.0.1 --port 5185` at the repository root and visit
`/preview-onramp-route.html` (append `?failure` for a failed quote), or
`/preview-buy.html` for Trade/Buy over the recorded Peer response (append `?enroll`
for Peer's payment-account enrollment at Hold to buy). These harnesses
use the production views with in-memory provider and Xochi interfaces and
are excluded from the published widget.

`/preview-buy-live.html?live` is the one harness that calls the network: Trade/Buy against
Peer's production API with a throwaway, unfunded local key and a stub Peer extension. It
reaches Peer's wallet-signed `/v3/sign` and stops at payment-account enrollment; nothing can
be paid or broadcast. Nothing runs without `?live`.

### Cash out from Base

Cash out uses the connected wallet's Base USDC balance. Use **Swap to USDC on
Base** to open the existing Swap setup with Base USDC as the destination, then
return to Cash out once the USDC is in the wallet. Existing Xochi routes remain
in Activity. Open Peer orders can still be reconciled or have their unmatched
funds withdrawn through the existing cash-out recovery flow.

## Support and recovery

Base settlement is public. Fiat participants see the payment and identity
information needed to settle, and Peer eligibility and the Peer TEE affect
availability. Buy shows a live quote first, on desktop and mobile web; checkout
requires desktop Chrome or Brave with the Peer extension. A linked Peer sign-in can also be
required. The widget displays live rail availability and Cash-out estimates.

Direct users to Activity to resume a submitted operation. Ask for the sanitized
state and bounded support code, and use the public Base transaction hash if
already available in a receipt. An opaque `rampRef` can correlate events within
a host integration. Keep the credentials and other data listed in the contract's
secret boundary out of support tickets and telemetry.

- For `in_doubt`, reconcile the original leg before suggesting any further
  action. Keep the operation pinned to its original provider.
- For a held Buy payout, wait for verified USDC release before offering a
  Xochi route. Peer may hold eligible Venmo or PayPal payouts for up to 14 days.
  The protocol cannot refund fiat paid for an expired or unverifiable intent.
- For cash-out, show verified fills and any returned Base USDC separately.
  Withdrawal of unmatched escrow funds is a separate wallet approval when Peer
  permits it.
- If Buy succeeds and routing fails, locate the confirmed Base USDC in the
  wallet and offer recovery of the Xochi leg. If a cash-out fails, determine
  whether Base USDC is in the wallet or Peer escrow before recovering the
  Peer order.

See the [ramp/1 contract and state diagrams](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/ramp/README.md) and
[loader migration and event payloads](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/widget-lib/README.md#tabs-and-ramp-integration).
