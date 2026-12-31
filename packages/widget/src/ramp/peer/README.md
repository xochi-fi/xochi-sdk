# Peer discovery and preview

The standalone exports `fetchPeerCapabilities`, `normalizePeerQuotes`,
`normalizePeerMakerEvidence`, and `previewPeerOffer` live in the trusted widget
runtime. The discovery exports do not execute payments or retain
provider payloads. The S5 maker adapter described below wires them into S4
and owns maker protocol and account semantics.

The dependency is exactly `@zkp2p/sdk@0.15.0-rc.11`, matching the approved
compatibility example. No Cash dependency or second SDK graph is introduced.
`peerConfiguration` validates the SDK's Base USDC address, chain and decimals;
symbols cannot establish identity. The SDK environment selects the matching
curator, escrow and V4 orchestrator. Staging still settles on Base chain 8453.

## Buyer

Discovery and preview use cancellable fetch reads of the pinned SDK’s V3
best-by-platform and exact-quote endpoints with eligible Buyer TEE quotes. The live response must
match Base USDC identity/precision, requested fiat, exact amount, recipient,
rail/payment method, deployment and expiry. Canonical USD money uses the
provider's **six-decimal quote precision**, not the rounded formatted string
(e.g. `25996971` USD atomic = USD 25.996971). The SDK's exact-fiat request takes
an exact decimal string; exact-token requests take atomic strings. Buy requests
USD only. No money passes through a JS number.

A quote establishes **only the exact requested amount**. Offers have singleton
minimum/maximum bounds on the quoted side; the implementation never infers a
wider corridor from a quote or static metadata. Request another quote to change
amount or exact side. Provider expiry is capped at 30 seconds locally; malformed,
undated or expired responses fail closed. A long provider TTL never extends
the local 30-second freshness window. Explicit user
region constraints remain unknown for buyer quotes: the SDK request has no region
eligibility field, and a fiat's `countryCode` cannot prove a user's eligibility.

A preview rechecks the complete request binding (including recipient/region),
availability, asset and bounds, then obtains fresh data. All successful previews
get new widget-minted quote IDs. A changed capability revision returns
`quote_changed` **with a replacement preview**, which requires a fresh review;
it never silently accepts the prior quote. Revisions include sanitized economics,
provider expiry and request identity. There is no execute function here.
Discovery and preview are public reads: they quote on mobile web and without the
Peer extension. Readiness is checked at checkout (`approve`), where mobile web
gets `peer_desktop_extension_or_app`; the SDK has no Peer app handoff. Mobile
detection cannot be overridden by a host flag; a host can also narrow checkout
with `mobileWeb: true`. This implementation
does not start intents or present held payouts as confirmed settlement.
Disclosure codes include the expired/unverifiable fiat refund limitation.
Extension/payment interaction remains required; a fresh available quote is not
an assertion that a payment has been made or approved. Required dispute stake
is represented as `setup_required`.

## Payout currencies

`payouts.ts` decides what Cash out pays: `paysOut(rails, rail, currency)` needs the
currency in the app's catalog entry (`getPaymentMethodsCatalog`: data bundled in the
pinned SDK, not a live read) and the pair in `PAYOUTS`. `PAYOUTS` names each app
per currency, so an app an SDK update adds stays closed until it is named there. For
EUR and GBP, name one once its encoding is checked as below.

| Currency | Bytes32 (keccak256 of the ISO code) |
| -------- | ----------------------------------- |
| USD      | `0xc4ae21aa…d16a29e`                |
| EUR      | `0xfff16d60…2ca6b907`               |
| GBP      | `0x90832e2d…a5e42e67`               |

Checked read-only against Peer production on 2026-12-26, for Revolut and Wise only:

- Rates are fiat per USDC with 18 decimals in every currency, and curator quotes
  carry fiat in six decimals. `PaymentVerified` amounts are in minor units. Of the
  last 60 fills of each of the six app and currency pairs, 55 to 59 paid exactly
  `released USDC * rate`, rounded up to the minor unit (`payouts.test.ts` pins one
  per pair checked).
- `getDepositCurrencyListed` is true on live deposits for all six app and currency
  pairs, and an `eth_call` of `createDeposit` with the pinned SDK's calldata
  succeeds for all six.
- The Revtag and the Wisetag carry no currency: a deposit has one payee hash per
  app, whatever currencies it lists.

No real EUR, GBP or Wise cash-out has been made from this widget.

## Maker boundary

The default reader discovers candidate platform names only from a fresh live
Peer response. It never treats buyer availability/rates or the packaged rail
catalog as authorization to create a maker deposit. Without authoritative maker
evidence, every candidate remains `availability_unknown` with a bounded code.
No live platform names means no maker offers.

S5 can provide the trusted `reads.makerEvidence(intent, rail, user)` callback.
It must **perform new provider/protocol reads on each invocation** and return only:

- `observed_at`, `valid_until`, `rail`, the intent's `currency`, `chain_id`, `asset_id`,
  `decimals: 6`, and the exact `region` constraint (or omit when unconstrained).
- An exact positive net fiat-atomic/USDC-atomic `rate: {numerator, denominator}`,
  including all fee effects, from a current oracle/provider observation.
- `bounds: {minimum, maximum}` in USDC atomic units: what one buyer may take of this
  order, never over the wallet's balance.
- An explicit `fees` array of `{code, atomic}` in USDC units, including an empty
  array only when a live read establishes no fees.
- Optional `pricing_revision`, a bounded digest of public oracle configuration, for
  detecting changed pricing policy independently of observation timestamps.
- `credential: "verified" | "missing" | "unknown"` and, for verification,
  `wallet` matching the public connected user. The callback retains all payee and
  credential identifiers locally and never includes them in its return value.

All inputs are revalidated. Evidence expires after at most 30 seconds, must
match rail/currency/asset/region/wallet, and must include coherent positive live
bounds/rate. Missing connected user or seller credential is `setup_required`
when the other evidence is established; unknown credential state or any other
unproven prerequisite remains `availability_unknown`. Buyer quotes cannot
populate this port. These are trusted I/O dependencies, not caller-authored UI
capabilities; do not bridge them or substitute static/cached data.

`indicative` lists the payout of every offer whose evidence holds, those waiting
for seller setup included, so setup can show it. `estimates` stays the available
offers only: nothing in `indicative` may be previewed or confirmed.

Maker preview is an **estimate, never a locked rate or guaranteed fill**. The
result wrapper has `estimate: true`, and disclosure codes include
`maker_estimate` and `asynchronous_partial_fills`. Cash proceeds round down and
required USDC rounds up using bigint rational arithmetic. The maker adapter below
establishes execution pricing, approvals and lifecycle separately.

The selected SDK README states that its readiness reader verifies the V3
manifest only and that V4 readiness awaits a new manifest (lines 560–561).
These functions use the SDK's validated deployment identity and live quotes;
they do not claim full V4 manifest certification. The default maker reader below independently supplies on-chain and public-indexer
evidence; keep the V4 manifest-certification limitation in release review.

## Fixture and opt-in probe

`fixtures/usd-best-by-platform.json` was recorded from the public production
curator on 2026-11-16 using a public burn address and an exact 25 USDC request.
Only allowlisted economics, deployment/token identity, currency, platform and
expiry were retained. The recipient is the synthetic public burn address;
no provider IDs, payment handles, sessions, credentials, proofs, raw responses
or errors are recorded. Unit tests pin their clock relative to this expired
recording and use in-memory read implementations. Maker gate tests use explicit
synthetic evidence, not a claimed live maker capability recording.

Build prerequisite workspace packages and the widget, then opt in explicitly:

```sh
npm run build -w @xochi/signer
npm run build -w @xochi/client
npm run build -w @xochi/widget-lib
npm run build -w @xochi/widget
# Public address only; never a wallet key or provider session.
PEER_WALLET_ADDRESS=0x000000000000000000000000000000000000dEaD \
  npm run probe:peer -w @xochi/widget -- --live
```

The script prints only normalized USD/Base USDC offers for both directions.
The burn-address probe is read-only and does not establish a real user's setup.
The default maker reader intentionally prints unknown availability. Optional
`PEER_ENVIRONMENT` and canonical `PEER_USDC_ATOMIC` narrow the request. No request
is made without `--live`; CI never invokes the live probe.

## Maker execution (S5)

`createPeerOfframpProvider({io, discovery, store})` implements `RampProvider` for
`offramp`. Use it with S4's `createRampClient`. The discovery reader must supply
fresh maker evidence as described above; `io.readiness` independently checks the
oracle/feed pause, identity attestation and seller setup. PayPal and Alipay
would always require attestation; Cash out offers neither ("Payout currencies"), so
`IDENTITY_RAILS` only guards against adding one there by itself. Unknown seller setup fails closed. An explicit Seller
Autopilot/credential refusal becomes `setup_required` on subsequent discovery,
with `capability_unavailable` in the bounded ramp snapshot and `setup_required`
as the safe `orderStatus().reason`; no exception text escapes.

The separate `createSDKMakerIO` port accepts only registration and unsigned SDK
preparation methods. Registration uses the SDK's `POST /v2/makers/create` path;
creation reuses its private payee hash. The handle is sent as Peer hashes it
(`peerPayeeId`). Revolut and X Money: without a leading `@`, lowercased (Peer
answers a Revolut `@name` with `revolut_profile_not_found_for_name`, 404, and
`/v2/makers/validate` refuses `NAME`; X Money's connect step hashes the bare
lowercase username). Wise: the personal Wisetag without a leading `@`, case kept,
and never sent with whitespace, `/` or another `@` in it; Peer needs no attestation for it, but refuses a tag Wise cannot find ("Find me by
Wisetag" off) and an email. PayPal: the email lowercased, as its seller credential
hashes it. Chime: the ChimeSign lowercased with its leading `$`, added when missing
(`/v2/makers/validate` refuses it bare or with capitals). Peer takes nearly anything
after the `$`, so `payeeError` refuses spaces, `@`, `/`, `:`, a second `$` and anything
but printable ASCII. For every app it refuses control and format characters.
Other rails: as typed, trimmed.

Payee hash: a deposit pays whoever its payee hash names, and Peer returns that hash
at registration. For Revolut and X Money it must equal `peerPayeeHash` of the account
as sent, or nothing is prepared. For Wise, Chime, Cash App and Zelle the rule is
unverified, so Peer is trusted for the hash until a known registration confirms it;
also for Venmo, whose hash covers a numeric id the widget never sees.

Approval encodes an exact Base USDC ERC-20 allowance
for the environment's escrow. Partial withdrawal uses `removeFunds.prepare`; full withdrawal uses `withdrawDeposit.prepare`. Execution
terms (purchase limits and an 18-decimal market rate) must come from the trusted
read layer, with an explicit expiry. No catalog limit or buyer rate authorizes a
maker transaction. USD is encoded as a fixed rate; EUR and GBP as the oracle config
the pinned SDK holds for them, with a floor ("Market rate" below).

`createLivePeerOfframpProvider({publicClient, sdk, wallet, environment})` supplies
production read implementations using the existing runtime's Base 8453 viem
PublicClient and the unauthenticated public indexer (staging selects its indexer).
No approved-key maker API is used. S2's public quotes discover candidate rails;
the default maker reader independently checks the chain, escrow/orchestrator pause,
wallet USDC balance and the market rate. An unproven region constraint remains
unavailable. The exact newly prepared deposit is simulated from the actual maker
before wallet handoff.

### Market rate

`marketRate.ts` owns the rate, its floor and its refusals. Every app and currency
sells at the market rate, with no premium:

- EUR and GBP follow the Chainlink feed on Base that Peer's escrow reads. The escrow
  recomputes the rate when a buyer starts, then locks it for that buyer. The deposit's
  floor is 1% below the rate shown, and the review shows it as `Minimum`.
- USD is 1 USDC = 1 USD, fixed. No feed is read.
- A feed older than 24 hours by the block's clock (Peer's own limit), or more than 3% from its reading a
  day earlier, is refused before signing. GBP posts about once a day, so it can be
  briefly unavailable just before a late post. After signing, a feed that stops
  pauses new buyers; the floor does not take over. Withdrawing needs no rate.
- One buyer takes at least 1 USDC (the whole order if smaller) and at most the whole
  order. A buyer can leave less than 1 USDC, which no one can then buy: `Minimum` is
  for the whole order sold.
- `retainOnEmpty` is set: without it the escrow closes a deposit left with 0.1 USDC or
  less (`dustThreshold`) and sends that leftover to Peer. With it the leftover stays
  the user's to withdraw. A leftover Peer kept from an older order (`CLOSED` with an
  amount in the index) is `swept`, never `withdrawn`.

Checked read-only on 2026-12-26 by simulating this code's own calldata on Base for
all six app and currency pairs: created, the escrow's rate equal to ours, the floor as
encoded, and EUR and GBP paused 25 hours later. Chime in USD: created, rate equal to ours.

Call `setupOwnAccount(rail, account, "own_account")` as an explicit trusted setup
interaction before the first executable preview. It registers with the curator and
keeps the account/hash in provider-private memory until reload, for every order. Successful registration is
required; an explicit Autopilot refusal stays `setup_required`. Venmo, Cash App,
PayPal and X Money also need Seller Autopilot: the default transport reads Peer's
public status for the registered payee hash (`GET
/v2/makers/{rail}/{hash}/seller-credential/status`) and is ready only on `active`
(`inactive`/`missing` stay `setup_required`; an unreadable answer is `unknown`, i.e.
temporarily unavailable), so registration alone never enables those deposits.
`sellerSetup(rail)` then names the step left: `connect` (Venmo and X
Money on production: `connectSeller` opens Peer's hosted mailbox connect page from
the user's click) or `peer_app` (finish in app.peer.xyz; the UI rechecks on
return). Re-enter account setup for a new cash-out after a runtime reload;
existing deposits resume entirely from their chain mapping without any payee input.

The default receipt reader compares sender, chain, target, calldata and value
against the unsigned plan and extracts the deposit ID from that escrow's confirmed
creation event. Unknown receipts stay pending. Reload recovery independently checks
the creation transaction/receipt. Deposit status reads compare chain balances and
active intents with indexed fills and withdrawals. A part the seller released by hand in
Peer's app (`MANUALLY_RELEASED`) is a fill too, with no fiat amount. ProtocolViewerV4's
available liquidity excludes unavailable reservations. Indexed balances and totals
must agree exactly; disagreement or missing data yields `in_doubt`. The reader caps
history at 1,000 rows and fails closed if truncated, rather than guessing a terminal
state. Indexer 429 responses honor `Retry-After` without automatic retries or sleeps;
other HTTP/GraphQL errors return bounded unavailable/in-doubt states. Raw responses
and errors are never logged or returned.

The lower-level `createPeerOfframpProvider` and `createSDKMakerIO` retain injected
ports for deterministic tests or another trusted runtime. Their read contract's
`remaining` includes active-intent reservations; `unmatched` excludes reservations
and fees. `filled` is gross USDC debited by verified fills, including protocol fees.
Remaining + filled + withdrawn must equal the original deposit. Payment-pending
intents are never fills.

The trusted UI/wallet sequence is:

1. Complete explicit own-account setup when required, then discover, preview and review the `maker_estimate` and asynchronous partial-fill
   disclosures. The estimate is approximate, never a locked rate or ETA.
2. Call `setOwnAccount(operationId, account, "own_account")` with the user's own
   payment account, then explicitly approve the preview through the ramp client.
   Third-party payees are out of scope; this declaration is not a technical ownership
   attestation for rails that do not provide one.
3. `interact` prepares one named wallet action. `takeUnsignedPlan` returns it once
   for explicit review/signing by the caller's wallet and immediately records
   uncertainty. Actions are `approve_usdc`, `create_deposit`, or `withdraw_unmatched`.
   No method broadcasts, signs or receives a private key. Wallet calldata is
   wallet-only material; never forward it through host callbacks or bridge events.
   The wallet must match the plan's public `account` sender before signing.
   After approval every `interact` and `takeUnsignedPlan` reads the estimate
   again, lapsed or not. The same `capability_revision` (rate, bounds, fees,
   seller) continues under the new window with no prompt. Changed terms park
   the order in `action_required` with no plan: `takeUnsignedPlan` throws
   `MakerEstimateChanged`, `orderStatus().estimate` carries the new public
   figures and their `capability_revision`, and
   `acceptEstimate(operationId, capabilityRevision)` adopts exactly those
   figures after the user confirms (another pending estimate is refused). The next step is then prepared on them. An estimate that lapses
   before approval still fails `quote_expired`, because the review redoes it.
4. Report the public transaction hash with `recordSubmission`, then reconcile
   `check_status`. Only an uninterrupted direct approval continues automatically
   to deposit preparation. A recovered or smart-wallet approval waits for a new
   click. The estimate and allowance are checked again before preparing a deposit.
   On Base the smart-wallet path requires a single successful EntryPoint v0.7
   operation, exact USDC approval and sufficient current allowance. It recognizes
   a single `execute` or Ambire `executeBySender` with an optional smaller USDC
   transfer to Ambire's fee collector under its pinned paymaster. Other calls
   stay unconfirmed. Approval inclusion must fall within 30 minutes of wallet
   handoff, even if the status check happens later.
   A pending approval survives hiding the mounted panel with the same wallet.
   When the reply was lost, "Resume approval" reopens the form without
   replaying its attention alert on tab return or prompting the wallet.
   Reloading loses the private approval context. A hash alone cannot restore it.
   If the wallet definitively rejected before broadcast, call
   `recordWalletRejection`; a missing hash alone is never evidence of rejection.
5. Poll `orderStatus` to rebuild `awaiting_buyer`, `matched`, `delivering`,
   `delivered`, or `returned`. Pending phases map to `processing`, verified complete
   delivery to `completed`, and withdrawal/partial-fill plus return to `refunded`.
   A returned order may already have verified partial fills; it is not a reversal
   of those payments. Unknown status maps to `in_doubt` with reconciliation only.
6. Review a distinct withdrawal amount and call `prepareWithdrawal` with a new
   command context. Its unsigned plan requires another explicit wallet approval.
   Active intents block full closure but permit the unmatched partial amount;
   funds/reservations are checked again at wallet handoff. A rejected full close
   returns bounded `active_intent_blocks_withdrawal` in the safe order reason.

`PeerMakerPrivateStore` keeps transient registration data and command receipts in
module-private memory with no public mapping accessors. The live factory also uses
a dedicated browser localStorage key scoped to wallet + Base chain + escrow,
separate from public activity. Its strict allowlist persists **only** operation
reference, escrow address, deposit ID, creation transaction hash and leg revision.
An Ambire deposit is recoverable on Base from one successful EntryPoint v0.7
operation with the exact escrow call, matching creation, payment method and
currency events, full USDC escrow movement and a separate verified wallet fee.
EUR and GBP use the same pinned Chainlink adapter. The call encodes the
feed address and inversion as two ABI words. The event packs the feed
address, decimals and inversion into 22 bytes. Both must match independently.
Mining must fall within 30 minutes of the original handoff. A later check does
not expire the evidence. Reconciliation, including after reload, only reads.
The normal indexer and escrow checks still gate status and withdrawal.

The current session checks the private plan and payee hash. Reload needs the
original protected transaction hash and matching open Activity row in the same
wallet and storage context. If a wrapped creation was still unverified at
reload, even an exact escrow observation cannot prove the original payee or
quote. The provider returns only an in-doubt snapshot with Check status and
an ephemeral `escrowObserved` flag. It creates no command entry, stores no
derived deposit ID and infers no buyer, payout or withdrawal rights. Existing
verified IDs still require a matching creation and normal status checks.
A missing hash can be attached for a wrapped deposit only while the original
plan is live. Direct deposit recovery still supports attachment after reload. No intent, preview, payee/account/hash,
identity, credential, proof, wallet signature or raw response enters storage.
Entries are removed on confirmed final delivery/withdrawal. Corrupt or inaccessible
storage fails closed; the live factory requires durable storage.

The provider leg revision's odd parity marks an unresolved withdrawal wallet
handoff. Reloading such an entry exposes reconciliation only, and cannot prepare
another withdrawal. Reattach the known current wallet transaction hash via
`recordSubmission(operationId, "withdraw_unmatched", hash)` to reconcile the
matching escrow withdrawal receipt before unlocking recovery. Creation/deposit
handles are always rebuilt from public protocol data inside the provider; a
sanitized public snapshot alone never authorizes deposit recreation. Public
snapshots contain only the widget-minted operation reference and bounded states
and codes; `orderStatus` adds only safe phase/reason enums.

The in-memory maker/SDK implementations exercise the same ports without signing,
network calls, sleeps or mocking libraries. They use the sanitized recorded S2
quote fixture for candidate rails and explicitly synthetic maker facts; they are
not evidence of live seller eligibility or an executed cash-out. No live deposit
was performed. Staging is Base mainnet and requires coordinator approval before
spending, with at most 2 USDC for the approved check.

## Cancellation, estimates and host environment

Pass `signal?: AbortSignal` in discovery/preview options. Cancellation aborts the
underlying fetch (or is forwarded to custom read ports), rejects with
`PeerReadAborted` (`name: "AbortError"`, `message: "peer_read_aborted"`), and never
returns offers, estimates or a preview. Provider errors and cancellation reasons
are never forwarded. Custom ports should honor their optional signal too.

Discovery `estimates` contains only fresh available offers, linked by `offerId`,
with `pay`/`receive` RampMoney, fee codes and RampMoney, `observedAt`, and
`validUntil`. Estimates come from that same live read, never catalog metadata;
maker estimates remain approximate. No provider fields enter these estimates.
Capability revisions bind live economics and server expiry, while the local
30-second freshness cap stays separate from revision identity.

Hosts select `configureWidget({ ..., peerEnvironment: "production" })` (default),
`"preproduction"` or `"staging"`. Development mode does not change this default;
non-production requires explicit configuration. Staging still uses Base mainnet.
The Peer entry imports its declared `reflect-metadata` dependency before the SDK;
its side effect is preserved in package metadata. After building the widget, run
`node scripts/verify-peer-consumer.mjs` at the repository root to verify the public
entry builds and executes in a fresh browser realm without consumer polyfills.

### Maker read cancellation and public order totals

Maker `capabilities(intent, signal)`, `preview(intent, offer, signal)`,
`status(operationId, signal)` and `orderStatus(operationId, signal)` accept an
optional `AbortSignal`. Maker approval, interaction, recovery, unsigned-plan
handoff and withdrawal preparation also accept a trailing signal for their reads.
The trusted read port accepts it for readiness, allowance,
reconciliation, deposits and mapping rebuilds; execution-term/oracle and indexer
reads accept it too. Aborts reject with the bounded `AbortError` and never return
offers or order state. Default quote, indexer and HTTP/fallback RPC requests bind
the signal to their actual network transport. A custom RPC transport must provide
`MakerPublicClient.withSignal(signal)`; unsupported transports fail closed for
cancellable reads. Concurrent requests have independent transport scopes.

`orderStatus` adds optional `amounts` containing canonical Base USDC atomic strings:
`deposited`, `filled`, `reserved`, `withdrawable`, and `withdrawn`. These come from
the same validated chain/indexer facts used for the phase and withdrawal checks.
`filled` is the gross debit for fiat-verified fills (including protocol fees), never
pending fiat; `reserved` includes active intent reservations and reserved fees.
The invariant is `deposited = filled + reserved + withdrawable + withdrawn`.
Totals are absent before confirmed creation or while state is `in_doubt`, rather
than exposing stale values. No payee, buyer data or provider/intent identifiers are
added to this public result; generic `ramp/1` snapshots remain unchanged.

W4 follow-ups outside this adapter remain with their owners: setup-card prose is
W1 UI work, resume event deduplication is W4/S3 lifecycle work, and a production
wallet/curator/simulation check requires explicit approval for Base mainnet funds.
The default readiness reads continue to fail closed where authoritative seller
eligibility is unavailable; registration alone does not grant availability.

## Buyer execution (W2)

Trade/Buy uses `createRampClient` with a provider-private `createPeerOnrampProvider`
and SDK-backed `createPeerBuyerDriver`. Discovery/preview share the explicit widget
Peer environment setting. Chrome/Brave desktop readiness comes from extension
`getState()` plus the per-platform minimum extension version, checked at checkout
after the exact quote is shown. In a frame, a first-party host's extension serves
readiness, connect and capture over the frame bridge (`@xochi/widget-lib`
`peerExtension`); otherwise a missing extension offers "Open Buy" in a new tab
(`buyHandoff.ts`). Mobile web cannot signal an intent. Installing, connecting, signaling
(the "Hold to buy" hold) and capture each require their own named user action; the
extension opens synchronously from the capture button, before asynchronous S4
reservation work. Fulfillment follows the capture it confirms without another click
(its wallet prompt is the user's confirmation, and the review's steps name it); only a
capture this view started arms it, and a failed or unaccepted capture disarms it, so a
resumed purchase or a later "Check status" never prompts the wallet unasked.

Review binds the quote, exact economics, expiry, rail, currency and recipient.
Changing a bound field clears the review and approval; expiration also clears
approval. Submitted purchases stay pinned and freeze their input fields. Curator
signing runs before the wallet transaction, and its payee information stays in the
provider interaction. Buyer TEE capture is restricted to one active operation and
matched to its platform, lifetime, amount, currency and maker recipient. The amount is
the quote's exact fiat or the same rounded up to the currency's minor unit, which is what
the payment step asks for (no payment app sends 3.09119 USD; it asks for 3.10). Revolut
lists a sent payment as negative minor units ("-310"), only `COMPLETED` rows count, its
payee is matched by hash (`payeeHash.ts`: `keccak256` of the listed `recipient.username` against the intent's on-chain payee, as Peer's attestation proves it; handles compare as text only when no hash is known), and its proof carries the row's history `index`
(Peer's `includeMetadataIndex`). A message that yields no proof logs a bounded reason
code with per-reason counts and the currency codes seen, never amounts or payees.

A captured history with no single match ends the capture at once in phase
`choose` (snapshot `action_required`): the step names the reason in words
(`paymentMissText`: "Paid in SGD, not USD.", "Paid to another account, not {payee}.") and lists
up to five payments sent since the order, newest first, in any amount or currency,
as Peer's own app lists them. The buyer's pick becomes the proof (`choosePayment`)
and fulfillment follows in the wallet without another click; Peer's attestation
decides whether it pays the order (a wrong currency costs 3%). "Capture again"
reopens the extension. The list lives only in the runtime's memory, never in a
snapshot, summary or event, and carries no params or session material to the view.
Only rows the capture's own session can prove are listed, and a pick after that
session lapsed is refused ("Capture again"). Two exact matches read as ambiguous.
When fulfillment fails before anything reaches Base (Peer's attestation refuses the
proof, reported as `attestation_refused`, or the wallet check refuses the
transaction, `fulfill_not_sent`), the order stays open in `choose` with that reason,
so the buyer can capture again. A wallet "no" keeps the proof: "Confirm payment".
PeerAuth answers a capture once, so a result that proves nothing (no match and nothing to pick, an extension error) ends the capture at once in `choose` with its reason and "Capture again". A capture with no message in its window stays in doubt with its reason. A purchase finished or closed in Peer's own app settles from any status read, the payment step's 30 s reads included. A closed intent (zero owner on-chain) is looked up in Peer's indexer. A named fulfillment is adopted only when its receipt holds this intent's fulfillment, then passes the widget's own checks (bought, held or released). A pruned one ends as expired. Closed but unlabelled is `settling`: unconfirmed, and not dismissible for `CLOSED_SETTLE_MS` (an hour) after it was first seen closed. Past expiry and still open, it ends as expired only if no capture was ever opened and it was not resumed; otherwise it stays unconfirmed, since Peer can still fulfill it until it is pruned. Each reason comes with "Email Peer support": a
`mailto:support@peer.xyz` with the order link
(`https://app.peer.xyz/explorer/buy/<intent hash>`, public on Base) and the issue,
as Peer's app writes it. A cancel from the widget is the buyer's choice: the host
hears `ramp:terminal` with `outcome: "cancelled"` and no failure report, and
Activity shows "Cancelled".

Fulfillment then checks the live on-chain intent binding again. Capture and fulfillment
use `https://attestation-service-staging.zkp2p.xyz` in staging and
`https://attestation-service.zkp2p.xyz` in production and preproduction.
Fulfillment uses no fallback endpoints.

Only a successful, confirmed fulfillment receipt with the exact reviewed USDC
transfer can complete a direct payout. Deferred payouts remain `processing` with
`payout_state: "held"`. A closed StakeVault lock is ambiguous (release or dispute),
so release additionally requires a confirmed protocol `ProtectionReleased` receipt
and the exact vault-to-recipient USDC transfer. No optional route can start while
held. Long-range RPC log limitations produce uncertainty instead of completion.

The provider retains payee data, intent hashes, encrypted captures and proofs only
in transient memory. S4 stores sanitized summaries and receipts; S3 emits only
frame-minted `rampRef` and bounded lifecycle states. An interrupted operation is
reconciled, never recreated automatically (see "Recovery (W3)"). No Peer credentials, Privy login or wallet keys are
accepted by this integration.

### Payment step

The payment step shows "Pay exactly {amount} to {payee}", then the rules and the cancel:

- **Rules:** one warning line ("USD only. No card. Late: no refund.", "No card" where the rail has a payment link) and the full list from
  `paymentGuide.ts` behind its info button: your own individual account, before expiry,
  exactly the amount in one payment and the rail's currency, any fees on the buyer, no
  refund if late, plus each rail's own rules (Revolut: pay from the balance in the app,
  no card on the link, no currency conversion (Peer deducts 3%), no Business, Kids & Teens,
  or joint accounts). The list opens upward over the rows above it, full width, and
  never covers Capture. Peer's SDK ships send rules only for Zelle banks, so these come
  from Peer's own payment screen. Add to a rail's list; never drop from it.
- **Consent:** paying is the consent. There is no checkbox, so no extra click.
- **Payment link:** a link and a QR code button beside it appear only where the link
  format is confirmed. Today that is Revolut, `https://revolut.me/{handle}`.
- **Readiness:** Capture opens the extension only after a readiness check under
  `READINESS_FRESH_MS` (30 s) old. While the step shows, the check runs at once, every
  20 s and on coming back to the tab, so a missing, disconnected or outdated extension
  is named before the buyer pays (`setupCopy.ts`, with "Connect Peer extension" or
  "Check again"), and a check that went stale is redone from the press
  (`captureBlocker`). While Peer is open the step says "Sign in to {app} in the tab
  Peer opened."
- **Capture from the extension:** PeerAuth (0.7.15) accepts a buyer-TEE capture from
  any site the buyer connected, with the production attestation service (staging
  attestation only from Peer's own pages). It opens the rail's website (Revolut:
  `app.revolut.com`), where the buyer signs in, and answers with the last 20
  transactions within its 15-minute deadline, which `PEER_CAPTURE_WINDOW_MS` matches.
  Revolut hides a row missing a field (card payments, top-ups) and proves a payment by
  `originalIndex`, its place in the whole list, which the frame bridge carries. A row without it is refused, never guessed. An extension error ends the capture at once (phase `choose`, "Capture again").
- **Cancel:** "Cancel order" cancels the intent on Base with one wallet transaction
  (`cancelIntent`), after checking the live intent belongs to this wallet. A cancel
  forfeits any payment already made, so the safety rules are strict:
  - **Confirm:** it takes a second, explicit press ("Yes, cancel", described by "Only if
    you haven't paid"). This is Buy's only extra click.
  - **When offered:** only while the intent is open and the buyer cannot have paid.
    That means never once a capture was opened in Peer (even one that failed), never
    on a purchase resumed after a reload (an earlier page may have shown the payee),
    and never after capture, proof or fulfillment.
  - **Point of no return:** just before the wallet may broadcast, the driver writes a
    cancel marker to the resume storage. The marker is keyed by a digest, never the
    intent hash. While it exists, no page reveals that intent's payee: a reload, a
    read already in flight, and another open tab (whose status reads stop reporting the
    intent as pending) are all covered. Only the user's own refusal (4001) removes it.
  - **While cancelling:** the page hides the payment instructions and reads
    "Cancelling".
  - **Unconfirmed cancel:** any other wallet or confirmation error leaves the purchase
    in doubt ("Cancel sent. Don't pay. Check status."), never payable here again.
  - **Re-arming:** an armed confirm is disarmed when the buyer returns to the page
    (from the payment app, where they may have paid).
  - **Confirmed cancel:** the purchase is closed for good, and a later status read does
    not revive it. The closed snapshot goes through the client, so S4 records it.
  - **Activity:** the host lifecycle still reports a cancelled purchase as a failed
    terminal leg, the same as "Didn't pay. Close", because the ramp contract has no
    cancelled state.
- **Fit:** the step fits the desktop frame without scrolling
  (`rampFit.browser.test.tsx`), and every target keeps a 44 px hit area.

### Peer API auth: wallet signatures (`walletAuth.ts`)

Curator's `POST /v3/sign` requires auth (HTTP 401 "Missing or invalid authorization
header" without it; observed 2026-11-16 and 2026-12-13 with
`node packages/widget/scripts/probe-peer-sign.mjs --live`). The widget uses Peer's
wallet-signature auth
([server-side integration](https://docs.peer.xyz/developer/server-side-integration)),
not a Privy login. Each request carries `X-Peer-Wallet-Address`,
`X-Peer-Wallet-Expires` (now + 240 s; Peer allows at most 300) and
`X-Peer-Wallet-Signature`, an EIP-191 `personal_sign` of:

```
Peer API request v1
Audience: peer-prod
Wallet: <lowercase address>
Method: <METHOD>
Target: <path and query, exactly as sent>
Body SHA-256: <lowercase hex of the exact body sent; empty string when none>
Expires: <the header value>
```

LF-joined, no trailing newline, no `Authorization` header. Peer accepts each
signature once, so there is no session to reuse: every authenticated request is one
wallet prompt, and the widget makes as few as it can. Only production's audience
(`peer-prod`) is documented; other environments decline at checkout. Peer supports
EOAs only: before Peer's first prompt (and again before enrollment's) the driver reads
the wallet's code, and a contract wallet stops with "Peer doesn't support smart
wallets" (`peer_contract_wallet`). An EIP-7702 delegation designator (`0xef0100` +
address) still signs with the account's key and proceeds. A contract wallet never
reaches enrollment, so it never starts the extension capture.
Peer's error message is never surfaced, only its status and a bounded `errorCode`.
The wallet's chain and address are checked before any Peer prompt.

Prompts per purchase:

- Enrolled wallet and rail: one `personal_sign` (`/v3/sign`), then the
  `signalIntent` transaction.
- Not enrolled: `/v3/sign` answers `403 intent_identity_required` (that prompt is
  spent; Peer has no unauthenticated enrollment check, and a signed
  `GET /v3/identity` would cost the same prompt for every purchase). Buy shows
  "Verify your account in Peer" with **Verify in Peer**, which, inside the click,
  asks the extension for a `register_<rail>` `buyerTee` capture of the buyer's own
  payment account. The capture goes to the attestation service's `POST /identity`
  bound to this wallet (no prompt); its signed output must name this rail, action and
  wallet, and is submitted unchanged to `POST /v3/identity` (one prompt). The refused
  checkout is terminal, so Buy starts a fresh quote; that purchase then takes the
  single `/v3/sign` prompt. Enrollment lasts until the attestation's `validUntil`;
  Peer refuses with the same 403 after it, and the same step renews it.

Peer's service fee arrives signed: `/v3/sign`'s `intentData.referralFees`, each fee an
18-decimal fraction of the signaled amount (`10n ** 16n` is 1%), and `signalIntent`
must carry them exactly as signed. Production quotes show it as `fees.zkp2pFee`
(2.95% on 2026-12-14), with `signalIntentAmount` less that fee equal to `tokenAmount`.
`signedReferralFees` accepts the signed list only when it leaves the buyer exactly the
reviewed USDC (the amount fulfillment checks), with well-formed non-zero recipients,
at most four entries, and signed amount, rate, deposit and recipient matching the
quote. Signed integers are compared as numbers: a JSON number agrees only while it
is a safe integer (a larger one was already rounded by `JSON.parse`). The signed
list is `intentData.referralFees`; the top-level `referralFees` is not what Peer
signs (a list the request sends is "checked but never signed") and is read only
when `intentData` has none, as Peer's SDK does.

The signed fees must leave the buyer at least the reviewed USDC. A third party's fee
or a larger fee leaves less and is refused before the wallet transaction
(`quote_changed`). So is an empty signed list where the quote charged a fee (a changed
response, and Peer's signature would not cover it). A smaller fee or per-entry
rounding up leaves more and is accepted. The payout check after fulfillment accepts at
least the reviewed USDC, and a held payout must equal the fulfilled amount.
The console logs one plain string with the compared amounts and fee fractions, never
an address: `Peer signed intent refused {"reason":"delivered","amount",...}`, or
`Peer signed fees leave more than quoted {...}`.

Enrollment covers rails with a documented standalone identity action (`venmo`,
`paypal`, `wise`, `cashapp`, `alipay`, `revolut`, `chime`, `monzo`, `xmoney`). Zelle's
is bank-specific, so a Zelle refusal declines. The capture's public params come from
Peer's identity template (Wise's `PROFILE_ID`; most have none); an ambiguous capture
is ignored. The extension capture itself could not be exercised here (it needs the
Peer extension and a real payment account): it follows Peer's documented contract.

Live check: `/preview-buy-live.html?live` (docs/ramps.md) drives Buy against
production with a throwaway, unfunded local key and a stub `window.peer`. On
2026-12-14 discovery and the exact quote returned 200 and the wallet-signed
`/v3/sign` returned `403 intent_identity_required`: Peer accepted the signature
scheme. A funded end-to-end run needs the Peer extension, an enrolled payment account
and explicitly approved Base mainnet funds (Peer has no testnet).

Payment instructions: Peer reveals a payee only to the wallet that owns the intent, so
`/v3/sign` carries no `offchainId` (2026-12-22, docs.peer.xyz server-side
integration). The driver reads it as one wallet-signed
`GET /v2/makers/intent/{intentHash}`, the documented owner route. A non-owner wallet
gets `403 intent_owner_is_not_linked_to_the_authenticated_caller`. The answer's
`responseObject.offchainId` is assumed to be the handle (the shape is undocumented). It
is refused if Peer's `hashedOnchainId` or `processorName` name another payee or rail.
A refusal logs `[xochi-widget] Peer intent payee refused` with the reason and
`responseObject`'s key names only. Never use `GET /v2/makers/{rail}/{payeeHash}` for this: that route needs a
Peer API key, and it answers wallet auth with `401 maker_details_require_authentication`
(the first live Buy, 2026-12-22).

- **Fresh purchase:** right after the intent confirms, with no extra click. The checkout
  shows the `reveal` stage ("Sign to see who to pay (3 of 3)").
  - **Payee check:** before the read, the driver re-reads the intent on chain and requires
    its recorded payee to be the quote's. Any other payee shows nothing and leaves the
    purchase in doubt. A failed intent read leaves the check to **Check status**, which
    re-reads the intent first.
  - **Indexing wait:** Peer accepts each signature once, so a refused read cannot be
    resent. The driver first polls Peer's public indexer (no signature) until it lists
    the intent (at once, then after 1.5, 3 and 6 s: about 10.5 s at most), then shows
    the `reveal` stage and signs once.
  - **Timeout:** the read gives up after 90 s, so an unanswered prompt cannot hold the
    checkout. The purchase stays in doubt with its payee pending.
  - **Check status:** joins a read still in flight, or returns its handle, with no second
    prompt. A refused read, or a prompt left unanswered for 3 minutes (a dropped wallet
    session), needs a new signature on that click.
  - **Expiry:** a pending payee past the intent's expiry ends as expired.
- **Resumed purchase:** only when the buyer clicks **Check status** (owner-approved); see
  "Recovery (W3)".

A browser widget cannot avoid that signature. Quotes and `GET /v2/makers` return the
payee without one only for a Peer API key with maker-read permission, which a public
embed cannot hold. Moving the read behind a server that holds such a key would drop
the prompt.

## Recovery (W3)

Resume first re-finds the intent from the local checkpoint. When no checkpoint exists,
it falls back to the summary's public signal transaction (`signal_tx`):

- **Receipt:** it must hold exactly one `IntentSignaled` of this wallet's on this
  orchestrator, escrow, rail and currency, for at least the reviewed USDC (and with the
  checkpoint's exact terms when one is readable). The event is the proof, never the
  transaction's `from`/`to`: a smart account's go through a bundler and the EntryPoint.
- **Over only on a positive close:** the orchestrator's own `getIntent` reads a zero
  owner (one direct read, so a network error throws and stays unknown), and Peer's
  indexer says how. `PRUNED` (cancelled or expired) reads as over. `FULFILLED` is
  fulfilled, with the payout checked by `status()`. Anything else stays unknown: a
  lagging or failing indexer, or `MANUALLY_RELEASED`.
- **Open intent:** it resumes as active, with its on-chain payee revealed only when
  the buyer asks, and only when no checkpoint existed. A checkpoint that was read and
  rejected (another payee or other terms) is never overridden.
- **When over:** an over intent keeps its final state on screen ("Closed (cancelled or
  expired)...", with "Didn't pay. Close") but no longer blocks Buy (its summary is
  marked terminal).
- **Dismiss:** offered only for the connected wallet's purchase whose status is unknown,
  or that cannot load, and only when nothing says the buyer may still pay or prove it.
  That rules out a payee waiting for a read, a capture ever opened, a held proof, a
  fulfillment or cancel under way, and any action running in the steps view. It marks the summary `abandoned`
  (Activity: "Unconfirmed", "Dismissed. Don’t pay again.") and changes nothing on-chain.
- **Reopen:** until such a purchase is final, "Open purchase" on its Activity row clears
  `abandoned` (`undismissRampSummary`). Buy then resumes it with a status check and offers
  no new purchase meanwhile; one already under way in Buy finishes first.

`ramp/recovery/summaries.ts` keeps one sanitized summary per operation under
`xochi_local_ramps`: widget-minted `operation_id`, public bound wallet, rail id and
label, reviewed pay/receive, quote expiry, `submitted`, bounded leg state, terminal,
payout state and first held time. Strict schemas project every write and read; a row
with any other field is refused. S4's store keeps the snapshot and receipts.
`submitted` is written before the wallet boundary and never reverts on its own.

After a reload (or when the purchase view unmounts), Trade/Buy renders
`ResumeOnramp` for a summary no live runtime owns. A submitted operation is rebound
with `runtime.resume`, which calls the driver's read-only `resume(binding)`: the
production driver looks up the owner's intents in the Peer indexer by public wallet,
rail payment-method hash, currency and approval time, requires exactly one match (of
identical repeat buys, the one whose signal time no other checkpoint's window covers),
re-reads the live intent on chain. It never signs, signals or submits, and a resumed
operation has no signal function. A found active intent stays `in_doubt` (and so do
the automatic status checks on load) until the buyer clicks **Check status**: only
that click calls `runtime.revealPayment`, which makes the one wallet-signed payee read
(`revealPayee`, after the same wallet, chain and contract-wallet checks), keeps the
handle in provider memory and moves the leg to its payment step. The read is made
once per resumed intent; nothing on first load signs it (a fresh purchase reads its
payee once, right after the signal; see "Payment instructions" above).
Ambiguity, indexer lag or failure leave the leg `in_doubt`; `check_status` retries the
lookup. A captured proof is never persisted, so a purchase interrupted
after capture returns to its payment step with "do not pay again" copy and is
re-captured from the existing payment.

A purchase bound to another wallet cannot continue: the provider refuses a summary
for another `user`, and the UI names the original wallet. Only an unsubmitted
purchase may be abandoned; a submitted, unsettled one blocks new rails for its
wallet. Known limit: a purchase fulfilled after its intent left the indexer window,
or released manually by the maker, stays `in_doubt` here and must be checked in Peer.
