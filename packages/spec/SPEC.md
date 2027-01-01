# Riddler Xochi Protocol — SPEC

- **Spec version:** `0.19.0`
- **Status:** Draft (signature and fee layers are substantive and
  conformance-tested; transport defers to the server OpenAPI; the escrow
  envelope (§5.2) and its §2.3 pull binding are live on advertised corridors;
  solver sections are reserved)
- **Normative language:** the key words MUST, MUST NOT, SHOULD, SHOULD NOT, MAY
  are to be interpreted as in RFC 2119.

> The normative contract for the Riddler Xochi cross-chain intent venue. §2
> (Signatures) and §4 (Fees) are normative and conformance-tested: §2 by
> `conformance/conformance.json`, §4 by `fee/vectors.json` +
> `fee/schema.json`. §3 (HTTP) defers to the server-generated OpenAPI. §10
> (ERC-8262 provider protocol) is normative and conformance-tested by
> `erc8262/vectors.json` against `erc8262/provider-{discovery,evidence}.schema.json`.

---

## 0. Front matter

### 0.1 Versioning axes

- **SPEC version**: this document's SemVer. MAJOR = breaking wire or
  signature-construction change.
- **SDK package versions**: independent; declare a peer range on the SPEC.
- **XochiIntent domain `version`**: deployment-scoped (`XOCHI_EIP712_VERSION`,
  e.g. `"3"`, `"3-prod"`). Binds signatures to a deployment. Clients MUST read it
  from `quote.eip712.domain.version` and MUST NOT hardcode it.
- **Bump policy.** A server that advertises `spec_version` (§6) MUST advertise
  this document's version, so the two move in lockstep. A change confined to a
  companion RFC (each versions independently) or a documentation correction
  that moves no wire byte, signed struct, fee artifact or vector does not move
  the SPEC version. A wire refresh whose differ-BREAKING findings are all shapes
  the producer already serves, on routes no taker flow calls, with no taker
  signed struct, fee artifact or vector change, is a MINOR: this document then
  records a break the server made rather than making one.

### 0.2 Compatibility

| SPEC | XochiIntent domain.version |
|---|---|
| `0.1.0-draft` to `0.19.0` | `3` |

History: [CHANGELOG.md](CHANGELOG.md).

---

## 1. Roles & trust model

- **Taker**: creates and signs a `XochiIntent`; authorizes an origin pull.
- **Venue / Coordinator (Riddler today)**: quotes, matches, coordinates
  settlement, runs its own solver. MUST NOT custody user funds (§5.2).
- **Solver**: discovers, bids on, and fills intents. *(Protocol reserved, §7.)*
- **Settlement layer**: origin-pull → on-chain escrow → release on
  proof-of-fill, on the corridors the venue advertises (§5.2, §6); every other
  route settles by direct origin-pull.

**Custody statement (normative intent):** user principal MUST move only from the
user's wallet, into a non-custodial escrow, and out to either a proven filler or
(after a deadline) back to the depositor. The venue MUST NOT hold a key that can
move escrowed principal to itself or an arbitrary address.

**Permissioning phases:** allowlisted solvers → reputation-gated → open.
**Backstop:** the venue's own solver is the exclusive-window filler-of-last-resort.

---

## 2. Signature layer (normative, conformance-tested)

All signatures are EIP-712 typed-data unless stated otherwise. A compliant signer
MUST reproduce the `digest`, `signature`, and `signed_object` of every vector in
the conformance suite (§8) byte-for-byte, and `ecrecover(digest, signature)` MUST
equal the expected signer.

### 2.1 XochiIntent (v3)

Primary type `XochiIntent`, fields in exact order:

| # | Field | Type |
|---|---|---|
| 1 | `intentId` | `string` |
| 2 | `quoteId` | `string` |
| 3 | `wallet` | `address` |
| 4 | `recipient` | `string` |
| 5 | `fromChainId` | `uint256` |
| 6 | `toChainId` | `uint256` |
| 7 | `fromToken` | `string` |
| 8 | `toToken` | `string` |
| 9 | `fromAmount` | `uint256` |
| 10 | `toAmount` | `uint256` |
| 11 | `settlementPreference` | `string` |
| 12 | `deadline` | `uint256` |

- `recipient`, `fromToken`, `toToken` are `string` (not `address`) so a cross-VM
  (e.g. base58 Tron) value survives EIP-712 encoding. `wallet` stays `address`
  (the signer is always an EVM key, recovered by ecrecover).
- There is **no `nonce`** in the signed struct. Per-wallet replay is enforced by
  `intentId` atomicity server-side; the digest is always rebuilt from the
  server-persisted quote.

### 2.2 XochiIntent domain

```
EIP712Domain(string name, string version, uint256 chainId, bytes32 salt)
```

- `name` = `"Xochi"`.
- `version` = deployment-scoped (default `"3"`; override `XOCHI_EIP712_VERSION`).
  Clients MUST take it from the quote, never hardcode. Domain-version history:
  `1 → 2` added `recipient`; `2 → 3` retyped `fromToken`/`toToken` from
  `address` to `string` (cross-VM base58 support) and removed `nonce` from the
  signed struct.
- `chainId` = the intent's `fromChainId`.
- `salt` = `keccak256(utf8Bytes(version))`, binding a signature to the
  deployment.
- **No `verifyingContract`**: the intent is verified server-side via ecrecover,
  not by an on-chain contract. Adding `verifyingContract` produces a digest the
  server cannot reproduce.

### 2.3 Origin-pull authorizations

The quote returns a `pull_authorization` the taker signs so the venue can collect
origin funds. Two variants:

**ERC-3009 `ReceiveWithAuthorization`** (USDC only):

```
ReceiveWithAuthorization(address from, address to, uint256 value,
                         uint256 validAfter, uint256 validBefore, bytes32 nonce)
```

Domain: `name`/`version` are the token's EIP-712 domain (per-chain; e.g. USDC is
`"USD Coin"`/`"2"` on mainnets, `"USDC"`/`"2"` on most Sepolias; see the
capability matrix), `chainId`, `verifyingContract` = the token contract.

**Permit2 `PermitWitnessTransferFrom` + `OriginPullWitness`** (any ERC-20):

```
PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,OriginPullWitness witness)OriginPullWitness(bytes32 orderId)TokenPermissions(address token,uint256 amount)
```

Domain: `name` = `"Permit2"`, `chainId`, `verifyingContract` =
`0x000000000022D473030F116dDEE9F6B43aC78BA3` (universal). The witness `orderId`
comes from `quote.gasless.orderId`. The `signed_object` is the ABI-encoded tuple
with the offset pointer stripped.

> **Escrow binding.** On an escrow quote (§5.2), the pull-auth `to`
> (ERC-3009) / `spender` (Permit2) MUST equal the origin chain's escrow contract,
> the ERC-3009 `nonce` MUST equal `orderId`, and the Permit2 witness MUST bind the v2
> `orderId` (`keccak256(abi.encode(ORDER_TYPEHASH, OrderTerms))`, whose
> destination enters only through the blinded `destCommitment`). The token and
> amount MUST equal `order_terms.from_token`/`from_amount`, the signer MUST
> be `order_terms.depositor`, and `order_terms.to_chain_id` MUST equal the
> intent's destination chain. The escrow address the SDK compares the pull and
> `order_terms.escrow` to MUST be a **caller-pinned** value per origin chain,
> obtained outside the venue channel, never `escrow.address` or the advertised
> `escrow_address` (§6): those are the venue's word, and a venue that names
> its own address everywhere is self-consistent. An absent pin or an uncovered
> origin chain refuses. A recipient pin naming the escrow (the SDK's
> `expectedPullRecipients`) is NOT sufficient: it binds only the pull's
> `to`/`spender`, never the `orderId` (the ERC-3009 nonce or Permit2 witness)
> whose terms decide where the lock pays. A client MUST refuse an escrow-bearing
> quote unless it runs this binding. A pull whose `to`/`spender` equals a caller-pinned
> escrow for its origin chain MUST be treated as escrow-bearing -- run the
> §2.3 binding or refuse -- whether or not the quote carries `escrow`: the
> envelope is venue-supplied, and dropping it is how an escrow pull would
> reach a client that skips the binding. The SDK MUST recompute the
> commitment and `orderId`
> from the user's own recipient, token and minimum output and assert all of this
> before signing — the preimage and the guard are pinned in
> [`ESCROW-RFC.md`](ESCROW-RFC.md) §2/§7 (reference guard: `@xochi/signer`
> `assertEscrowQuoteMatchesRequest`, which runs `assertEscrowBinding` against
> `expectedEscrows`). The "minimum output" is the taker's own: a floor derived
> from the quote's `min_to_amount` alone is the venue's choice, not the taker's.
> No signed struct changes: the taker signs the served pull exactly as on a
> direct-pull route, and the binding only decides whether it may.

> **Long-tail seller binding (0.15).** On a `liquidate_then_pay` route (§6.1)
> the origin pull is Permit2 only, for exactly `from_amount`, never escrow,
> whatever the settlement mode (0.18: a `stealth` or `shielded` long-tail quote
> pulls the same way, never through a sponsored or `pimlico` path), and
> its `spender` is the venue's isolated seller wallet for the origin chain: not
> the solver, not the `pull_recipients` proxy. The firm quote's
> `pull_authorization` `spender` is the only place a client takes it from. A
> client MUST NOT check it against its solver pin (`pull_recipients`, the SDK's
> `expectedPullRecipients`), and MUST refuse a long-tail firm quote before
> signing unless the spender is in its **seller pin**:
>
> - **Prerequisites.** The check runs after the intent binding, on the signed
>   origin chain, and after the Permit2 shape check: the domain is that chain's
>   Permit2 (`malformed` otherwise).
> - **The pin.** A caller-held set per venue and origin chain of
>   `{seller, valid_from, valid_until}` (integer Unix seconds), obtained
>   outside that venue's channel from authenticated per-venue configuration,
>   like every other pin. A client serving several venues keeps one pin set
>   per venue and never pools them. A chain with no entry refuses
>   (`seller_unpinned_chain`): unlike the direct-pull recipient pin, an absent
>   seller pin never skips the check.
> - **The quote.** Every timestamp is an integer (`malformed`); the quote is
>   live, `now < expires_at` (`quote_expired`); and the Permit2 `deadline`
>   covers it, `deadline >= expires_at` (`pull_deadline_before_expiry`).
> - **The seller.** The spender equals a pinned seller (EVM comparison, §3.3;
>   `seller_unlisted`) whose window holds: `valid_from <= now` and
>   `deadline <= valid_until`, both inclusive (`seller_window`). The Permit2
>   deadline, not `expires_at`, is the last moment the seller may pull.
> - **Rotation.** The maximum signed pull lifetime is the maximum firm TTL plus
>   the venue's pull deadline buffer (`pull_deadline_buffer_seconds`). The venue
>   publishes the incoming seller in its authenticated per-venue configuration,
>   starts its window at least one maximum signed pull lifetime before the
>   outgoing seller's `valid_until`, and quotes only with a seller whose window
>   covers the quote's pull deadline. The outgoing seller keeps its pull right
>   through every outstanding authorization's deadline and pays each one out.
>   A client adds the incoming entry before its `valid_from` and drops the
>   outgoing one after its `valid_until`; dropping a pin changes what it will
>   sign next, not an authorization it already signed, which stays valid until
>   its Permit2 deadline.
> - `long_tail_sellers` in a 0.15 `/capabilities` (§6.1) carries the same
>   windows as discovery. It never widens a pin.
> - **Binding.** `spender` is a signed member of `PermitWitnessTransferFrom`,
>   so a spender substituted after signing fails Permit2 verification, and
>   `/xochi/execute` refuses before the pull a pull whose spender is not the
>   seller recorded on the stored order. No signed struct changes: XochiIntent
>   v3 and `OriginPullWitness` are unchanged.
>
> Vectors: `conformance/long-tail-seller.json` (pinned, unlisted, advertised
> but unpinned, solver-as-spender, another venue's seller, inclusive window
> boundaries, stale and rotated pins, a live quote whose pull deadline is past,
> unpinned chain, and a substituted spender whose digest no longer recovers the
> taker).

**No pull without a fill (0.18).** A `liquidate_then_pay` order moves the
taker's origin token only when the fill is assured. Every firm long-tail quote
names its `execution_order` and its committed minimum proceeds
(`min_sale_proceeds`, §3.6), and the venue executes it in exactly one of two
orders. No other order exists: in particular, a flow that pulls in one
transaction and sells in a later one is forbidden.

- **`atomic_sale`** (the taker's pull funds the fill). The Permit2
  `permitWitnessTransferFrom` of the long-tail token and its sale MUST run in
  one transaction on the origin chain, with the sale's minimum output equal to
  `min_sale_proceeds.amount` of the proceeds token `min_sale_proceeds.asset_id`
  (0.19). The seller holds nothing at rest: a same-chain `public` order's
  payout leg (G to the signed recipient) is paid inside the sale, and the rest
  of the proceeds go to the venue's inventory on the origin chain; every other
  order pays all of them there. The Permit2 witness binds these terms (the
  `atomic_sale` order id, below). If the sale cannot
  fill at that minimum, or fills only in part, the whole transaction reverts
  and nothing is pulled, so nothing is owed. The payout then follows from the
  proceeds; a refund is owed only if that payout fails after the atomic pull
  and sale succeeded (§5.1 refunds).
- **`solver_fronted`** (the venue fronts the payout from its own funds). When
  the payout is on another chain than the origin pull, the venue MAY pull the
  taker's token only after the payout is final on the destination chain
  (payout finality, below); inclusion is not enough, and a pull before
  finality is a pull without a fill. Only when the payout and the pull are on
  the same chain MAY they run in one transaction, so that a reverted payout
  reverts the pull; otherwise that chain's finality rule applies too. If the
  payout fails or is reorged out before it is final, nothing is pulled and
  nothing is owed. So a `solver_fronted` order never owes a refund: its V2
  refund members (§5.1) name what the venue owes the taker only if it breaks
  this rule.

A long-tail `shielded` order (its V2 terms carry `sourceKind:
"solver_funded"`, §5.1) MAY use either order (0.19). Under `atomic_sale` the
atomic pull and sale above pay the realized proceeds to the venue's origin
inventory (an order that is not same-chain `public` has no payout leg), and
the shielded payout follows from the venue's funds:

- **Origin finality first.** The venue MUST NOT fund the corridor (the
  `sourceFunder` transfer to the collector, §5.1) before the pull-and-sale
  transaction is final on the origin chain, under the payout finality rule
  below applied to the origin chain. A pull reorged out before that funds
  nothing. An origin chain whose node serves no `finalized` tag is not an
  `atomic_sale` origin for a `shielded` order: the venue quotes it
  `solver_fronted` or not at all.
- **The venue carries every move after the sale.** The proceeds are the
  venue's to convert, bridge or hold; the corridor's `source.amount` and the
  signed `destination.amount` do not depend on them. A loss after the sale
  (price, bridge, gas) is the venue's: it never re-prices, tops up, asks for
  a second pull or pays out less.
- **Delivered.** The shielded payout is delivered when the recipient's credit
  (the note or balance the corridor operation gives
  `destination.aztecRecipient`) is final under the Aztec payout finality row
  below, as the venue observes on its own node. Delivery never depends on the
  recipient: a withheld or missing `PaymentReceiptAck`, or any other
  recipient acknowledgement, neither delays it nor turns it into a failure.
  A payout final before the refund starts completes the order (`completed`),
  and no refund is owed.
- **Failed, deterministically.** A credit right is anything the corridor
  operation creates that can still credit the recipient: an Aztec L2
  transaction, an L1-to-L2 message or portal deposit (its message leaf, to an
  `l2Recipient`), a claimable or pending note. Every credit right MUST expire
  by `settlementServiceDeadline` (an L2 transaction's inclusion expiry,
  `validUntil`, enforced by the Aztec protocol) or be reclaimable by the
  venue. The payout has failed only when every credit right of the operation
  can no longer credit the recipient, each observed final under the Aztec
  row (and, for an L1 action, L1's `finalized` tag): expired by protocol (an
  Aztec block past its expiry is final with the credit in no final block
  before it), nullified, or reclaimed by the venue. A reclaim counts only if
  the protocol excludes any later consumption of that right (for example, it
  spends the same message nullifier the recipient's claim would spend); a
  refund or cancellation on L1 that leaves the L2 message consumable is not a
  reclaim, and the right stays live. Only then MAY the refund
  start; before that the venue waits, reclaiming at or after the deadline any
  right that does not expire by itself. A payout included before the
  deadline and reorged out before finality is failed only once it can no
  longer be included (its expiry is past in a final block). A credit right
  the recipient consumes before the venue's reclaim is final is a delivery:
  the order completes with no refund. A rail whose credit right can neither
  be made to expire nor be reclaimed before the refund (a portal deposit only
  the recipient can consume, without a cancellation path) MUST NOT be used
  for a shielded `atomic_sale` order, nor for any shielded payout that could
  owe a refund. Payout and refund can therefore never both happen.
- **Signed terms first.** The venue MUST NOT pull the taker's token
  (`atomic_sale`) or fund the corridor (`solver_fronted`) before it holds the
  taker's signed V2 terms (§5.1) for the intent: until then neither
  `settlementServiceDeadline` nor the refund members bind it.
- **Refund in time.** The refund is the realized proceeds (§5.1 refunds),
  sent once to the origin wallet and confirmed within the 24-hour bound
  (below). The venue MUST choose `settlementServiceDeadline` so that this
  holds for the earliest possible pull: at most the firm quote's issue time
  plus 86400 seconds, less its refund margin, the most time it needs from
  `settlementServiceDeadline` to a confirmed refund: Aztec finality of a
  block past the deadline; on a reclaimable rail, since the venue reclaims
  only at or after the deadline, the reclaim transaction and its finality
  (L1's `finalized` tag or the Aztec row); then the refund's own confirmation
  on the origin chain. Every pull follows the quote's issue, so the bound holds whenever
  the pull lands. The taker's §2.3 refund is the only refund the order owes:
  the corridor's collected funds came from `sourceFunder`, and returning them
  to the venue is not a refund to the taker.
- **What the taker signs.** `execution_order` is a quote member, not a signed
  one, on every long-tail route. The V2 terms bind the refund floor
  (`refundToken`, `refundTokenDecimals`, `refundAmount` =
  `min_sale_proceeds`) and `settlementServiceDeadline`, whose expiry rule
  above holds under either order. An atomic pull on a `solver_fronted` quote
  is a pull before the payout is final, owing at least the same refund floor
  within the same bound. A client additionally applies a sanity cap to
  `settlementServiceDeadline` (§5.1); the cap catches terms that are plainly
  too late, while the venue MUST above is what binds.

**Payout finality.** A payout is final when the block that includes it is
final under the destination chain's rule; a deploy MAY require more, never
less:

- EVM chains: the block is at or below the chain's `finalized` block tag
  (on an L2, the tag its node reports, which follows the L1 finality of its
  batch); a chain whose node serves no `finalized` tag is not a
  `solver_fronted` destination.
- Tron: the block is solidified.
- Solana: the slot is at `finalized` commitment.
- Bitcoin: six confirmations.
- Aztec (`shielded`): the L2 block is `finalized`, and the L1 block that
  includes its checkpoint is at or below L1's `finalized` tag.

The loopholes, closed:

- **No pull without a matching fill.** One pull per intent, always paired
  with that intent's sale (`atomic_sale`) or its payout (`solver_fronted`) as
  above. A reverted `atomic_sale` attempt ends the order (`failed`); the venue
  MUST NOT resubmit it, and its unconsumed Permit2 signature lapses at its
  `deadline`. Until then the seller could still consume it, so a client
  SHOULD invalidate that nonce (Permit2 `invalidateUnorderedNonces` on the
  origin chain) before it signs a re-quote of the same pair while the old
  deadline is live.
- **No partial fill.** The Permit2 `permitted.amount` is the whole signed
  `fromAmount`, the venue requests exactly that amount, and the sale sells all
  of it or reverts. A route that returns an unsold remainder reverts. A
  client refuses a long-tail quote whose `permitted.amount` is not the signed
  `fromAmount` (`pull_amount_mismatch`).
- **Expiry.** The quote expires no later than the Permit2 deadline
  (`expires_at <= deadline`, `pull_deadline_before_expiry`), and the deadline
  is at most `expires_at` plus the venue's `pull_deadline_buffer_seconds`. A
  client enforces that cap itself: it refuses a long-tail quote whose
  `deadline - expires_at` exceeds the maximum buffer it holds for the venue,
  from the venue's authenticated per-venue configuration beside its seller
  pins, or 600 seconds when that configuration names none
  (`pull_deadline_too_far`); it never takes the cap from the quote or
  capabilities. The venue MUST NOT start an `atomic_sale` transaction, or a
  `solver_fronted` payout, after `expires_at`; a `solver_fronted` pull that
  follows its final payout may land after `expires_at`, never after the
  deadline, so a payout not final in time ends without a pull.
- **Time bound.** An order whose pull succeeded MUST reach a terminal status
  (`completed` or `refunded`, §3.4) within 24 hours of the pull: a payout not
  delivered by then is failed, and the refund it owes MUST be confirmed
  within that bound. A long-tail `shielded` payout fails only as above
  ("Failed, deterministically"), by a deadline the venue sets inside this
  bound; it is never declared failed while it can still land. Past it the
  venue is in breach, and the taker's claim is the refund this section
  defines.
- **Single use and replay.** Each intent has its own Permit2 nonce, and the
  pull's witness binds the intent's order id (`atomic_sale`: the order id
  below), so one signature can fund one intent only and a reused signature
  reverts. A second `/xochi/execute` of the
  same intent answers `409 already_executed` and pulls nothing (§3.5). A
  client refuses a quote whose pull nonce (per origin chain and owner) it
  already signed in a pull whose Permit2 deadline has not passed, the
  deadline itself included (`pull_nonce_reused`). Once that deadline has
  passed the earlier signature can never be spent, and the venue MAY quote
  the same unused nonce again (0.19; for example after a reverted
  `atomic_sale`): a client accepts it.
- **Price moves between quote and execution.** `atomic_sale`: if the sale
  would yield less than `min_sale_proceeds`, the transaction reverts (above);
  if more, the taker still receives exactly G (`delivery: "exact"`) and a
  refund, if one is owed, is the realized proceeds. `solver_fronted`: the
  venue carries the price risk; G is fixed by the signed `toAmount` and the
  pull by the signed Permit2 amount, and the venue never re-prices, tops up or
  asks for a second pull.

**The `atomic_sale` order id (0.19).** Under `atomic_sale` the Permit2
witness `OriginPullWitness.orderId` is the venue's sale order, which the
seller contract recomputes on chain from the sale's arguments:

```
orderId = keccak256(abi.encode(
    keccak256("riddler.atomic-seller.order.v1"),
    chainId, seller, keccak256(utf8(intentId)), tokenOut, minOut, recipient, payout))
```

`abi.encode`: eight 32-byte words (`bytes32`, `uint256`, `address`,
`bytes32`, `address`, `uint256`, `address`, `uint256`), addresses
left-padded. A client MUST recompute it before signing either struct and
refuse a quote whose witness differs, compared as hex without regard to case
(`order_id_mismatch`). It MUST derive every word itself, from signed or
pinned values, never from a served preimage; no signed struct changes:

| Word | Source |
|---|---|
| `chainId` | the signed `fromChainId` (the Permit2 domain's `chainId` equals it) |
| `seller` | the client's seller pin that the Permit2 `spender` matched (above), never a served value |
| `intentId` | `keccak256` of the signed `intentId`'s UTF-8 bytes; a served `intent_id` equals it |
| `tokenOut` | `min_sale_proceeds.asset_id` |
| `minOut` | `min_sale_proceeds.amount` |
| `recipient`, `payout` | a same-chain `public` order (`toChainId == fromChainId`, `settlementPreference` `public`): the signed `recipient` (the signed `wallet` when it is empty) and the signed `toAmount` (G). Every other order: `address(0)` and `0` |

A client refuses, before the recompute, terms the seller contract would
refuse or that contradict the signed intent (`atomic_sale_terms_invalid`):
`tokenOut` equal to the token sold; on a same-chain `public` order, `tokenOut`
other than the signed `toToken` (the in-sale payout is paid in `tokenOut`),
a zero or non-EVM recipient, `payout` zero or above `minOut`; a served
`intent_id` other than the signed one. It also holds `tokenOut` to its own
per-origin-chain **proceeds-token allowlist**, a caller-held pin like the
seller pin, under either execution order, since `min_sale_proceeds` is also
the refund floor (§5.1): a chain with no entry, or a token not on it, refuses
(`proceeds_token_unlisted`). Each entry carries the token's decimals from the
client's own registry, and `min_sale_proceeds.decimals` MUST equal them
(`min_proceeds_invalid`), so the floor a client shows is never scaled by a
served value. A self-consistent quote whose proceeds token is
worthless (a pool of the taker's token against a junk token, with any
`minOut`) is therefore refused, though its order id recomputes. Vectors:
`conformance/atomic-sale-order-id.json`, anchored on the seller contract's own
values.

**Proceeds floor (0.19).** The venue sells for the destination token's
symbol on the origin chain (on a same-chain order, the destination token
itself) and sizes G from the sale's guaranteed output: `minOut` less fees in
the proportion the fee schedule takes them from the origin, rescaled to the
destination token's decimals, each step rounding down. G therefore never
exceeds `minOut` in destination units. A client SHOULD, under either
execution order, refuse a firm long-tail quote whose `tokenOut` symbol in its
own registry on the origin chain is not the signed `toToken`'s symbol on the
signed `toChainId`, or names a token its registry does not list
(`proceeds_symbol_mismatch`), and one whose `minOut`, rescaled from the
allowlisted decimals to the registry decimals of the signed `toToken` and
rounded down, is less than the signed `toAmount` (`proceeds_below_payout`):
its sale cannot cover the payout it promises.

A client accepts a firm long-tail quote only if `execution_order` is
`atomic_sale` or `solver_fronted` (`execution_order_unknown`),
`min_sale_proceeds` is well formed on the origin chain
(`min_proceeds_invalid`), its proceeds token is on the client's allowlist
(`proceeds_token_unlisted`), the pull deadline is within its cap
(`pull_deadline_too_far`), under `atomic_sale` the witness is the order
id above (`atomic_sale_terms_invalid`, `order_id_mismatch`), and (SHOULD) the
proceeds floor covers G (`proceeds_symbol_mismatch`, `proceeds_below_payout`),
besides the
checks above, in every settlement mode (`shielded` included, under either
order). Vectors: the `long-tail-*` cases of `conformance/quote-guarantee.json`
and `conformance/atomic-sale-order-id.json` (client), and H7 of
`conformance/http-cases.json` (producer).

### 2.4 Stealth (ERC-5564)

Stealth private-key derivation (for claiming a stealth settlement):

```
stealth_priv = ( spending_priv + keccak256( compress( ECDH(viewing_priv, ephemeral_pub) ) ) ) mod n
```

where `compress` is 33-byte SEC1 compression and `n` is the secp256k1 order. The
derived signer MUST equal the intent's announced `stealthAddress`, or the client
MUST abort before signing.

Key derivation and sender-side generation are pinned by `conformance/stealth.json`.

**`eip7702` payouts.** The payout lands on the stealth EOA `address(P')` itself,
announced with the 57-byte ERC-5564 scheme-1 metadata
`viewTag(1) || selector(4) || token(20) || amount(32)` (`0xa9059cbb` for an ERC-20,
`0xeeeeeeee` with token `0xeeee…eeee` for native ETH). A receiver MUST match
`address(P') == announced address` first, and only then try the legacy
counterfactual SimpleAccount owned by `address(P')` under its own trusted factory
list. A view-tag match alone is not a match. A client MUST keep both matchers.
Native-ETH metadata is decode-only: no claim path spends a native `eip7702`
payout yet, so a sender MUST NOT assume one is claimable through the venue.

**Restealth destination.** A claim's default destination is a fresh stealth
address `P''` of the receiver's OWN meta-address, with a deterministic ephemeral

```
r = keccak256( viewing_priv(32) || address(P')(20) || utf8("xochi-restealth-v1") ) mod n
```

where `viewing_priv` is the canonical viewing key (32 big-endian bytes, in
`[1, n-1]`), `address(P')` is the 20 address bytes of the payout being claimed
(spelling does not matter), and `r != 0`. `P''` is the ERC-5564 generation from
`r`. `R'' = r*G` is never announced, so a `P''` the receiver's keys do not
recover is lost for everyone. Before signing `transfer(P'', …)` the client MUST
check that both public keys of the meta-address are those of its own spending
and viewing keys, and MUST recover `P''` from them (the §2.4 `stealth_priv` from
`spending_priv`, `viewing_priv` and `R''` controls `P''`).

Recovery walks every hop. A `P''` is again a 7702-claimable EOA, and claiming it
sends its funds to the restealth destination of `address(P'')`, which is `P'''`,
and so on. The receiver's scan set is the closure: start from each announced
`P'` that matched, add the restealth destination of every address that was
claimed, and repeat until reaching an address that was never claimed. A recovery
or self-claim tool that stops at the first hop misses funds. The derivation is
permanent once used: changing it strands funds.

Metadata, matching, restealth and the authorization digests below are pinned by
`conformance/stealth-7702.json`.

### 2.5 ERC-4337 claim (UserOperation)

The stealth-claim userOp hash is signed with **raw ECDSA and NO EIP-191 prefix**
(v0.8 SimpleAccount): output `r(32) || s(32) || v(1)` with low-s normalization
and `v ∈ {27, 28}`. The `userOpHash` is the v0.8 EIP-712 digest
`keccak256(0x1901 || domainSeparator || structHash)` over the `ERC4337` domain
(`name` "ERC4337", version "1", chainId, entryPoint). The signature MUST recover
to the stealth signer, or the client MUST NOT submit.

**EIP-7702 first claim.** The first op of an `eip7702` payout carries the factory
marker `0x7702…00` and an `eip7702Auth` tuple; its `initCode` hashes as
`delegate || factoryData`. The client signs, with `p'`, the authorization digest
`keccak256(0x05 || rlp([chainId, delegate, nonce]))` with raw ECDSA. It MUST
recompute that digest itself, and MUST refuse unless `chainId` equals the payment
chain and is not 0, and `delegate` is on its own per-chain pin list (never one the
server names). Hashes for 7702 senders are pinned by `conformance/userop-eip7702.json`.

### 2.6 ACP-local XochiIntent (distinct from §2.1)

The ACP buyer-authorization uses its **own** pinned type list and domain
(`XochiIntent`/`1`, with `nonce`, `address`-typed tokens, no `recipient`),
targeting the Raxol ACP relay convention (which treats the intent as an opaque
bundle and does not EIP-712-verify it). This list MUST NOT be conflated with the
server-parity list in §2.1.

### 2.7 StealthSweeper claim (sweep3009, sweepPermit)

A stealth address `P'` holding USDC or EURC MAY claim without gas through the
immutable, ownerless `StealthSweeper` contract (Riddler item 417): `P'` signs
once, and any relayer allowed by the signed terms submits. Both paths sign the
same `Terms`:

```
Terms(address token, address recipient, address hook, bytes hookData,
      uint256 maxFee, address relayer)
```

`recipient` is the destination (never zero), `hook` is zero or the
deployment's `AnnounceHook`, `maxFee` caps what the submitter may take, and
`relayer` is zero (anyone may submit) or the only address that may.

- **`sweep3009`** signs the token's own ERC-3009 `ReceiveWithAuthorization`
  (§2.3 struct) under the token's domain, with `to` = the sweeper and

  ```
  nonce = keccak256(abi.encode(
    keccak256("StealthSweeper/v1/Sweep3009(uint256 chainId,address sweeper,address token,address recipient,address hook,bytes hookData,uint256 maxFee,address relayer)"),
    chainId, sweeper, token, recipient, hook, keccak256(hookData), maxFee, relayer))
  ```

  The token domain's `verifyingContract` MUST be `terms.token`.
- **`sweepPermit`** signs two messages over one `value` and `deadline`: the
  token's EIP-2612 `Permit(owner, spender = sweeper, value, nonce, deadline)`,
  and EIP-712 `SweepTerms(address from,address token,uint256 value,uint256
  deadline,address recipient,address hook,bytes hookData,uint256 maxFee,address
  relayer,uint256 nonce)` under the domain `{name "StealthSweeper", version "1",
  chainId, verifyingContract = sweeper}`. Its `nonce` is the sweeper's
  `permitNonces(from)`.
- **AnnounceHook.** `hookData = abi.encode(uint256 schemeId, bytes
  ephemeralPubKey, uint8 viewTag)`; the hook forwards the net amount to
  `recipient` (a fresh stealth address) and announces it on the ERC-5564
  singleton with the 57-byte scheme-1 metadata of §2.4 over the NET amount. An
  announcement whose `caller` is the hook is not proof that value moved: a
  scanner MUST check the metadata token and the balance at the address.

Every message binds the chain and a contract: the 3009 authorization by the
token domain and again inside the nonce (chain and sweeper), `SweepTerms` by
the sweeper's domain, the permit by the token domain with the sweeper as
`spender`. The sweeper and the `AnnounceHook` are client pins, never read from
the quote (§3.9).

**Wallet display.** `SweepTerms` and `Permit` are named-field typed data a
wallet shows field by field (`hookData` excepted). `ReceiveWithAuthorization`
is not: the wallet shows `to` = the sweeper and an opaque `nonce`, and the
recipient, fee cap, hook and relayer are visible only through it. A client
offering `sweep3009` MUST show those terms itself and MUST recompute the nonce
from them before signing.

**Client checks before signing.** A client MUST NOT sign for a sweeper outside
its own build-time per-chain allowlist (the 3009 `to` and the permit `spender`
take the whole payout, whatever the terms say); `@xochi/signer`'s
`TRUSTED_STEALTH_SWEEPERS` is empty until a deployment is reviewed. It MUST
sign only the `recipient`, `maxFee` and `hook` it showed the user, recomputing
the nonce or `SweepTerms` digest from them. Also: `value > 0`; `maxFee <
value` (the server refuses otherwise: `max_fee_not_below_value`), no more than
the client's own cap and a hard ceiling (`@xochi/signer`: 5% of `value`); a
zero `maxFee` names its relayer; `recipient` is not zero, the token, the
sweeper or the hook; with no hook, `hookData` is empty; with a hook, it is the
pinned `AnnounceHook` and `hookData` is its canonical scheme-1 encoding over an
on-curve key; `validAfter < validBefore`, and `validBefore` / `deadline` at
most minutes ahead (`@xochi/signer`: 1800 s). A refused authorization stays
valid on chain until it expires, so a short window is the only cheap revocation.

Pinned by `sweep/stealth_sweep_3009.json`, `sweep/stealth_sweep_terms.json` and
`sweep/stealth_sweep_announce_hook.json`, which Riddler vendors byte for byte.
`@xochi/signer` implements the messages (`signSweep3009`, `signSweepPermit`).

---

## 3. HTTP transport

> Source of truth: `GET /xochi/openapi.json`, vendored at `wire/openapi.json`
> beside its digest and compared to the live document nightly by
> `verify:openapi`, so a claim made here about a served enum is one CI can fail
> on. The copy is reformatted: structurally the served document with every
> numeric literal spelled as served, not byte-identical (see
> [`wire/README.md`](wire/README.md)). This section records auth, the endpoint
> list, and semantics not expressible in the schema.

### 3.1 Auth

- `local` server: `Authorization: Bearer <key>`. All other servers:
  `X-API-Key: <key>`.
- `GET /xochi/chains`, `/routes`, `/capabilities`, `/openapi.*`, `/health` are
  **unauthenticated**.

### 3.2 Endpoints

| Method | Path | Purpose |
|---|---|---|
| POST | `/xochi/quote` | Quote an intent; returns `eip712`, `pull_authorization`, `fee_breakdown` (+ the `escrow` envelope on an advertised escrow corridor, §5.2) |
| POST | `/xochi/execute` | Submit signed intent + `pull_signature` (the declared `aztec_proof` is unused; see below); MAY echo `escrow.address`/`order_id` (§5.2). Only the `kid` that requested the quote may execute it (§3.5). `200` execution initiated; `202` accepted but not finished (an async execute resting at `pull_pending`, or an escrow open broadcast with no receipt inside the server's wait) — poll status, and a retried execute answers status and never resends the open; `404` unknown, expired or foreign quote; `429` rate limit; `503` not accepted or in doubt (§3.5) |
| GET | `/xochi/status/:intent_id` | Poll settlement status |
| POST | `/xochi/claim/prepare` | Build the stealth-claim userOp; body `{counterfactual_address, recipient_address}` plus an optional `chain_id` (the chain the payment settled on; see below) → returns `userOpHash` |
| POST | `/xochi/claim/submit` | Submit `{signature, user_op_hash}` → `{txHash, opHash, action, intentId, claimed}` once the op's receipt is seen |
| POST | `/xochi/claim/sweep/quote` | What to sign for a gasless StealthSweeper claim (§2.7, §3.9); off by default |
| POST | `/xochi/claim/sweep` | Relay a signed `sweep3009` / `sweep_permit`, once (§3.9); off by default |
| GET | `/xochi/chains` · `/routes` · `/capabilities` | Discovery (§6) |
| GET | `/xochi/openapi.json` · `/health` | Schema + health |

`aztec_proof` is **unused by every producer and consumer**: `ExecuteRequest`
declares it (optional; `ExecuteRequest.required` is
`["intent_id", "quote_id", "signature"]`, and "required for `shielded`" lives
only in that property's `description`), but the served `QuoteResponse` declares
no field carrying it, `@xochi/client` never sends it, the xochi Worker accepts
it and never forwards it, and Riddler parses it as optional and never reads it.
Do not send it. It stays in the vendored `wire/openapi.json` until it leaves the
served schema; removing it from `ExecuteRequest` is a lockstep wire change with
Riddler (then a wire refresh, `wire/README.md`), and this paragraph goes with it.

**Stealth claims are chain-bound by `chain_id`.** The counterfactual account is
the same CREATE2 address on every chain, so a `/xochi/claim/prepare` without
`chain_id` resolves the newest claimable settlement on *any* chain, and a
recipient paid on two chains can be handed an op for the wrong one. A client
SHOULD send `chain_id` (the announcement's chain, the intent's `to_chain_id`).
It is optional only for clients that predate it. `/xochi/claim/submit`'s `claimed` is `true` when the op swept the
payout (the intent is now claimed) and `false` for an action that leaves the
funds in place (`approve_permit2`, a non-terminal `call`); `intentId` names the
intent whose payout the op touched. A prepare for an account whose payout is
already claimed answers `400 bad_request` with `details.reason:
already_claimed`: any balance still there arrived beside the payment, and it is
not a lost record (that is the 404, remedied by `/xochi/claim/rebuild`).

**One payout per claim request.** `/xochi/claim/prepare` and
`/xochi/claim/submit` take the single form above and nothing else: one request
naming several stealth accounts links them. A body carrying
`counterfactual_addresses`, `counterfactualAddresses` or `signatures` is
refused `400 claim_multi_form_refused` on both endpoints, before it is parsed
and before anything is sponsored, so a valid single body with one of those keys
added is refused too. The refusal is permanent: a client MUST NOT retry it and
MUST NOT send those keys. A claim-all is N independent prepare/submit pairs.

### 3.3 Quote request fields

`wallet`, `from_chain_id`, `to_chain_id`, `from_token`, `to_token`;
`swap_kind` (`exact_input` default | `exact_output`) with exactly one of
`from_amount` / `output_amount`; `recipient_address` (required cross-VM);
`origin` (`acp` | `direct`; `acp` waives the routing fee); `trust_score`,
`attestations`; `slippage_bps` (integer `1..500` inclusive, default 50);
`promo_discount_bps` (default 0;
a Xochi promo code's discount in bps, resolved and limited by the Xochi worker,
never by the taker directly — see §4.5 `discount`); `settlement_preference`
(default `public`); `stealth_spending_pub_key` / `stealth_viewing_pub_key`
(required when `settlement=stealth`); `customer_ref` (optional pseudonymous
attribution reference minted by the Xochi backend, `^[mk]_[0-9a-f]{64}$`: never
priced, never echoed, outside the idempotency fingerprint, and never a
wallet-derived value). Both snake_case and camelCase are accepted.

When the venue derives the response's `min_to_amount` from quote slippage, it
computes `to_amount - floor(to_amount * slippage_bps / 10000)` in destination
base units. A cross-token route may cap the applied tolerance at the pair's
advertised `max_slippage_bps`. For escrow, the client independently checks the
committed opening using the signed quote amount and its own request tolerance
as specified in [ESCROW-RFC §7](ESCROW-RFC.md#7-activation-semantics-implemented-client-guard).

For a firm exact-input quote-through quote, the response's `min_to_amount`
and the escrow opening's `toAmount` both carry the announced `minOutput`,
which is the auction's public reserve. The signed intent carries the settled
output. The escrow guard refuses before signing if the committed reserve
falls below the client minimum described in
[ESCROW-RFC §7](ESCROW-RFC.md#7-activation-semantics-implemented-client-guard).
Indicative previews on these corridors skip the auction and carry no firm
solver commitment. The firm auction is specified in
[SOLVER-RFC §2.5](SOLVER-RFC.md#25-quote-through-corridors--implemented-venue-behind-config).

A limit order's `min_to_amount` is the floor derived from its limit price.

The response MAY carry `input_amount_usd`: the gross origin notional in USD at
the token valuation conversion pricing accepted, a decimal string (absent on
legacy and same-token quotes; never an assumption that a fiat-referenced token
trades at par).

**Address encodings** (the served `ChainAddress`, three `oneOf` branches):
EVM `0x` + 40 hex; base58 (Tron/Solana) of 32–44 characters; and, since the
Canton destination (chain `253340876`, `vm_type: cvm`, `address_format:
canton_party`), a party id `hint::1220<64 lowercase hex>` where the hint is
`[A-Za-z0-9:_-]+`. A party id is **case-sensitive and never case-folded**, and its
hint is free text that may itself begin `0x`: a client MUST NOT fold case on a
value merely because it starts `0x`, only on one that is `0x` + hex and nothing
else. Canton is **destination-only**: no route originates there, `recipient_address`
is the party (the server trims and otherwise refuses any spelling Canton would not
render rather than normalizing it), `to_token` is Canton Coin's instrument id
`DSO::1220b1431ef217342db44d516bb9befde802be7d8899637d290895fa58880f19accc`, and
settlement is `public` only. Canton is reached only through its synthetic chain
id `253340876`: a client MUST NOT use a Canton gateway's facade chain ids
(`31337` MainNet, `30337` testnet) as Canton's, and MUST refuse a party
recipient or a Canton instrument on any chain id other than a Canton one. It is
served only behind `ENABLE_CANTON_DESTINATION`, and only as an escrow quote
(§5.2.4); a deploy with it off answers `unsupported_chain`.

**Non-EVM destinations (0.15).** Bitcoin is chain `8253038` (`vm_type: utxo`,
`address_format: bech32`) and Solana `792703809` (`svm`, `base58`), both
destination-only and advertised only to negotiated 0.15 callers (§3.8). The
native asset of an EVM chain is EIP-7528
`0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`; of a non-EVM chain, `"native"`.
Inbound aliases (`"bitcoin"`, the Solana system program id
`11111111111111111111111111111111`) are accepted on a request; the response
echoes, and the intent signs, the canonical id. Native ETH is destination-only
(`tokens[]` `roles: ["destination"]`).

**Signed spelling and comparison (0.15).** A signed EVM `fromToken`/`toToken`
is lowercase `0x` hex; a non-EVM id (`"native"`, a Solana mint) is signed
byte-for-byte. Discovery MAY show EIP-55 case. A consumer compares two ids
case-insensitively only when both are `0x` + 40 hex and nothing else, and
byte-exact otherwise: a lowercased Solana mint is a different asset.

**Recipient equality (0.15).** EVM recipients compare case-insensitively.
Bitcoin recipients compare by the decoded mainnet witness version and program
(BIP-173 bech32 for v0, BIP-350 bech32m for v1 and up), never by string: an
all-uppercase address equals its lowercase form, mixed case is invalid, a
testnet `tb1` address is refused. Solana recipients compare by the decoded 32
bytes. The signed `recipient` is the server's canonical spelling; a client
compares it to its own under these rules. Vectors: `conformance/asset-ids.json`.

**Public-only routes (0.15; narrowed in 0.18).** The public-only class is
`provider_route` destinations only. `stealth` or `shielded` on a
`provider_route` route answers `422 validation_failed`, `details.reason:
route_public_only`, field `settlement_preference`, before any source, provider
or screener call and before the recipient is parsed. `403
settlement_not_allowed` keeps meaning "mode not offered on this deploy". A
long-tail execute switched off answers `422 origin_not_enabled`,
`details.reason: long_tail_execute_not_enabled`.

**Private settlement on long-tail origins (0.18).** A `liquidate_then_pay`
origin MAY settle `public`, `stealth` or `shielded`, subject to the deploy's
offered modes.

**Refusal precedence (0.18).** A `stealth` or `shielded` quote request is
checked in this order, and the first matching step answers; every step answers
before any source, provider or screener call:

1. The destination is a `provider_route` destination: `422 validation_failed`,
   `details.reason: route_public_only`, field `settlement_preference`, before
   the recipient is parsed, whatever the deploy offers or enables.
2. The deploy does not offer the mode at all: `403 settlement_not_allowed`, as
   on any route. `shielded` is never offered while §5.1 holds it reserved, so a
   long-tail `shielded` request answers here today.
3. The mode is `stealth` and the destination is not in `stealth_chains` (§6):
   `422 stealth_requires_l1_destination`, as on any route.
4. The origin is `liquidate_then_pay`, the deploy offers the mode, and
   private settlement is switched off for long-tail origins: `422
   validation_failed`, `details.reason: route_private_not_enabled`, field
   `settlement_preference`, before the recipient is parsed.

Vectors: H1 (step 1, for any deploy state) and H1b (steps 2-4, one pinned
deploy state per case); H1c is the accepted case.

`route_private_not_enabled` is a permanent reason, distinct from
`route_public_only`: the first means "this deploy has not enabled it", the
second "the spec forbids it on this route". A server MUST NOT answer either
with the other's reason, and a client MUST NOT read one as the other (a client
may offer the mode again on another deploy, never on a `route_public_only`
route). On a private long-tail quote the sale request a source sees (LI.FI or
any other) is built from the venue's seller wallet (§2.3), the wallet the
taker's Permit2 pull pays and the only wallet that sells: it carries no recipient,
stealth key or other private material of the taker (vector H2).

### 3.4 Status

Terminal statuses: `completed`, `refunded`, `failed`, `expired`. Non-terminal:
`pending`, `pull_pending`, `executing`, `bridging`, `settling`,
`source_finalized`, `refund_pending`.
That is the served `IntentLifecycleStatus` in full (Riddler
`lib/riddler/integrations/xochi/schemas/intent_status.ex`, `@terminal_statuses`).
`source_finalized` is served only on the shielded
tracer path (`POST /xochi/shielded/quote`, then `/xochi/execute`): the source
leg is collected and there is no EVM destination payout, so such an intent
rests there and is never `completed` by this path; a client MUST keep it
non-terminal. A client MUST accept `refunded` and MUST treat `refund_pending`
as non-terminal: one that rejects unlisted states breaks on a live refund, and
one that treats `refund_pending` as terminal stops polling one hop early.
Status MAY carry
`settlementType`, `settlementConfirmed`, `txHash`/`receivingTxHash`/`refundTxHash`,
`refundReason`/`substatus`, and stealth (`stealthAddress`, `ephemeralPubKey`,
`counterfactualAddress`) / shielded (scalars `noteCommitment`, `nullifierHash`,
`l2TxHash`; §5.1)
fields. An escrow intent (one whose quote carried `escrow`) reads its status
off the escrow order and carries `escrow` (§5.2.1: `address`, `order_id`,
`fill_deadline`, and on `/status` the re-derived `dest_opening`). A Canton
destination adds `cantonUpdateId`, the Canton update the venue's attester
verified the delivery against, once attested, beside `settlementChainId`.
`proof_receipt` (§5.2.3) stays reserved and is not served.

**After the pull (0.15).** Status is keyed by the original `intent_id` for the
order's whole life (pull, sale or provider route, payout, in-doubt, refund); no
new id is minted. `in_doubt` is an additive non-terminal status: a broadcast may
have landed and the venue is reconciling. `refunded` is set only on a confirmed
refund receipt (EVM finality, Tron confirmation) and carries `refundTxHash` and
`refundReason`. `completed` on a 0.15 route carries `deliveredAmount` (at least
G; exactly G when `delivery: exact`, §3.6), `delivery` and
`guaranteedToAmount`, and on a `provider_route` `provider` and
`providerOrderId`. Status fields follow the status object's existing camelCase
convention; the quote's snake_case `guaranteed_to_amount` and `delivery` carry
the same values. A client MUST NOT start a second pull for an order while it
is `settling`, `in_doubt` or `refund_pending`; a retried `/xochi/execute` on the
same quote answers `409 already_executed` from the claim marker and never pulls
twice; the client then follows the original intent's status, never a new quote,
until it is terminal (§3.5). A client MUST keep `in_doubt` non-terminal, as
`refund_pending`.

### 3.5 Error envelope & retry

Errors are `HTTP status + { error: <code>, message?, details? }`; only `error`
is required. Codes come from the served `ErrorCode` enum, append-only, never
repurposed, and catalogued in `wire/openapi.json` rather than here. One code is
withdrawn: `readiness_not_enabled` (a readiness relay that is off answers
`404`); a client MUST NOT depend on it. Its own classification: 4xx is
client-actionable (fix the request or re-quote), 503 is transient (except on
`POST /xochi/execute`, where an unmarked 503 is in doubt, below), 500
`internal_error` is the server's. Codes carrying a rule beyond that:
`rate_limit_exceeded` and `pre_positioning` carry `details.retry_after` seconds
and MUST NOT be retried sooner (`rate_limit_exceeded` also carries a top-level
`retry_after`, which predates `details` and equals `details.retry_after` when
both are present; prefer the latter); `already_executed` (409, the replay guard) MUST
NOT be retried with the same intent: the client polls
`GET /xochi/status/:intent_id` for that original intent until it is terminal,
and re-quotes only when that status is `refunded`, `failed` or `expired`
(`completed` means done; any other status, `in_doubt` and `refund_pending`
included, means keep polling, §3.4). An unrecognized code SHOULD
degrade to a retryable service error with the raw code preserved, except on
`POST /xochi/execute`, where it is in doubt unless marked not accepted.

`POST /xochi/quote` `429` is the per-IP / per-caller rate limit with
`x-ratelimit-*` headers and, on an escrow corridor, also the escrow-authorization
issuance limit (`details.reason: escrow_issuance_rate`, `details.scope`
`depositor` | `caller`, `details.retry_after`), which carries `Retry-After` but no
`x-ratelimit-*` headers; both MUST NOT be retried before `retry_after`. Escrow
adds two codes, each with its cause in `details.reason`: `escrow_refused`
(`422` on execute, a relayed open refused permanently — self-submit the open or
re-quote, never retry the relay) and `escrow_unavailable` (`503`; never marked
not accepted on execute, so in doubt there). `quote_store_unavailable` (`503`)
carries `Retry-After`; it is not evidence the quote is gone, and on execute it is
resent with the **same** `quote_id` only when marked not accepted.

**`POST /xochi/execute` refusals carry two markers** in `details`, each only
ever the boolean `false`; any other value, or its absence, means the marker is
not set:

- **Not accepted** (`details.accepted: false` with `details.retry_after`, also
  sent as `Retry-After`; only on a `503` or `429`): this request was refused
  before it claimed the intent and before any origin pull, so it did nothing.
  The client MAY resend the **same** request (same `intent_id`, `quote_id` and
  signatures) after `retry_after`, while the quote and pull authorization are
  valid. It speaks only for this request: a resend can still meet another
  request's claim (`409 already_executed`, in doubt). `Retry-After` alone never
  makes a `503` resendable: an in-doubt `503` can carry one too.
- **Not executed** (`details.funds_moved: false`, on any status, a permanent
  4xx included, beside `validation_failed`'s field messages where it is not a
  field): the request was refused before its claim and before any origin pull,
  while the intent had no execute claim. It does not invite a resend. Never set
  on load shedding, a rate limit, a body that does not parse, a caller that does
  not own the quote, an `intent_id` that is not the quote's, an unreachable or
  held execute lock, `already_executed`, a post-claim refusal, an escrow or
  deposit-route quote, or an unconfirmed lock release.

**Anything else from `POST /xochi/execute` is in doubt.** A `5xx` or `409`
without the not-accepted marker — notably `pull_failed`, which includes an
origin pull that may have been broadcast, and `service_unavailable` for an
execution of this intent already in progress — may have moved funds or claimed
the intent: the client MUST poll `GET /xochi/status/:intent_id` and MUST NOT
resend.

**A spent pull nonce (long-tail execute).** `POST /xochi/execute` of a
`liquidate_then_pay` quote (§2.3) answers `422 validation_failed`,
`details.reason: pull_nonce_spent` ("request a new quote and sign it with a
fresh Permit2 nonce"), when another of the same owner's sales has already
landed on this quote's Permit2 nonce (per origin chain and owner). Permit2
consumed that nonce, so the quote can never execute and its pull signature can
never be spent. The venue answers it before the intent's claim and before any
origin pull, with `details.funds_moved: false`. It is permanent for the quote:
the client MUST NOT resend the request, and re-quotes, signing the new pull with
a fresh Permit2 nonce. A sale that reverted never spends its nonce and never
causes this answer. It is the venue's refusal, distinct from the client-side
`pull_nonce_reused` (§2.3), which a client applies before signing to a nonce it
signed itself in a pull that is still live.

The venue checks the nonce again inside the sale's create, after the claim, to
close the race with a concurrent request. When that re-check refuses
(`pull_nonce_spent`, `pull_nonce_held`, an unreadable origin-pull record) or the
sale's send fails in any other way that is definitely not broadcast, the answer
is `503 pull_failed`, `details.reason: sale_not_sent` ("The origin token's sale
was not sent -- request a new quote to retry"), with neither marker
(`funds_moved`, `accepted`). The client reads it as in doubt, like every
unmarked `503` on execute (below): it MUST NOT resend, and polls
`GET /xochi/status/:intent_id`. The intent is `failed` and nothing was pulled;
the quote is spent, so a retry of it answers `409 already_executed`. Once the
status reads `failed`, the client re-quotes (§3.4). Vectors: H8 of
`conformance/http-cases.json`.

**Sole caller.** Only the `kid` that requested a quote may execute it; another
`kid` gets the unknown quote's `404 not_found` ("Quote not found or expired")
without `details.funds_moved`. `funds_moved: false` covers only claims made up
to the answer: it reports what the server read, and says nothing about a claim
another request makes after it. When the markers may lift the re-quote bound
below is the sole-caller exception there, and nowhere else.
For `422 token_permit_refused` with `reason: nonce`, see §3.10.

**A stale quote has no stable code.** No served response pins one for the
condition. On
`POST /xochi/execute` a quote evicted from the store answers `404 not_found`
("Quote not found or expired"), which an unknown quote and another `kid`'s quote
also answer by design, while a stored but expired quote is refused `422
validation_failed` (`quote: ["quote expired"]`) under the execute lock;
elsewhere an expired quote answers the shared 404 (`Intent / quote not found or
expired`), and the enum carries both `not_found` and `quote_not_found` without
saying which applies, so a client cannot tell a stale quote from an unknown
one. Until the server pins a code:

- On that 404 a client MAY re-quote and retry **at most once**, and MUST
  surface the failure if the retry answers 404 again — but only while **no
  `pull_signature` has been transmitted for the current flow**. The gate is
  session state, not which operation answered: `POST /xochi/quote`, and any
  `GET /xochi/status/:intent_id` polled for an intent no signature was ever
  sent for, are inside it; the same client stops being inside it the moment
  `POST /xochi/execute` carries a `pull_signature`. The same 404 covers an
  intent id that never existed, so an unbounded re-quote loop bills a paid
  endpoint indefinitely for an id that will never resolve.
- Once a `pull_signature` has been transmitted for an intent, a 404 MUST NOT be
  re-quoted while the `pull_authorization` already signed for that intent is
  still inside its expiry bound — ERC-3009 `validBefore` / Permit2 `deadline`
  (§2.3), plus any buffer the venue applies past the intent's `deadline`. This
  covers a 404 from `POST /xochi/execute` **and** a 404 from
  `GET /xochi/status/:intent_id` for that intent, which transmits no signature
  itself but is reachable only after one left the client, and which answers
  this same 404 under the split-store condition (a load-balanced venue polled
  through a node that has not seen the intent). That signature has left the
  client and stays executable for the whole window; a re-quote mints a new
  `intent_id`; and the `already_executed` guard is keyed on the intent, so it
  does not dedupe the retry against the first attempt. The taker is then
  holding two independently executable pulls over one wallet balance, and while
  a per-quote input ceiling bounds each pull on its own, nothing bounds the
  pair in aggregate. A client MUST wait for that bound to pass before quoting
  again, or surface the failure, except under the sole-caller exception below.
- **Sole-caller exception.** A caller MAY treat a `POST /xochi/execute` refusal
  carrying `details.funds_moved: false` (on a `404`, a `422` or any other
  status) as nothing moved and re-quote while the signed pull is still inside
  its expiry bound, only when **all** of these hold:
  1. it owns the quote: its `kid` is the one that requested it;
  2. the server serves `execute_ownership: true` (§6), read close to the
     decision rather than from a value cached across deploys;
  3. it has no other `POST /xochi/execute` for this intent outstanding, across
     every process presenting that `kid` (another instance of a shared
     backend, or its own not-accepted resend still in flight, included), and it
     sends none for this intent after this refusal.

  The verdict rests on the premise in two halves, never on the marker alone:
  the server read the intent's claim state after this request's lock was
  released, the ownership check (2) guarantees no other `kid` can claim the
  intent after that read, and (3) guarantees the owner itself cannot. Only then
  is the pull the venue holds spendable by no later execute. Every other caller
  keeps the MUST NOT above. The rollback risk is the caller's: a build without
  the check does not serve `execute_ownership`, and a rollback to one drops the
  field with no other signal, so a value read before the rollback keeps
  vouching for a check that is gone. A deployment that issues a second `kid`
  for the same quotes, or puts a retrying hop in front of `/xochi/execute`,
  breaks the premise even while the field is served.
- A client MUST NOT infer *which* condition the 404 means, and MUST NOT treat
  the re-quote as a recovery of the original intent: the retry is a new quote
  and a new intent, subject to §3.3 in full.

Pinning a distinct code is a server change; once one is served, this becomes a
code-conditional retry rule.

### 3.6 Firm and preview quotes (0.15)

A 0.15 quote response carries `quote_kind`, `"firm"` or `"preview"`. Amounts
are decimal strings of destination base units, net of every deduction (fees,
gas floor, haircut).

```jsonc
// firm
{ "quote_kind": "firm", "quote_id": "q_…", "intent_id": "i_…",
  "to_amount": "4183920",             // unchanged; == eip712.message.toAmount
  "guaranteed_to_amount": "4183920",  // G
  "expected_to_amount": "4183920",    // E
  "delivery": "exact",                // "exact" | "at_least"
  "min_to_amount": "4163000",         // legacy, always present, advisory
  "expires_at": 1796000000,           // == eip712.message.deadline
  "expiry_basis": "riddler_ttl",      // "riddler_ttl" | "source_quote"
  "route_cost": { … }, "market_impact": { … },   // §4.7
  "eip712": { … }, "pull_authorization": { … },
  // liquidate_then_pay only (0.18, §2.3): the execution order and the committed
  // minimum proceeds every refund is based on
  "execution_order": "atomic_sale",   // "atomic_sale" | "solver_fronted"
  "min_sale_proceeds": { "chain_id": 42161,
    "asset_id": "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
    "decimals": 6, "amount": "1004713" } }
// preview
{ "quote_kind": "preview",
  "expected_to_amount": "4183920", "to_amount": "4183920",
  "min_to_amount": "4163000",         // legacy echoes, indicative
  "expires_at": 1796000000,
  "route_cost": { … }, "market_impact": { … } }
```

**Preview.** Indicative only: no guarantee, nothing to sign, no spend, never
executable, and no `quote_id` a mandate can bind. A consumer that finds
`eip712`, `pull_authorization`, `deposit_address`, `deposit_attestation`,
`guaranteed_to_amount`, `delivery` or `min_sale_proceeds` on a `quote_kind:
"preview"` response MUST
treat the whole response as invalid. `/xochi/execute` with a preview's id
answers 404 or 422 and pulls nothing.

**No `quote_kind`.** A response without it is pre-0.15 and is read as before,
except in a negotiated expanded flow: when the client selected a 0.15 route row,
or the route is a new corridor (§6.1), a response without `quote_kind: "firm"`
MUST be refused, never signed and never authorized. Any other `quote_kind` value
is refused.

**Firm.** A consumer accepts a firm quote only if all of these hold:

1. G and E match `^[1-9][0-9]*$` (a JSON number is refused).
2. `delivery` is `exact` or `at_least`; `E >= G`; with `exact`, `E == G`.
   `exact` is used for inventory, long-tail (where E = G) and ETH/WETH routes.
3. `G == eip712.message.toAmount` as integers. G is bound by the existing
   signed `toAmount`; no signed field is added.
4. The signed struct matches the request and the route row under §3.3's
   comparison rules: `fromChainId`/`toChainId`; `fromToken`/`toToken` against
   the request and the row's asset ids; `recipient` against the requested
   recipient; `settlementPreference` against the requested mode, which is in
   the row's `privacy_modes`.
5. `expires_at == eip712.message.deadline` (Unix seconds), the effective expiry
   after any clamp.
6. `now < expires_at` at signing.
7. The amount the request named binds (§3.3 `swap_kind`). On `exact_output`:
   a route row that states `swap_kinds` lists `exact_output`
   (`swap_kind_not_in_route`); `delivery` is `exact` and G equals the
   requested `output_amount` (`exact_output_mismatch`); the response serves
   the solver-sized `from_amount`, equal to `eip712.message.fromAmount`
   (`from_amount_mismatch`), and it is at most the taker's own
   `max_from_amount`, which the taker MUST hold (`from_amount_above_max`).
   On `exact_input`, a served `from_amount` equals the requested and the
   signed `fromAmount` (`from_amount_mismatch`).
8. On a `liquidate_then_pay` route (0.18): `payment_method` is `permit2` over
   a Permit2 pull (below), `execution_order` and `min_sale_proceeds` are
   present and well formed, the proceeds token is on the client's allowlist
   with its decimals, the pull is whole, covers `expires_at` without
   exceeding the client's deadline cap, and uses a nonce not signed in a
   still-live pull, and (0.19) an `atomic_sale` pull's
   witness is the order id the client recomputes (§2.3 "No pull without a
   fill", "The `atomic_sale` order id"); a client SHOULD also hold the
   proceeds floor to G (§2.3 "Proceeds floor").

**Committed minimum proceeds (0.18).** A firm `liquidate_then_pay` quote MUST
carry `min_sale_proceeds`: `{ chain_id, asset_id, decimals, amount }`, the
minimum the sale of the taker's origin pull yields, in the proceeds token on
the origin chain (`chain_id` equals `from_chain_id`; `amount` a positive
decimal string of its base units). It is shown to the taker before signing:
it is the `atomic_sale` minimum output, and every refund the order can owe is
based on it (§5.1). A preview never carries it.

**Declared pull method (0.18).** A quote's `payment_method` names the origin
pull the venue actually built for that quote: `erc3009` when
`pull_authorization` is ERC-3009 `ReceiveWithAuthorization`, `permit2` when it
is Permit2 `PermitWitnessTransferFrom`.

- On a `liquidate_then_pay` route this is a MUST, in every settlement mode: a
  `stealth` long-tail quote declares `permit2` (the §2.3 Permit2 pull to the
  seller), never `pimlico`. A client MUST refuse, before signing, a long-tail
  quote whose `payment_method` is not `permit2` or disagrees with its
  `pull_authorization`.
- On every other route it is a SHOULD. Known deviations, to be fixed in the
  producer before this becomes a MUST: a non-long-tail `stealth` quote
  declares `pimlico` beside an ERC-3009 or Permit2 `pull_authorization`, and a
  Tron deposit quote declares its token's pull label (`permit2`) beside a
  `deposit_address`. A client MUST NOT refuse a non-long-tail quote on this
  basis; it reads the pull from `pull_authorization` (or `deposit_address`),
  as today.

Vectors: the `long-tail-*` and `non-long-tail-stealth-pimlico-accepted` cases
of `conformance/quote-guarantee.json` (reason `payment_method_mismatch`).

**Receive amounts on the Xochi Worker.** `/api/intent/quote` takes the same
`swap_kind` with exactly one of `from_amount` / `output_amount`, forwards both
to `/xochi/quote`, and echoes the served `from_amount` beside `to_amount` on
every solvable response. Each `/api/capabilities` route row carries a
Worker-owned `exact_output` boolean: true only on an EVM to EVM inventory route
no producer limit or escrow corridor excludes; false on quote-through and
Canton corridors, long-tail origins, BTC/SOL provider routes, Tron deposit
routes, zk.money destinations and any row it cannot verify. The Worker refuses
`exact_output` with `400 exact_output_unsupported`, before any allocation or
solver call, wherever its own flag is not true. A client offers a
receive-amount entry only where it is true. `@xochi/client` holds rule 7's
`max_from_amount` as the input the user is confirming: while the confirm
surface is open a refresh may lower the input, never raise it.

`min_to_amount` stays on every firm response with its §3.3 derivation and
default. It is advisory: no 0.15 check reads it, and a mandate never does.

**Server rules.**

- The effective expiry of a `liquidate_then_pay` or `provider_route` firm quote
  is `min(quote TTL, winning source expiry)` with `expiry_basis:
  "source_quote"`. With no source expiry the TTL is the venue's own,
  `expiry_basis: "riddler_ttl"`, and the venue stands behind G until then by
  re-checking before the pull. The BTC/SOL default TTL is 60 s. The pull
  deadline derives from the effective expiry as before.
- `/xochi/execute` re-checks before the pull: the signed deadline against now,
  the route's `execute` flag, and for `liquidate_then_pay` / `provider_route` a
  fresh price-only re-quote or re-race that must still cover G. A shortfall is
  `422 conversion_out_of_band` (`details.reason`: `liquidation_floor_uncovered`,
  `route_below_promise` or `expected_out_of_band`; `drift_bps`;
  `funds_moved: false`); no answer is `503 conversion_unavailable`. The payout is
  never re-priced or substituted.
- After the pull the payout is exactly G (`exact`) or at least G (`at_least`),
  or the input is refunded (§3.4).

Vectors: `conformance/quote-guarantee.json`.

### 3.7 Mandate binding (0.15)

The normative mandate is item 314's signed RouteMandate v2 (EIP-712 domain
`Xochi Mandate` / `2`). It is issued before any quote exists, so it carries no
quote or intent id. It signs `human_wallet`, `agent_wallet`, `scopes`,
`max_amount_usd`, `max_calls`, `expires_at`, `nonce`, the origin
(`origin_chain_id`, `origin_token`, `origin_amount`), the destination
(`dest_network`, `dest_asset`), the recipient (`recipient_mode`, `recipient`
bytes) and the limits (`min_net_out`, `max_slippage_bps`). A verifier composes
three inputs:

1. **The mandate.** The wire envelope (`X-Xochi-Delegation`) is exactly
   `{version, message, signature}`: it carries no domain. The verifier
   constructs item 314's domain itself (`name: "Xochi Mandate"`, `version:
   "2"`, `chainId: 1`, `verifyingContract` the zero address, those four
   fields exactly) and always hashes the message under it. An envelope with
   any other key, a supplied `domain` included, is refused, never read
   (`mandate_malformed`); a signature made under any other domain recovers a
   different signer (`mandate_signature`). `version` is `2`; any other
   explicit value refuses (`mandate_version_unknown`), and only an envelope
   with no `version` key at all is a legacy (v1) mandate. The message carries
   exactly the sixteen RouteMandate fields, each encodable as its EIP-712 type
   (`mandate_malformed`). The recovered signer is `human_wallet`, and
   `execute` is in `scopes`.
2. **The stored order.** The signed XochiIntent's `quoteId` and `intentId`
   resolve to the authoritative stored order, which MUST carry exactly those
   ids (else `stored_order_mismatch`). Every amount and route fact below comes
   from that order, never from a client-supplied E or `min_to_amount`.
3. **The execution claim.** A mandate authorizes **one** successful
   exact-input execution: `origin_amount` is spent once, and `max_calls` is a
   budget of attempts, not permission to spend it again. Before any pull the
   verifier claims the mandate digest for the intent in one atomic
   compare-and-set on the digest's record, `(mandate_digest, intent_id,
   state)`, so of two intents racing for one digest exactly one wins. Then:
   - a retry of the claiming `intent_id` returns that claim's recorded state
     and never pulls again, while it is pending or after it settles;
   - a different `intent_id` is refused while the claim is unresolved
     (`mandate_in_use`: any state but `refunded`, `failed` or `expired`,
     unknown ones included) and for good once it is `completed`
     (`mandate_spent`);
   - after a `refunded`, `failed` or `expired` claim a new intent may claim,
     until `max_calls` distinct intents have claimed (`max_calls`).
   - a claim that never reaches its pull by the signed deadline becomes
     `expired`, so an abandoned intent does not hold the mandate;
   - the worker holding the claim continues it to the pull and re-runs every
     check immediately before the pull (time, stored order, re-race). A
     refusal there, a stored order whose ids no longer match included,
     releases the claim as `expired` (time) or `failed` (anything else); a
     pass moves it to `pulling`. Every transition out of `claimed` (to
     `pulling`, `expired` or `failed`) is a compare-and-set on the claimed
     record: the worker broadcasts the pull only after its set to `pulling`
     succeeds, a worker that loses to expiry has no pull authority, and a
     `pulling` record is reconciled from the chain, never expired by wall
     clock. Any other caller
     presenting the claimed intent, an API retry included, only reads the
     recorded state back and never runs or skips those checks.
   The item 314 verifier's concurrency test is a release gate.

Then all of these hold:

- **Firm, executable, exact row.** The order is `quote_kind: "firm"`; its route
  row is `quote: "firm"`, `execute: true` (§6.1 "Delegated execution"); the
  row's origin `(chain_id, asset_id)` and destination `(kind, chain_id,
  asset_id)` are the order's; the order's mode is in the row's `privacy_modes`.
- **Expiry.** The order's `expires_at` equals the signed `deadline`.
- **Signed intent = stored order.** `wallet`, `fromChainId`, `toChainId`,
  `fromToken`, `toToken` (§3.3 comparison), `recipient` (§3.3 recipient
  equality) and `settlementPreference`.
- **Amounts.** Signed `fromAmount ==` the order's `from_amount ==` the amount
  the pull authorization moves (ERC-3009 `value` / Permit2 `permitted.amount`)
  `== mandate.origin_amount`.
- **Mandate claims = stored order.** `agent_wallet` is the order's wallet;
  `origin_chain_id` and `origin_token` are its origin; `dest_network` maps to
  its destination chain (`eip155:<chain_id>`, `bitcoin-mainnet` to `8253038`,
  `solana-mainnet` to `792703809`; an `eip155:` id naming either of those is
  invalid); `dest_asset` maps to its `to_token` (`native` on `eip155:` is
  EIP-7528, `erc20:<address>` is that address, `native` elsewhere is
  `"native"`); `recipient_mode` (`0` public, `1` stealth, `2` shielded) is its
  mode; `recipient` is its recipient's bytes: 20 bytes on EVM, the
  scriptPubKey (`0x00`/`0x51..0x60`, length, witness program) on Bitcoin, the
  32-byte key on Solana, and on stealth the 66 bytes
  `stealth_spending_pub_key || stealth_viewing_pub_key`. A destination item
  314 cannot express (a Solana USDC mint) cannot be authorized.
- **Guarantee.** `delivery` is `exact` or `at_least` (any other value refuses,
  so no gate is skipped); `0 < G <= E`; `exact` implies `E == G`; `G ==`
  signed `toAmount`; `G >= min_net_out`; `max_slippage_bps` is `0..9999`;
  `10000 * G >= (10000 - max_slippage_bps) * E`.
- **Time.** `now < min(signed deadline, mandate.expires_at)`, at authorization
  and again before the pull.
- **Legacy mandates.** A pre-v2 mandate MUST NOT authorize a quote or an execute
  on a new corridor (§6.1), even when the client called `/xochi/quote` or
  `/xochi/execute` without reading `/capabilities`: the verifier checks the
  stored order's route class, not the client's claim.
- **Pre-pull re-race (`at_least`).** The venue's re-race yields a fresh
  expected output E'. The order is refused before the pull (`422
  conversion_out_of_band`, `details.reason: expected_out_of_band`,
  `funds_moved: false`) unless `G <= E'` and
  `10000 * G >= (10000 - s) * E'`, where `s` is the stored order's
  `slippage_bps`, which the verifier requires to be `<= max_slippage_bps`.
  G = 995 with E moving from 1000 to 1001 at 50 bps refuses
  (`9,950,000 < 9,959,950`) even though the route improved. A re-race never
  changes G, and a missing re-race refuses.
- **`exact`.** E = G is fixed at quote time. Internal sale estimates gate only
  the liquidation floor and never enter the mandate check.

`max_amount_usd` is checked by the verifier against its own valuation of the
order and is outside these vectors. `@xochi/spec` conformance proves these
shapes and vectors, not that a production verifier enforces them: that is item
314's verifier tests against these vectors, a separate gate before any
delegated execution on a new corridor. Vectors: `conformance/mandate-binding.json`,
starting from item 314's own signed vector (raxol_payments
`test/fixtures/route_mandate_v2.json`).

### 3.8 Negotiation (0.15)

- `GET /xochi/capabilities` serves the 0.15 document only to a caller that
  negotiates it, with `?spec_version=0.15` or the header `X-Xochi-Spec: 0.15`.
  A caller that does not gets the 0.14 document exactly as before: legacy routes
  only, no `utxo` chain, no `bech32` format, no `asset_id` and no expanded key.
  A strict 0.14 parser can reject a whole document on one new enum value, so the
  0.15 shape never reaches it.
- Every `/capabilities` response carries `Vary: X-Xochi-Spec`, default ones
  included. A header and query that disagree answer `400 invalid_request`; the
  server does not pick one. The ETag is computed per emitted body, so the two
  shapes never share one.
- A shared cache in front of the venue (the Xochi Worker, a CDN) MUST key
  `/capabilities` on `(path, query spec_version, X-Xochi-Spec)` or MUST NOT
  share-cache it. This lands before 0.15 is served anywhere.
- Each body carries its own `spec_version` (`"0.14.0"` or `"0.15.0"`). A 0.15
  client that receives `"0.14.0"` reads the body as 0.14: legacy rows only,
  every expanded route unavailable (§6.1). Any other or missing `spec_version`
  yields no routes.
- `@xochi/signer` and `@xochi/client` negotiate with the query form, which
  survives a cache that ignores `Vary`; the header form is for server-to-server
  callers.
- `/xochi/quote` and `/xochi/execute` need no negotiation. New fields are
  additive, `min_to_amount` keeps its value and default, and a firm response
  always carries both the legacy and the 0.15 fields. A preview always has the
  §3.6 preview shape. A request to an expanded route from a client that did not
  negotiate is served; such a client can only reach one by hardcoding it.
- `GET /xochi/routes` stays at its 0.14 shape permanently: it has no asset ids
  and cannot express the new settlement kinds. Use `routes[]`.

Public HTTP cases H1-H7, H1b and H1c (`conformance/http-cases.json`) are run end to end by
the producer. H8 (`pull_nonce_spent`) is not yet in the producer's end-to-end runner: Riddler
covers it with unit tests until it re-vendors the file. This package runs the consumer side
of every case.

### 3.9 Gasless StealthSweeper claims

Off by default (Riddler `XOCHI_STEALTH_SWEEP_ENABLED`) and inert until a
sweeper is named for the chain; neither route is in the vendored
`wire/openapi.json` until a deployment serves it, so the shapes below are the
producer's (Riddler `docs/api/xochi.openapi.yaml`, `StealthSweep*` schemas)
and the vendored wire stays authoritative once it carries them. Both routes
need the `claim_submit` scope. Amounts are uint256 decimal strings.

**`POST /xochi/claim/sweep/quote`** says what to sign. It records nothing.

- Request `{chain_id, token, from?}`: `token` is a registry symbol (`USDC`,
  `EURC`); `from` (the stealth address, read and not recorded) lets the
  subsidy hint count its free claims today.
- `200` `{chain_id, sweeper, relayer, announce_hook, token, subsidised,
  max_fee, fee_estimate, cost_usd, valid_before, subsidised_terms,
  fee_paying_terms}`. `token` is the address. `max_fee` is the estimated cost
  x1.5 in token units; `valid_before` a suggested `validBefore` / `deadline`.
  `subsidised_terms` is `{max_fee: "0", relayer: <this relayer>}`: free within
  the chain's daily allowance per stealth address, and only for a stealth
  address this deploy paid out to. `fee_paying_terms` is `{max_fee, relayer:
  0x0}`: anyone may submit, and a front-runner can take at most the capped fee.
  `subsidised` is a hint, re-decided at submit.
- The client MUST hold `sweeper` and `announce_hook` to its own pins and
  refuse a quote that names others, and MUST NOT sign `max_fee` or
  `valid_before` beyond its own bounds (§2.7). `relayer` needs no pin: it only restricts
  who may submit.
- `422 validation_failed`, `422 stealth_sweep_not_enabled` (off for that
  chain, permanent per deploy), `422 stealth_sweep_refused` with
  `details.reason: token_not_allowed`; `503 stealth_sweep_unavailable`
  (`Retry-After: 5`).

**`POST /xochi/claim/sweep`** relays the signed message once.

- Request `{chain_id, kind, sweeper, from, value, terms, ...}` with `terms =
  {token, recipient, hook, hook_data, max_fee, relayer}`. `kind: "sweep3009"`
  adds `valid_after`, `valid_before`, `signature`; `kind: "sweep_permit"` adds
  `deadline`, `permit_nonce` (the token's EIP-2612 nonce), `permit_signature`
  (65 bytes) and `terms_signature`.
- The server checks everything before spending: the sweeper is its own, the
  token is on the chain's allowlist, the hook is the deployment's, the
  signature recovers to `from` (a `from` with code only as an EIP-7702
  delegation to the pinned Simple7702Account), the authorization is unused,
  `from` holds `value`, and an `eth_call` of the exact call succeeds. Its fee is
  the simulated cost plus a margin, never above `max_fee` and always below
  `value`. A zero-fee claim must name this relayer and is subsidised within the
  daily allowance and budget.
- `200` `{status, chain_id, tx_hash, fee, subsidised, outcome, replay}`:
  `status` is `submitted | pending | landed | failed`; `outcome`, once
  resolved, is `ours | other | reverted | dropped | abandoned | not_sent`
  (`other`: someone else swept first). Idempotent per signed authorization: a
  resubmission answers from the relayer's record (`replay: true`) and never
  sends again; `pending` resolves from chain state, never by resending.
- `422 stealth_sweep_refused` is permanent for that signature, with a bounded
  `details.reason`: `sweeper_mismatch`, `token_not_allowed`,
  `hook_not_allowed`, `relayer_mismatch`, `zero_recipient`,
  `recipient_not_allowed`, `max_fee_not_below_value`, `window_not_open`,
  `window_closing`, `invalid_signature`, `authorization_used`,
  `permit_nonce_mismatch`, `unsupported_signer`, `balance_insufficient`,
  `simulation_reverted`, `fee_insufficient`, `fee_not_below_value`,
  `subsidy_not_eligible`, `subsidy_exhausted`. On `fee_insufficient` or
  `subsidy_exhausted`, re-sign the fee-paying terms from a fresh quote. Also
  `422 validation_failed` and `422 stealth_sweep_not_enabled`.
- `503 stealth_sweep_unavailable` (`Retry-After: 5`): the chain, a price or the
  relayer's store could not be read, or the send was refused before it left.
  Nothing was sent.

**Privacy.** The relayer stores, per signed authorization, the chain, token,
`P'`, nonce and its own broadcast, never the recipient. The free-claim
allowance is keyed by a hash of `(UTC day, chain, P')`, kept two days.

### 3.10 Token approval by signature

**Quote.** A client that can sign the origin token's permit MAY send
`token_permit_supported: true` on a quote, including a preview with a connected
wallet. It MUST NOT opt in on a walletless preview, or for Ethereum DAI unless
the user chose unlimited approval. The default is false. Without opt-in there
is no allowance check, offer or added gas.

The venue returns `token_permit_offered: true` only for an opted-in Permit2
pull through the venue's pull contract (§2.3). Escrow, long-tail, BTC/SOL
payout, limit, shielded and deposit routes are excluded. The caller's named
credential and the origin chain and token must qualify, the wallet must have
no code there, its allowance to Permit2 must be below `from_amount`, and the
token's `DOMAIN_SEPARATOR()` must match the expected domain. The batch must
meet the cost limit and no earlier failed batch for that wallet and token may
still have a live pull. A failed or late read means no offer. Only an offer
includes the permit gas in the quote's existing gas figure and gas floor.
Otherwise the field is absent and the wallet needs sufficient allowance or a
user-paid approval. The offer supplies no permit fields. Only the firm
quote's offer binds (§3.6).

**Execute.** With that offer and a short allowance the client MAY include
`token_permit` on `POST /xochi/execute`. It signs the intent, then the token's
permit, then the pull. The permit is separate from `pull_authorization`.
The object has exactly three members.

- `value` (decimal string) is the pull's `permitted.amount` or 2^256 − 1.
  Approval replaces the allowance. An exact pull consumes it all. Unlimited
  approval still requires a signature for each pull. Ethereum DAI accepts
  only the maximum, signed as `allowed = true`.
- `nonce` (decimal string) is the token's `nonces(owner)` at signing.
- `signature` is `0x`-prefixed hex, exactly 65 bytes `r || s || v`, low `s`,
  `v` 27 or 28 only. It MUST recover the quote's wallet.

The stored quote and token registry determine the owner (the quote's wallet,
`holder` for Ethereum DAI), spender (canonical Permit2, §2.3), token, chain
and domain. None comes from the execute request. The signed `deadline`
(`expiry` for Ethereum DAI) is always the pull's own `deadline` and is omitted
from `token_permit`.

**EIP-712 types.** The verifying contract is the token. The salted domain
encodes the origin chain id as a 32-byte big-endian salt.

| Form | Domain | Message |
|---|---|---|
| `standard` | `EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)` | `Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)` |
| `chain_address` | `EIP712Domain(uint256 chainId,address verifyingContract)` | `Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)` |
| `salted` | `EIP712Domain(string name,string version,address verifyingContract,bytes32 salt)` | `Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)` |
| `dai` | `EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)` | `Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)` |

**Refusals (§3.5).** Unless the stored quote offered the permit and the route
and caller's credential still qualify, the venue ignores it even if malformed.
Missing and `legacy` credentials never qualify. Otherwise, after intent and
replay checks and before claiming the intent, the venue checks the supplied
permit's shape, value and signature. The venue reads the allowance,
the token nonce and this pull's Permit2 nonce at one block. A read before
the block of a previous successful receipt for this permit nonce returns
`503 token_permit_busy`. Otherwise, when the allowance is short and the pull
nonce is unspent, the venue MUST compare the signed permit nonce with the
token nonce at that block. A lower nonce gives `422 token_permit_refused`
with `reason: nonce`. A higher nonce gives `503 token_permit_busy`. In every
other case, including a failed chain read, the venue proceeds.

| Answer | `details` and client action |
|---|---|
| `422 token_permit_refused` | `reason` is `malformed` (non-object, missing or extra member, bad decimal or hex), `value` (disallowed amount) or `signature` (length, `v`, high `s` or signer). Surface the failure. Do not retry. |
| `422 token_permit_refused` | `reason: nonce`. Get a new quote and a new permit. Never resend. |
| `503 token_permit_busy` | Another batch for this permit nonce is unfinished, the venue's node is behind or the venue cannot read the slot store. The answer carries `accepted: false`. Only while the attempt is open and the quote and pull remain valid, resend unchanged after `retry_after` (30 seconds on Ethereum, 15 elsewhere). |
| `503 pull_failed` after the claim | The token domain changed, the wallet gained code, the cost exceeded the venue's limit or the batch trial run failed. No markers. Poll `GET /xochi/status/:intent_id`. Never resend. |

After any `422 token_permit_refused` the client MUST NOT sign again on the
same quote. On `token_permit_busy` the client MAY end the attempt as
`not_executed` when its resend window closes, even before the quote expires.
Once the client ends an attempt marked `details.funds_moved: false`, it
MUST NOT send that execute again.

Both pre-claim error codes carry `details.funds_moved: false`. Before the
claim the venue MUST NOT log, store or pass on the permit signature or the
pull signature. The marker requires confirmed release of the execute lock
and no claim (§3.5). With or without a permit, other pre-claim refusals keep
§3.5's marker rules. After the claim an execute refusal on this pull never
carries that marker.

The marker says no funds had moved when the venue answered. An approval
alone moves no funds. A landed pull does. The marker does not cancel the
signatures. Anyone holding them can still submit them until the pull deadline.
A marked permit refusal requiring a new quote needs no wait for that deadline.

After the claim the venue records the pull before any trial run and follows
it until its deadline. If the pull lands, whoever sent it, the venue fills
or refunds the order.

At pull time sufficient allowance means a plain pull. With a short allowance
and no usable permit the usual allowance refusal applies. Otherwise the venue
runs a trial of the exact batch before sending the permit and then the pull
in one transaction. The permit may fail, but a failed pull reverts the entire
transaction.

See `conformance/token-permit.json` and `conformance/token-permit.schema.json`.

---

## 4. Fee model (normative, conformance-tested)

A quote's `fee_breakdown` is the **layered** fee split: a never-discounted cost
floor (solver spread + price impact) plus two tier-discounted cuts (venue +
routing). The machine-checkable artifacts:

- **`fee/schedule.json`**: the canonical rate schedule (below).
- **`fee/schema.json`**: JSON Schema for the wire `fee_breakdown` object.
- **`fee/vectors.json`** — input→`fee_breakdown` vectors a compliant fee
  implementation MUST reproduce (the deterministic core; §4.5).

### 4.1 Tiers

A `trust_score` maps to a `tier`, highest boundary first:

| Trust score | Tier |
|---|---|
| ≥ 100 | `institutional` |
| ≥ 75 | `premium` |
| ≥ 50 | `verified` |
| ≥ 25 | `trusted` |
| ≥ 0 (else) | `standard` |

`verified`/`premium`/`institutional` require attestation proofs
(`verified` → `compliance`; `premium`/`institutional` →
`compliance` + `non_membership`). If the presented `attestations` do not satisfy
the score-derived tier, it is **gated down** to the highest tier whose
requirements are met (e.g. score 50 with no proofs → `trusted`).

### 4.2 Rate schedule (bps)

`asset_class` is `stable` or `volatile`. The **solver spread** is the
never-discounted floor, identical at every tier:

| Layer | Tier | stable | volatile |
|---|---|---|---|
| solver | (all) | 8 | 18 |
| venue | standard | 6 | 10 |
| venue | trusted | 5 | 8 |
| venue | verified | 3 | 5 |
| venue | premium | 2 | 3 |
| venue | institutional | 1 | 2 |
| routing | standard | 8 | 12 |
| routing | trusted | 6 | 9 |
| routing | verified | 4 | 6 |
| routing | premium | 2 | 4 |
| routing | institutional | 1 | 2 |

Headline totals (solver + venue + routing, no impact, non-ACP): stable
`22/19/15/12/10`, volatile `40/35/29/25/22`.

### 4.3 Price impact

Price impact is a solver **cost** (slippage against a thin book), not a
discountable fee:

```
price_impact_bps = clamp(round(k * fill_usd / available_liquidity_usd), 0, cap)
```

with `k = 50`, `cap = 150`. It MUST be `0` when depth is unknown or
non-positive. A fill is only quotable when `fill_usd ≤ available_liquidity_usd *
0.25`.

It is a charged fee layer in bps of origin notional, not market impact; a
0.15 quote reports route cost and market impact separately (§4.7).

### 4.4 Computation (normative)

Given `tier`, `asset_class`, `input_amount` (origin base units), `acp_origin`,
and the impact inputs:

```
solver  = solver_bps[asset_class]
venue   = venue_bps[tier][asset_class]
routing = acp_origin ? 0 : routing_bps[tier][asset_class]      # ACP waiver (§4)
impact  = price_impact_bps(fill_usd, available_liquidity_usd)   # §4.3

total_bps = max(solver + venue + routing + impact, solver)      # solver-floor clamp

# each layer floors INDEPENDENTLY:
layer_fee(bps) = floor(input_amount * bps / 10000)
solver_fee  = layer_fee(solver)
price_impact = layer_fee(impact)
venue_fee   = layer_fee(venue)
routing_fee = layer_fee(routing)
total_fee   = solver_fee + price_impact + venue_fee + routing_fee
```

Normative points a conformant implementation MUST honor:

- **Per-layer floor.** Each layer amount is floored independently; `total_fee` is
  the **sum of the four floored layers**, which can be a hair below
  `floor(input_amount * total_bps / 10000)`. Do not floor the total.
- **ACP waiver.** `origin = acp` zeroes the **routing** layer only (`routing_fee_bps
  = 0`, `routing_fee = "0"`); the routing cut is already paid via the ACP job
  budget, so charging it again double-bills. Advertised MUST equal charged.
- **Solver floor.** `total_bps ≥ solver_fee_bps` always. (With non-negative
  layers the sum already dominates; the clamp is a hard invariant.)
- **Settlement type does not change the layered fee.** Unlike the legacy model
  (§4.6), the layered model has no privacy premium; `public`/`stealth`/`shielded`
  price identically.

### 4.5 Wire object & conformance

The wire `fee_breakdown` (`fee/schema.json`) carries, all snake_case; bps are
integers, amounts are base-unit integer **strings**:

`tier`, `asset_class`, `solver_fee_bps`/`solver_fee`,
`price_impact_bps`/`price_impact`, `venue_fee_bps`/`venue_fee`,
`routing_fee_bps`/`routing_fee`, `total_bps`/`total_fee`, `surplus_share_pct`,
plus the price-oracle-derived `gas_floor {amount, usd}` and `total_usd`, and,
only when the request carried `promo_discount_bps > 0`, `discount {source, bps,
amount}` (xochi#584).

`discount` is informational: `source` (`tier` | `promo`, a tie goes to `tier`)
names which discount priced the quote, where
`discount = max(tier discount, min(promo discount, Institutional discount))`, so
a promo never prices below the Institutional tier (12 bps off stable, 18 off
volatile), carved venue first, never off the solver spread or the gas floor.
`venue_fee` and `routing_fee` are already net of it; a consumer MUST NOT
subtract it again, and the reconciliation below is unchanged by its presence.

The fields through `surplus_share_pct` are the **deterministic core**: a
compliant fee implementation MUST reproduce them exactly for every vector in
`fee/vectors.json` (the §4.4 algorithm over the §4.2/§4.3 schedule). `gas_floor`
and the `*_usd` fields depend on a live price oracle and gas quote, so they are
validated for **shape** only, not recomputed; so is `discount`, whose promo input
is a worker-side value no vector carries. A consumer SHOULD reject a
`fee_breakdown` that fails reconciliation — the four layer bps MUST sum (clamped)
to `total_bps` and the four layer amounts MUST sum to `total_fee`. The reference
implementation and these checks ship in xochi-sdk's `@xochi/client`
(`computeFeeBreakdown`, `assertFeeBreakdownInvariants`, `packages/client/src/fee.ts`).

Positive fill slippage above the quote is split per `surplus_share_pct` (15%
captured; the remainder returns to the taker).

### 4.6 Legacy model (deprecated)

Before the layered model, quotes carried a single trading fee + settlement-type
privacy premium and **no** `fee_breakdown`. The layered model is the normative
one, gated server-side by `xochi_layered_fees`, which defaults to ON
(`XOCHI_LAYERED_FEES=false` rolls back to the legacy model).
A quote that omits `fee_breakdown` is a legacy quote;
clients SHOULD treat its absence as legacy-mode and MUST NOT synthesize a layered
breakdown from the headline fee.

> Multi-solver fee attribution (which bps accrue to whom under open solving) is
> reserved for the solver protocol (§7).

### 4.7 Route cost and market impact (0.15)

Two quote fields, one formula each. Amounts are base-unit integers: the origin
`from_amount` in decimals `d_o`, G in destination decimals `d_d`, and for market
impact the venue's expected output `X` in its decimals `d_x` and its input `I`
in origin units (long-tail: `I = from_amount`, the whole input is sold;
`provider_route`: the routed amount, input net of the venue fee). Each price
`P` is the decimal USD price of the price-oracle execution-grade snapshot the
quote was priced with, exact to its precision.

```
value(units, d, P) = units * P / 10^d            # exact rational arithmetic, no floats

route_cost.bps    = ceil( (value(from_amount, d_o, P_o) - value(G, d_d, P_d))
                          / value(from_amount, d_o, P_o) * 10000 )
market_impact.bps = ceil( (value(I, d_o, P_o) - value(X, d_x, P_x))
                          / value(I, d_o, P_o) * 10000 )
```

- **`route_cost`** is the all-in oracle shortfall between the input and the
  guaranteed net output: every fee layer (§4.3's included), the gas floor, the
  haircut, venue fees and market impact. Label it "route cost", never "price
  impact".
- **`market_impact`** is the venue alone, for warnings: it uses the venue's
  expected output, so it excludes this venue's fees and the haircut and
  includes the external venue's own fees and spread. It exists only where a
  venue does (`liquidate_then_pay`, `provider_route`); elsewhere it is
  `{ "status": "not_applicable" }`.
- `ceil` rounds toward the larger loss. A gain is negative and rounds toward
  zero.
- A computed field is `{ "status": "ok", "bps": <int>, "prices_observed_at":
  <unix> }`, the oldest `observed_at` of the prices it used. Missing data is
  `{ "status": "unavailable", "reason": "price_unobserved" | "price_stale" |
  "no_venue_estimate" }` with no `bps`; never 0, never `price_impact_bps`.
- Warning thresholds are consumer policy; suggested defaults warn at
  `market_impact.bps >= 100` and warn strongly at `>= 300`.
- `fee_breakdown.price_impact_bps` is unchanged: the §4.3 fee layer in bps of
  origin notional, authoritative only as a fee component.

Vectors: `conformance/route-cost.json` (MAGIC to USDC 194/61 bps, USDC to BTC
185/64 bps, a gain, missing and stale prices, no venue estimate, inventory).

---

## 5. Settlement types

### 5.1 Types

| Type | Recipient mechanism | Expected fill | Status surfaces |
|---|---|---|---|
| `public` | plain address | ~30s | tx hashes |
| `stealth` | ERC-5564 → ERC-4337 counterfactual account, gasless claim, on the chains in `stealth_chains` (§6) | ~60s | `stealthAddress`, `ephemeralPubKey`, `counterfactualAddress` |
| `shielded` | Aztec note (reserved and unavailable: refused `settlement_not_allowed` whatever the deploy's allowlist or sidecar configuration) | — (not offered) | `noteCommitment`, `nullifierHash`, `l2TxHash` (scalars) |

Shielded is not offered to takers today: the xochi Worker serves it as
unavailable in `settlement_options` and refuses it as a `settlement_preference`
while shielded is not offered by the venue (the Worker's
`SHIELDED_SETTLEMENT_LIVE` flag). The served status surfaces are the three
nullable scalars above; no array of note hashes or nullifiers is served.
They are served on `GET /xochi/status/:intent_id`, a read by intent id that
an integrator API key authorizes (§3.1), not the intent's owner, so they link
the intent to its Aztec transaction for whoever holds that key.
`ESCROW-RFC.md` §5.1 ("Recipient") keeps the tx off any such read for its
`[PROPOSED]` shielded release, so before shielded is offered under it these
fields leave that read or become owner-scoped there, in lockstep with
Riddler.

The xochi Worker's intent read (`GET /api/intent/:id` and its `/status`,
xochi#565) carries the same link and more. For a stealth or shielded intent it
serves the full record only to a session for the intent's wallet or to the
per-intent read token (`X-Xochi-Read-Token`) minted at execute; any other
caller gets a status-only view (`legs_withheld: true`): on `/api/intent/:id`
only `id`, `status`, `from_chain_id`, `to_chain_id`, `settlement_type` and
`settlement_confirmed`; on `/status` only `intent_id`, `status`, `terminal`,
the two chain ids, `settlement_type` and `settlement_confirmed`. Before
shielded is offered, **every read not authenticated as the intent wallet's
session MUST receive the status-only view**, whether or not it presents a read
token; this lands in lockstep with the Worker before
`SHIELDED_SETTLEMENT_LIVE` can be enabled. Every other field (the tokens and
amounts, `quote_id`, `tier`, `fee_rate`, the Aztec note hash, every tx hash
with its chain id, `created_at` and `updated_at`, and any error, substatus or
refund text, under whatever names the Worker serves them) goes only to a
session for the intent's wallet. The view is an allowlist, so a field the
Worker adds later stays owner-only until it is added deliberately.
A list of withheld fields would not hold: the origin `tx_hash` is a public
transaction whose block dates the move and whose transfer gives the
amount, which `fee_rate` and `tier` map to `from_amount` through the
published fee schedule (§4); a note hash and a nullifier are public
effects in the Aztec transaction's block; a timestamp narrows that block
as a block number does; and a `transfer_to_private` spends a public
balance, so its amount is public and, with a time, narrows the candidates
further. Residual: the status-only view is readable
by intent id alone, and polling it dates each lifecycle move, the move to
`completed` among them, to within the poll interval; closing that needs an
owner-only status read, which the Worker does not serve.

`nullifierHash` is misleading: it is the first protocol nullifier of the
transaction, and a `transfer_to_private` spends a public balance and nullifies no
note, so it is not the nullifier for the note the taker receives. A
transaction-centric receipt replaces these scalars, with no scalar aliases, when
Riddler serves it; it is written here then, not before.

**Solver-funded shielded sources (0.18).** A shielded settlement of a
long-tail origin (§3.3) is funded by the venue, not pulled from the taker on
the corridor's source chain: the taker's Permit2 pull to the venue's seller
wallet (§2.3) happens on the origin chain, the seller wallet sells it, and the
venue's funder wallet pays the corridor's collector on the source chain. The
shielded terms and manifest name that source. Under `atomic_sale` the funder
pays only once the origin pull and sale are final; under `solver_fronted` it
pays first and the pull waits for the shielded payout to be final (§2.3).

- **`ShieldedTermsV2`** is `ShieldedTermsV1`'s members, in order, then
  `string sourceKind` (`"user_pull"` | `"solver_funded"`), `address
  sourceFunder`, `uint256 originChainId`, `bytes32 originRef`, `address
  refundToken` and `uint8 refundTokenDecimals`. `originRef` is an execution
  member, so `ShieldedPreviewV2` is the V2 terms without it and the V1
  execution members.
- **`CorridorManifestV2`** is `CorridorManifestV1`'s members, in order, then
  `string sourceKind` and `address sourceFunder`, and is used from manifest
  revision 3; `originChainId`, `originRef` and the refund members are per
  intent and live only in the terms. Revisions 1 and 2 stay
  `CorridorManifestV1`, and their digests (the OXDAI revision 2
  `manifestDigest` among them) do not move. A `CorridorManifestV2` below
  revision 3, or a `CorridorManifestV1` at 3 or above, is refused
  (`manifest_type_mismatch`).

What each member means, for both kinds:

- **`source.wallet`** is the taker, the origin wallet: the wallet that signs
  the terms, the binding's `sourceWallet`, and `refundAddress`
  (`refundAddress` MUST equal `source.wallet` in V2).
- **`sourceAuthorizationDigest`** is the EIP-712 digest of the taker's own
  pull: the source pull for `user_pull`; the origin Permit2 pull to the seller
  wallet, on `originChainId`, for `solver_funded`.
- **`sourceKind` and `sourceFunder`** equal the manifest's. `sourceFunder` is
  the zero address for `user_pull` and the venue's funder wallet (nonzero) for
  `solver_funded`.
- **`originChainId`** is the chain of the taker's own pull: `source.chainId`
  for `user_pull`; the firm quote's `from_chain_id` for `solver_funded`.
- **Collector matching.** The collector credits a transfer of `source.amount`
  of `source.token` on `source.chainId` to `collector` from `source.wallet` for
  `user_pull`, and from `sourceFunder` for `solver_funded`. A watcher that
  matches `source.wallet` on a `solver_funded` order never sees its funding.
- **`originRef`** is `keccak256(abi.encode(bytes32 sourceAuthorizationDigest,
  bytes32 keccak256(bytes(saleId)), bytes32 originSalt))`. `saleId` is the
  venue's sale id (`""` for `user_pull`). `originSalt` is 32 bytes the venue
  draws at random for each intent and never discloses: without it nobody can
  link `originRef` to the public origin pull, and the venue MUST NOT reuse a
  salt across intents. The venue MUST store `originSalt` only encrypted at
  rest, with the intent record, and MUST delete it when the order's refund
  window closes: when the order is terminal (§3.4) and any refund it owes is
  confirmed. It is never logged and never returned by any endpoint.
  `originRef` and its preimage never leave the signed terms: no wire
  response, status read, receipt, log, Aztec note or memo carries them beyond
  the signed terms the taker and the venue hold. A client
  cannot recompute `originRef`; it checks only that it is a nonzero `bytes32`.

**Refunds (owner decision D6).** A refund is owed only for a payout that
failed after a successful atomic pull: under §2.3 "No pull without a fill"
every other failure moves nothing, and a `solver_fronted` order pulls only
after its payout is final, so it never owes one. An owed refund is confirmed
within §2.3's 24-hour bound. A V2 refund goes to the origin wallet, `refundAddress` =
`source.wallet`, in `refundToken`, whose decimals the terms carry as
`refundTokenDecimals`:

- `user_pull` (the taker funds the corridor source itself): `refundToken` is
  `source.token` on `source.chainId`, `refundTokenDecimals` is the manifest's
  `sourceDecimals`, and `refundAmount` is `source.amount`, as in V1 (design A
  refunds the collected principal in full when the settlement fails after the
  collection).
- `solver_funded` (a long-tail order, `atomic_sale` or `solver_fronted`,
  §2.3): `refundToken`, `refundTokenDecimals` and `refundAmount` are the firm
  quote's `min_sale_proceeds` (§3.6): its `asset_id`, `decimals` and
  `amount`, the proceeds token on `originChainId` that the taker saw before
  signing (`refund_token_mismatch`, `refund_amount_mismatch`). `refundAmount`
  is a floor: an `atomic_sale` refund is the realized proceeds of the sale,
  never less than `refundAmount`; a `solver_fronted` order owes
  `refundAmount` only if the venue breaks §2.3 by pulling before the payout
  is final. The refund is never in the corridor's source token and never a
  number in source units.
- **Settlement deadline (0.19).** The venue sets `settlementServiceDeadline`
  on `solver_funded` terms by §2.3 "Refund in time", and every credit right
  of the payout expires by it or is reclaimed before the refund (§2.3
  "Failed, deterministically"); those venue MUSTs are what make payout and
  refund exclusive. A client cannot see the
  quote's issue time or the venue's margin, so it applies only a sanity cap
  before signing: it refuses `solver_funded` terms whose
  `settlementServiceDeadline` is later than its own clock at signing plus
  86400 seconds less the refund margin it holds for the venue, from the
  venue's authenticated per-venue configuration beside its seller pins, or
  14400 seconds when that configuration names none
  (`settlement_deadline_too_far`). The pull cannot precede the taker's
  signature, so terms past the cap could not meet the 24-hour bound for an
  early pull. The cap applies under either order, since the order is not
  signed; passing it does not show that the venue chose its deadline
  correctly. The venue MUST NOT pull (`atomic_sale`) or fund the corridor
  (`solver_fronted`) for a `solver_funded` order before it holds these terms
  signed by the taker (§2.3 "Signed terms first").

For a public or stealth long-tail order the same rule holds without V2
terms: an `atomic_sale` refund is the realized proceeds of the sale (never
less than `min_sale_proceeds.amount`), in the proceeds token on the origin
chain to the origin wallet; a `solver_fronted` order owes none (if the venue
breaks §2.3, it owes `min_sale_proceeds.amount` the same way).

**One signing chain.** The V2 domain is V1's (name, version, salt) except that
`chainId` is `originChainId`, for the terms, the preview and the V2
`RecipientBinding` (V1's type; its `sourceChainId` member stays the
manifest's). A taker on a `solver_funded` order therefore signs every message
(origin pull, binding, terms) on the one chain its wallet is on; a wallet
refuses typed data for another chain. For `user_pull` `originChainId` is
`source.chainId`, which is V1's rule. A verifier of a V2 binding takes the
chain id from the terms' `originChainId`, not from the manifest.

V1 is unchanged, and a client that pins `ShieldedTermsV1` keeps refusing V2
terms. A client checks V2 terms in this order and refuses with the first
failure (0.19): `protocolVersion`, the V1 member checks, `sourceKind`,
`sourceFunder`, `originChainId`, `originRef`, `refundAddress`, `refundToken`
and `refundTokenDecimals`, `refundAmount`, then the `settlementServiceDeadline`
cap. Vectors: `conformance/shielded-terms-v2.json` (approved by the owner,
xochi-sdk#507; still inert while §5.1 holds shielded reserved), with refusals for every rule above.

### 5.2 Non-custodial escrow envelope

On a corridor the venue advertises (§6 `escrow.corridors`), quote, execute and
status responses carry an escrow-reference envelope: which escrow holds the
taker's principal, what terms release it, and how the order stands.

- **Absent by default.** A server MUST NOT emit any envelope field unless it
  advertises the escrow capability (§6). A client MUST treat their absence as
  "escrow not active" (direct-pull settlement, §2.3), never as an error.
  `escrow: null` means the same.
- **No new signed struct.** No envelope field enters the §2.1 `XochiIntent`,
  which stays exactly 12 fields. On an escrow quote the pull the taker signs
  (§2.3) is the escrow open: its `to`/`spender` is the escrow and its nonce /
  witness is the v2 `orderId`. A client MUST run the §2.3 escrow binding before
  signing it, and MUST refuse an escrow quote it cannot bind. The conformance
  suite (§8.1) is unchanged.
- **Self-submitted or relayed.** The depositor MAY call `openWith*` itself with
  `open_auth` and its pull signature; or it sends the pull signature to
  `/xochi/execute`, and the venue submits the open from its relayer.
  `/xochi/execute` without a `pull_signature` answers the order's escrow status.
- **Refund needs no one.** Principal leaves the lock only by `claim` against a
  fill proof, before `refundableAt = fill_deadline + claimWindow`, or by
  `refund`, which anyone MAY call from `refundableAt` on. `claimWindow` is the
  escrow's (read it on chain, with the lock's own `refundableAt`).
- **Forward-tolerant.** A client SHOULD ignore unknown envelope fields (the
  canonical `OrderTerms`/`destCommitment` encoding is pinned in `ESCROW-RFC.md` §2).

#### 5.2.1 Envelope fields

All optional; snake_case on the wire; base-unit amounts are integer strings.

| Field | Type | Appears on | Meaning |
|---|---|---|---|
| `escrow.address` | `string` (address) | quote, execute, status | The `RiddlerEscrow` (origin chain) the venue says will hold / holds the principal. Informational: a client MUST compare the pull-auth `to`/`spender` and `order_terms.escrow` to its own caller-pinned escrow for the origin chain, never to this field (§2.3, `ESCROW-RFC.md` §7). |
| `escrow.order_id` | `string` (`bytes32` hex) | quote, execute, status | `orderId = keccak256(abi.encode(ORDER_TYPEHASH, OrderTerms))` — the escrow key the ERC-3009 nonce and the Permit2 witness carry. Same value as the solver-side `Award.escrow.intentRef` (SOLVER-RFC §5.2). |
| `escrow.fill_deadline` | `string` (uint seconds) | quote, execute, status | The fill boundary. `refund()` to the depositor becomes **permissionless** at `fill_deadline + claimWindow` (the escrow's claim window), not at `fill_deadline`. |
| `refundable_at` (top level, beside `escrow`) | `integer` (unix seconds) | quote, execute, status | Informational: `fill_deadline` plus the escrow's `claimWindow`, as the server computed it, so a client can show when refund opens. A client MUST take the refund time it acts on from the lock's own `refundableAt` on chain, never from this field. |
| `escrow.order_terms` | `OrderTerms` (§5.2.2) | quote | The origin terms `order_id` hashes over. |
| `escrow.dest_opening` | `DestOpening` (§5.2.2) | quote, status | The opening of `order_terms.dest_commitment`, so a client recomputes the commitment from its own recipient, token and minimum output (never trusting a quoted commitment) and keeps it as dispute evidence. |
| `escrow.open_auth` | `{ expiry, signature }` | quote | The venue's EIP-712 `OpenAuth(bytes32 orderId,uint256 expiry)` on domain `RiddlerEscrow`/`1` (`ESCROW-RFC.md` §12), required by every `open*`. |
| `escrow.slash` | `EscrowSlashStatus` | status | Present only on a refunded order a bonded panel solver won and never filled, once a slash is proposed on its `SolverBond`. Never on a direct award (§5.2.4): there is no bond. |
| `escrow.proof_receipt` | `ProofReceipt` (§5.2.3) | status | Reserved, not served. How the fill was proven and at what tier. |

#### 5.2.2 `OrderTerms` and `DestOpening`

`OrderTerms` holds the origin side only; the destination enters through
`dest_commitment`:

| Field | Type | Source |
|---|---|---|
| `depositor` | `string` (address) | origin funds owner / refund target (`XochiIntent.wallet`); MUST be the pull-auth signer |
| `from_chain_id` / `to_chain_id` | `string` (uint) | corridor |
| `from_token` | `string` (address) | origin token; MUST be the pull-auth token |
| `from_amount` | `string` (uint) | principal locked; MUST be the pull-auth amount |
| `fill_deadline` | `string` (uint seconds) | fill boundary (refund at `fill_deadline + claimWindow`) |
| `escrow` | `string` (address) | the `RiddlerEscrow` the pull-auth must target |
| `dest_commitment` | `string` (`bytes32` hex) | commitment to the `DestOpening` |

`DestOpening`:

| Field | Type | Source |
|---|---|---|
| `recipient` | `string` | destination `to` (cross-VM; `XochiIntent.recipient`) |
| `to_token` | `string` | destination token; an EVM token MUST be its address |
| `to_amount` | `string` (uint) | minimum output the release predicate asserts; MUST be `>=` the taker's minimum |
| `blinding` | `string` (`bytes32` hex) | venue-derived, non-zero |
| `intent_id` | `string` | ties to the `XochiIntent` (§2.1) |

The canonical encoding (keys, `destCommitment`, `orderId`) is pinned in
[`ESCROW-RFC.md`](ESCROW-RFC.md) §2 (reference: `@xochi/signer`
`computeDestCommitment`/`computeOrderId`; vectors `conformance/order-id.json`).
A client recomputes both before signing an escrow pull (§2.3, `ESCROW-RFC.md` §7).

#### 5.2.3 `ProofReceipt` (reserved shape)

The proof-of-fill surfaced on status once a fill is claimed. `proof_tier` is the
verifier strength for the corridor (`attested → optimistic → verified`;
`ESCROW-RFC.md` §5); `proof` mirrors the solver-side
`FillProof` tagged union (SOLVER-RFC §6).

| Field | Type | Meaning |
|---|---|---|
| `proof_tier` | `string` (`attested` \| `optimistic` \| `verified`) | verifier strength that released (or will release) the escrow |
| `proof.kind` | `string` (`tx_hash` \| `oracle_attestation` \| `light_client` \| `zk`) | proof substrate (SOLVER-RFC §6) |
| `proof.*` | (per `kind`) | the proof payload; a consumer MUST treat an unknown `kind` as unproven (fail closed) |

A `proof_receipt` is descriptive, not authoritative: the escrow contract is the
source of truth for release. A client MUST NOT release-gate on it.

#### 5.2.4 Canton: direct award to the configured solver (ADR-0018)

The Canton corridor (Base USDC to Canton Coin, chain `253340876`) is served as
an escrow quote under Riddler ADR-0018. Nothing on the taker wire differs from
any other escrow quote: the envelope (§5.2.1) and the binding (§2.3) are the
same.

- **Award at quote time, no auction.** The venue awards the order when it
  quotes, to one configured Riddler-run solver, at a price sealed into the
  order. There is no panel auction, no quote-through bidding, no `SolverBond`,
  no reserve fill and no FillAuth. Text elsewhere (`SOLVER-RFC.md` §2.5, §4.2)
  that has a bonded panel solver bid on Canton is superseded for this
  corridor.
- **Recipient preapproval.** The recipient party MUST hold a Canton Coin
  `TransferPreapproval`: without one, the solver's transfer is a pending offer,
  not a delivery. The venue reads it once the order's fill deadline is fixed,
  ahead of the float gate and before any OpenAuth is issued, so nothing locks.
  A missing, mismatched or expiring preapproval is the permanent
  `422 escrow_refused` `recipient_not_preapproved` below. On a `503`,
  `escrow_unavailable` with
  `details.reason: recipient_preapproval_unverified` means the recipient's
  Canton Coin `TransferPreapproval` could not be read. Nothing was locked;
  retry on your own backoff.
- **Float gate.** The solver delivers Canton Coin from a capped float. A quote
  the float cannot cover is declined before any OpenAuth is issued, so nothing
  can lock: `503 insufficient_liquidity`, `details.reason`
  `solver_float_insufficient`, `solver_float_unverified` or `solver_halted`.
  Each is transient and carries no `Retry-After`; retry on your own backoff.
  Permanent refusals are `422 escrow_refused`, with `details.reason`:
  - `above_solver_fill_cap`: the fill is above the solver's per-fill cap;
  - `recipient_is_solver`: the recipient is the solver's own party;
  - `recipient_not_preapproved`: the recipient party holds no Canton Coin
    `TransferPreapproval` valid until at least an hour past the order's fill
    deadline, or one naming another party or network; create or renew it,
    then quote again;
  - `canton_solver_requires_escrow`: non-public settlement, or a credential
    that may only quote;
  - `canton_destination_not_live`: the corridor is switched off.
- **Delivery and claim.** The venue's tier-0 attester verifies the delivery on
  Canton (`cantonUpdateId` on status) and signs the `FillAttestation` that
  lets the solver `claim`. The status then reads `completed`.
- **Refund.** With no attested delivery, the lock refunds at `refundableAt`
  (`fill_deadline + claimWindow`), not at `fill_deadline`. Status reads
  `refund_pending`, then `refunded`. Anyone MAY call `refund`.
- **Token identity.** `to_token` and `dest_opening.to_token` are Canton Coin's
  MainNet instrument id (§3.3). `recipient_address` and
  `dest_opening.recipient` are the party id, byte for byte. Both key through
  `ESCROW-RFC.md` §2.1's hashed path; `conformance/order-id.json`
  `canton-mainnet-destination` is this route's `orderId` vector.
- **Disclosure** (ADR-0018 decision 15):
  - the venue's attester attests deliveries by a Riddler-affiliated solver;
  - during the canary, that solver signs through a gateway it cannot verify,
    and its float is capped at $50;
  - the refund opens at `refundableAt`, not at `fill_deadline`;
  - a no-show earns no slash compensation, because there is no bond;
  - Riddler commits to make the taker whole off-chain if a claim is paid
    without a delivery.
- **[PROPOSED] A second Canton instrument** (cBTC, a registry instrument)
  follows with its own `to_token` encoding, defined when it launches. Nothing
  above assumes Canton Coin is the only one.

---

## 6. Capabilities & discovery

`GET /xochi/capabilities` returns the capability matrix: `cross_chain_only`,
`order_bounds_usd {min,max}`, `deposit_attestation_signer`, `stealth_chains`,
`stealth_factory_address` (deprecated), optional `execute_ownership`, `chains[]`
(`chain_id`, `chain_name`, `vm_type` `evm|tvm|svm|cvm` (+ `utxo` in a 0.15
document), `address_format` `hex20|base58check|base58|canton_party` (+ `bech32`
in a 0.15 document), `min_stealth_notional_usd`,
`stealth_factory_address`, optional `roles` and `escrow_address`), `tokens[]`,
`corridors[]`, `conversion_pairs[]`, optional `routes[]`, `pull_recipients`.
`GET /xochi/routes` returns
`[{from_chain_id, to_chain_id, settlement_type, expected_fill_seconds}]` and
stays at that shape (§3.8).

**Stealth chains.** `stealth_chains` lists the chains a stealth settlement may be
quoted to (empty: none); a stealth quote to any other destination is refused
`stealth_requires_l1_destination` (the code predates multi-chain stealth).
`chains[].stealth_factory_address` is the SimpleAccount factory owning stealth
counterfactual accounts on that chain, `null` on a chain not in
`stealth_chains`; read it for the chain the claim runs on. The top-level
`stealth_factory_address` is deprecated and nullable: the factory on the first
`stealth_chains` entry, `null` when the list is empty. Like every address here it
is discovery, never a pin: a client MAY use `stealth_chains` to narrow its own
stealth chain set and MUST NOT widen a locally pinned factory allowlist from it,
since the factory decides who can claim.

**`execute_ownership`** is present, always `true`, while `POST /xochi/execute`
refuses a caller that does not own the quote (§3.5); absent on a server without
the check. What a caller may rely on it for, and the rollback rule, is §3.5's
sole-caller exception.

`chains[].roles` is present only on a chain that is not both an origin and a
destination; absent means both, and `["destination"]` marks a destination-only
chain (Canton, §3.3). Both encoding enums are append-only: a client MUST NOT read
a `vm_type` it does not recognise as `evm`, since that hands an address in an
unknown encoding to EVM address handling; treating the chain as unusable is the
safe reading. An **absent** `vm_type` still means `evm` (the field postdates the
endpoint).

Discovery is the source of truth for supported chains/tokens/corridors; clients
SHOULD prefer it over any static table. It SHOULD advertise `spec_version`.

**Authoritative exact routes.** `routes[]` is additive and ordered. Each entry is:

```text
{
  origin: { chain_id: uint, token: string },
  destination:
    | { kind: "chain", chain_id: uint, token: string }
    | { kind: "zk_money", token: string },
  privacy_modes: ("public" | "stealth" | "shielded")[]
}
```

The destination discriminator is load-bearing: a chain delivery of DAI MUST NOT
be interpreted as a `zk_money` delivery. A producer MUST advertise only modes
that the exact route can settle; in particular, it MUST NOT list `shielded`
before executable shielded settlement is live. Consumers MUST parse each entry
atomically, discard an entry with a malformed known field or unknown
discriminator/mode, preserve valid entries in served order, and ignore unknown
additive object keys.

When present, including as an empty list, `routes` is the authoritative selector
source: a consumer MUST query an exact origin/destination entry rather than
cross-producting `chains[]` and `tokens[]`. The current producer derives
same-symbol cross-chain routes and opted-in cross-token same-chain routes from
its existing route, token and conversion gates. It advertises no same-token
self-loop and no implicit cross-token cross-chain route.

If `routes` is absent, consumers MAY downgrade to their prior conservative
rules: same-symbol cross-chain routes may use existing leg support; cross-token
same-chain still requires `conversion_pairs[].same_chain: true`; cross-token
cross-chain stays disabled. A present but non-array or otherwise unusable
`routes` value MUST fail closed to no routes and MUST NOT trigger the legacy
downgrade. `conversion_pairs[].same_chain` retains its existing per-pair meaning
and MUST NOT be read as an exclusive-route marker. A producer may therefore add
`routes` without changing any existing quote or capability field.

**Escrow (§5.2):** the escrow envelope is gated on a capability advertised
here: a top-level `escrow { enabled, proof_tiers[], confidentiality_tiers[],
corridors[] }`, a per-chain `chains[].escrow_address`, and
`pull_recipients[chain].escrow`. The served schema makes `escrow` **absent, never
`enabled: false`**, while escrow is off on a deploy; a client MUST NOT expect any
§5.2 envelope field unless `escrow` is present with `enabled: true`. On a listed
corridor a `public` quote carries `escrow` and its pull `to`/`spender` is the
escrow address rather than `pull_recipients[chain].erc3009`/`permit2`.

Every escrow address this document advertises (`chains[].escrow_address`,
`pull_recipients[chain].escrow`) is discovery only, never a pin; the §2.3
escrow binding applies.
`@xochi/signer` runs the binding in `assertEscrowQuoteMatchesRequest`, against
the caller's `expectedEscrows`; `@xochi/client` against
`MachineConfig.escrows`. Without a pin for the origin chain both refuse an
escrow-bearing quote before signing.

### 6.1 Expanded routes (0.15)

A negotiated 0.15 document (§3.8) carries the full key set on **every**
`routes[]` row:

```jsonc
{ "origin": { "chain_id": 42161, "token": "USDC",
              "asset_id": "0xaf88d065e77c8cc2239327c5edb3a432268e5831" },
  "destination": { "kind": "chain", "chain_id": 8253038, "token": "BTC",
                   "asset_id": "native" },
  "privacy_modes": ["public"],
  "settlement": "provider_route", "quote": "firm", "execute": true,
  "swap_kinds": ["exact_input"], "max_order_usd": 1000 }
```

- `settlement`: `inventory | liquidate_then_pay | provider_route | escrow |
  quote_through`.
- `quote`: `"firm"` (firm quotes are served), `"preview"` (only `preview: true`
  requests; show an indicative price, never sign, pull or authorize against it)
  or `"none"` (configured on this deploy but not quotable now; show it as
  unavailable, never request a quote).
- `execute`: a JSON boolean.
- `asset_id` on both endpoints: authoritative, and the exact string sent as
  `from_token`/`to_token` (§3.3 spelling and comparison).
- `swap_kinds`, `max_order_usd`: optional limits.

A row is **expanded** when it carries any of `settlement`, `quote`, `execute`
or an endpoint `asset_id`. Every route of a new kind (`liquidate_then_pay`,
`provider_route`, any future kind) is expanded.

**A consumer MUST discard an expanded row**, atomically, keeping the rest of
the list in served order, when:

- `settlement` is missing or unknown; `quote` is missing or unknown; `execute`
  is missing or not a boolean; either endpoint lacks a non-empty `asset_id`;
- `quote != "firm"` and `execute == true`;
- a `provider_route` row's `privacy_modes` is not exactly `["public"]`
  (0.18: a `liquidate_then_pay` row is no longer public-only);
- one `(chain_id, symbol)` appears with two asset ids anywhere in the document
  (every row naming it goes; the producer fails closed the same way), or an
  `asset_id` disagrees with `tokens[].addresses[chain_id]` for its symbol.

**No downgrade.** Implicit defaults exist only for a recognised legacy route.

- In a 0.15 document (`spec_version: "0.15.0"`) a row missing any key is
  discarded, even one whose pair a 0.14 document lists: stripping the expanded
  keys from a row never makes it legacy.
- Only in a body whose `spec_version` is exactly `"0.14.0"` (un-negotiated, or
  a 0.14 body answering a 0.15 request) may a consumer read a keyless row as
  `quote: "firm", execute: true`, and only when the row is a **recognised
  legacy route**: its origin and destination are chain-local endpoints of one
  class in the frozen `legacy_route_classes` table of
  `conformance/capability-routes-v2.json`, both chains are in one of
  `legacy_networks` (mainnet or testnet; a deploy serves one), the symbol
  relation and modes match, and `stealth` appears only on a row whose
  destination is in `legacy_stealth_destinations` (EVM chains: the 0.14
  producer never pays stealth on Tron, Canton or zk.money). A class is the
  superset of what a 0.14 deploy could emit, not a statement that a pair is
  eligible: only the producer's own document asserts eligibility, so a class
  admits a row only as an implicit reading of a row the producer served. The table is frozen from the 0.14 producer (Riddler
  `5c6becd6a`): only chains Xochi serves, only symbols deployed on that chain,
  origins with a pull path and destinations with a fill path (USDC_E is
  origin-only). Its classes: same-symbol inventory (not DAI); DAI into Ethereum
  DAI; cross-token pairs, never into WETH or ETH; public zk.money DAI from
  mainnet EVM origins and Tron USDT; shielded zk.money DAI from EVM USDC;
  Canton CC from EVM origins on the same network. An expanded row in a 0.14
  document is discarded, and a body with any other or no `spec_version` yields
  no routes.
- New corridors are never legacy, whatever document they appear in: inventory
  ETH, cross-token WETH, long-tail origins, BTC, SOL and Solana USDC. None of
  their chains or symbols is in a legacy class, so a stripped new-corridor row
  matches nothing.
- A 0.14 body answering a 0.15 request makes every expanded route unavailable;
  a consumer MUST NOT read its rows as new corridors.

**Absence means unavailable**: a pair that is not listed, or was discarded, is
not quoted and not delegated.

**Delegated execution** (a mandate, an agent, a resumed session) requires the
exact row, matched on origin `(chain_id, asset_id)`, destination `(kind,
chain_id, asset_id)` and a mode in `privacy_modes`; `quote == "firm"` and
`execute == true`, explicit for every new corridor (legacy-implied only for a
recognised legacy route in a 0.14 document); and a firm quote that passes §3.6.

**Endpoints.** Every chain a row names is in `chains[]` and every asset is in
`tokens[]`: `tokens[].addresses[chain_id]` is a non-empty string, and on a
0.15 row equals its `asset_id` (§3.3 comparison). The origin always resolves
against its own chain, whatever additive keys it carries; only a destination
may be the chainless `zk_money` kind, which resolves when its symbol is in
`tokens[]`. A consumer MUST discard a row (0.14 or 0.15)
whose chain or asset does not resolve, atomically, keeping the rest; it never
guesses an address or a chain. A chain's native asset is a `tokens[]` row with
`native: true` whose address is EIP-7528 on EVM and `"native"` elsewhere.

**Long-tail privacy modes (0.18).** A `liquidate_then_pay` row's
`privacy_modes` is drawn from `["public", "stealth", "shielded"]`, filtered by
the deploy: `stealth` only when the deploy offers stealth, has private
settlement enabled for long-tail origins and the destination is in
`stealth_chains`; `shielded` only under the same conditions and once shielded
settlement is live (§5.1, §6). A deploy with long-tail private settlement off
serves `["public"]`. A consumer reads the list as served, like any row's, and
discards nothing for a private mode on a long-tail row. A consumer built for
0.15 to 0.17 discards such a row (the old public-only rule), so it sees the
long-tail pair as unavailable rather than misreading it.

**Long-tail sellers.** A 0.15 document MAY carry `long_tail_sellers`,
`{ "<chain_id>": [{ "seller", "valid_from", "valid_until" }] }`: discovery for
the §2.3 seller pin, never the pin itself.

Vectors: `conformance/capability-routes-v2.json` (the 0.14 and 0.15 documents of
one deploy, the frozen legacy classes, discard, strip, mis-served and lookup
cases). V1 tests full selectable endpoints, a row together with assets that
resolve in its document's `chains[]` and `tokens[]`: its `composition` field
states how a partial case document merges over the base endpoints of its
version. `conformance/capability-routes.json` stays the 0.14 document,
unchanged. Each case marks every row's network class (`row_networks`: testnet
when any chain it names is a testnet chain) and carries two expectations:
`expected.routes`, what a consumer accepts from the producer's document, and
`expected.mainnet_picker.routes`, the mainnet rows among them that a
mainnet-only picker offers.

---

## 7. Solver protocol — see the Solver RFC

The maker-side protocol (discovery feed, **sealed-bid best-output RFQ**,
exclusive window + reserve bid, fill proof, reputation, bonded registration,
bonds/slashing) is specified in [`SOLVER-RFC.md`](SOLVER-RFC.md). It is an
additive `/solver/*` surface that does not affect §2–§6. The auction is a
sealed-bid RFQ (the dark-pool / OTC mechanism); the trust-minimized endgame is a
committed-bid or frequent-batch auction, **not** on-chain Dutch decay. The
rationale is in the RFC §2.3–§2.4. *(The discovery, bid and fill-intake surface
is served behind `SOLVER_RFQ_ENABLED`, default off; awarding a third-party
solver stays `[RESERVED]` on the escrow. Per-section status is in the RFC's
legend.)*

---

## 8. Conformance

### 8.1 Signature vectors (`conformance/`)

Each vector: `name`, `protocol` (`erc3009 | permit2 | xochi | stealth | userop`),
inputs (`private_key`, `eip712`/`quote`, ephemeral pubkey, …), and `expected`
(`signer`, `digest`, `signature`, `signed_object`). The full JSON Schema is
versioned with the SPEC (`conformance/schema.json`). *(`stealth` and `userop`
protocol classes to be promoted into the shared file at M1.)*

### 8.2 Fee vectors (`fee/`)

Each vector: `name`, `input` (the §4.4 parameters: `trust_score`/`tier`,
`asset_class`, `input_amount`, `attestations`, `acp_origin`, impact inputs), and
`expected` (the deterministic core of a `fee_breakdown`; §4.5). A compliant fee
implementation MUST reproduce every `expected` exactly. Schema:
`fee/schema.json`; canonical schedule: `fee/schedule.json`.

### 8.3 Compliance

A compliant **signer** MUST reproduce `digest`, `signature`, and `signed_object`
byte-for-byte for every §8.1 vector, and recover to `expected.signer`. Runner
contract: `sign(protocol, inputs) → {digest, signature, signed_object}`. A
compliant **fee implementation** MUST reproduce every §8.2 vector's `expected`
core. A green run over both == "Riddler Compliant @ SPEC vX.Y". ERC-8262
provider-protocol conformance is separate, with its own vectors (§10.8).

### 8.4 Levels

- **Signer**: reproduces §2 byte-for-byte (the signature vectors).
- **Taker**: Signer + §4 fee reproduction + the §3 quote/execute/status/claim
  flow.
- **Solver**: the §7 maker protocol. *(Reserved.)*
- **ERC-8262 provider / consumer**: the §10 documents and evaluation, held to
  `erc8262/vectors.json` (§10.8); independent of the levels above.

### 8.5 Route contract vectors (0.15)

`conformance/capability-routes-v2.json` (§6.1), `quote-guarantee.json` (§3.6),
`mandate-binding.json` (§3.7), `asset-ids.json` (§3.3), `route-cost.json`
(§4.7), `long-tail-seller.json` (§2.3) and `http-cases.json` (H1-H8 plus
H1b and H1c, §3.3, §3.5 and §3.8), each
with its `.schema.json`. Each case carries its input and the expected verdict,
reason or number; a compliant consumer reproduces every one. The reference
runner is `packages/spec/test/route-contract.test.ts`.

---

## 9. Versioning & deprecation policy

See §0.1. Server dual-serves SPEC major N and N-1
during migrations; deprecations announced one MINOR before removal, enforced no
sooner than one MAJOR later.

---

## 10. ERC-8262 provider protocol

How an independent compliance-data provider publishes what an ERC-8262
consumer (the Xochi Worker, or any other) needs in order to rely on its
evidence. The protocol carries identifiers and bindings only and signs nothing
itself: the consumer's allowlist binds each trust domain to its attestor, the
ERC-8262 Oracle on the evidence's deployment is the authority on keys and
roots, and every rule below that names it is an Oracle read. Provider signing
(`@xochi/provider`), proof generation (`@xochi/sdk`) and how a consumer learns
an `evidenceId` (its own callback route) are out of scope.

**Acceptance authorizes nothing.** Neither document is signed, so §10.5
acceptance and §10.6 quorum are preconditions only. A consumer MUST NOT grant
anything on them (points, tiers, venue access, a satisfied quorum) until the
ERC-8262 proof each evidence feeds has verified on the Oracle of the evidence's
deployment **and** that proof is the one the Oracle verified, matches the
evidence, proves the consumer's statement and is live (§10.5 steps 30-31):
any verified proof for the same wallet is not enough. Shadow-mode logging is
not a grant.

`protocolVersion` (currently `1`) versions this section independently and
equals the `/v{n}/` path segment; a consumer MUST refuse a version it does not
implement (the schemas pin it, so such a document is a fetch failure, §10.4).
Artifacts: `erc8262/provider-discovery.schema.json`,
`erc8262/provider-evidence.schema.json`, `erc8262/vectors.json` (+
`vectors.schema.json`), all generated by
[`erc8262/generate.ts`](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/erc8262/generate.ts)
(`npm run generate:erc8262`; the generator is not in the package). Field-level
rules live in the schema `description`s; protocol constants in `vectors.json`
`limits`; this section states the protocol.

### 10.1 Identifiers

| Identifier | Meaning | Form |
|---|---|---|
| `sourceId` | The commercial evidence source: the vendor whose check produced the claim (`sumsub`, `human-tech`) | lowercase slug |
| `claimType` | The claim (`kyc.individual`, `personhood.unique`) | `<namespace>.<name>` |
| `policyId` | The provider's verification policy for the claim (e.g. a KYC level). Immutable per id; a changed check is a new id | lowercase path-like |
| `trustDomainId` | The independently controlled signing domain: the DNS host serving the documents below | lowercase DNS name, 2+ labels, last label starting with a letter (never an IP literal) |
| `attestorProviderId` | The ERC-8262 Oracle `providerId` that attests for the trust domain on one deployment | canonical decimal string, 1 to 2^256 - 1 |

**The consumer's allowlist is the binding.** Nothing on-chain ties a host to a
`providerId`, and a discovery document's `attestorProviderId` is self-asserted:
any host can name a registered attestor and copy its public root or signer
hash. A consumer therefore keeps, per Oracle deployment (`chainId`,
`oracleAddress`), an allowlist of the trust domains it relies on, each pinned
to the `attestorProviderId` it onboarded that trust domain as. It never fetches
from, and refuses evidence of, a trust domain outside the list (§10.5 step 1),
and accepts an attestor only when it equals the pin (step 14). A pin is
one-to-one in the trust-domain direction; several hosts of one operator MAY be
pinned to one attestor, and count once (§10.6). Pinning a host to an attestor
its discovery document names lets that host's key revocations reach every
trust domain pinned to that attestor (§10.7 Revocation), so a consumer pins a
host only to an attestor that host's operator controls. A discovery document
lists each deployment at most once. **Quorum counts attestors, never sources**.

Hosts compare as exact ASCII: the allowlist entry, the host of each fetched
URL (its WHATWG serialization) and `trustDomainId` must be the same string.
The schema admits no uppercase, IP literal, trailing dot or port. It cannot
check punycode: a label the WHATWG URL parser rejects or rewrites (for
example `xn--a.com`) makes the host unfetchable, so its evidence is only ever
a fetch failure (§10.4). A provider MUST use a `trustDomainId` that
round-trips through
the URL parser (UTS-46) unchanged.

Every schema `pattern` follows ECMA-262 regular expressions: `^` and `$`
anchor the whole string and `$` does not match before a trailing line
terminator. An implementation in another dialect matches the whole value
(`re.fullmatch`, `\A…\z`); a value ending in a newline fails.

A provider never sends points, categories, tiers or the consumer's scoring
policy version: the consumer derives them from `(sourceId, claimType)` under its
own versioned policy. Neither document carries PII, documents, biometrics,
applicant identifiers or provider payloads.

### 10.2 Native and gateway

A **native** trust domain is one source holding its own keys (`mode:
"native"`, exactly one entry in `sources`). A **gateway** re-signs one or more
vendor sources under its own key set (`mode: "gateway"`): every source behind it
shares the gateway's single trust domain and attestor, so two vendors behind one
gateway are one quorum member. The same `sourceId` may appear natively and behind
a gateway; those are two trust domains.

### 10.3 Discovery

`GET https://{trustDomainId}/.well-known/erc8262-provider.json` returns the
discovery document (`provider-discovery.schema.json`): `trustDomainId`, `mode`,
`operator`, `deployments[]` (`chainId`, `oracleAddress`, `attestorProviderId`),
`keys[]`, `sources[]` (`sourceId`, `claims[]` of `claimType`, `policyId`,
`proofType` 4/7/8/9), `revocationCheckSeconds` and `updatedAt`.

A document is authoritative only when fetched from the host its
`trustDomainId` names (§10.4 fetch contract). Discovery is **never a pin**: the
allowlist pins the attestor, and the consumer confirms each key and root it
relies on against the Oracle (§10.5 steps 21-23). `(chainId, oracleAddress)`,
`keyId` and `sourceId` are each unique within a document (`keyId` compares
exactly, case-sensitive), and each list holds at most 32 entries (claims per
source likewise). Every timestamp in either document is Unix seconds in
[0, 2^32 - 1]. `updatedAt` never decreases; a consumer refuses a document older
than one it has recorded for the trust domain, and one whose `updatedAt` is
more than 60 s ahead of its clock (§10.5 steps 11-12).

A consumer **records** a discovery document (its `updatedAt`, and the `keyId`
and key material of every key carrying `revokedAt`, §10.7 Revocation) only
when it passes the discovery steps of §10.5, evaluated on their own rather
than in the first-failure order: from an allowlisted host (1), a `200` whose
body validates (6), naming the host it came from (the discovery half of 8),
no duplicate (10), not ahead of the clock (11), not stale (12). The
evidence's outcome does not matter (an evaluation refused at any other step,
before or after these, still records a discovery document that passes them);
a document failing any of them is never recorded. It records the revoked
keys under the `attestorProviderId` it pins the trust domain to on its
deployment when it records them only if the document's own entry for that
deployment names that attestor (the discovery half of step 14); otherwise
under no attestor, so they apply to that trust domain alone, and a host
pinned to an attestor its document disputes (a mis-pin, a wrong allowlist
edit) never revokes that attestor's material for anyone else (each record
keyed as §10.7 Revocation states). The converse does not hold:
an evidence revocation (a `410` or a revoked body, §10.4) is recorded without
a usable discovery document, since recording it can only revoke.

### 10.4 Evidence

`GET https://{trustDomainId}/v1/erc8262/evidence/{evidenceId}` returns one
evidence document (`provider-evidence.schema.json`): `evidenceId`, `status`
(`active` | `revoked`, plus `revokedAt` iff revoked), `subject` (the wallet),
`sourceId`, `claimType`, `policyId`, `trustDomainId`, `deployment`, `keyId`,
`issuedAt`, `expiresAt` (exclusive, at most 365 days after `issuedAt`) and
`artifact` (`proofType` 4 with `credentialType` and `credentialRoot`, or
`proofType` 7/8/9).

The `evidenceId` is an unguessable capability (at least 128 bits); the endpoint
does not list or search. Fetching from the trust domain's own host is the
authentication: a provider callback or push only announces an `evidenceId`, and
the consumer fetches it from the same host it fetched discovery from. A
consumer keys everything it observes by (`trustDomainId`, `evidenceId`). An
`evidenceId` links a wallet to a source and a policy, so it is a bearer
secret: neither side logs one in full (at most an 8-character prefix), and
neither puts one in a URL a browser loads, so it never travels as a referrer.

**Building the URL.** An announced `evidenceId` is untrusted input. A consumer
MUST check it against the schema's `evidenceId` rule (`^[A-Za-z0-9_-]+$`, 22 to
128 characters; `limits.minEvidenceIdLength` / `maxEvidenceIdLength`) before
using it, and refuses one that fails without fetching (§10.5 step 2). The URL
is then exactly `"https://" + trustDomainId + "/v1/erc8262/evidence/" +
evidenceId`, by concatenation: the rule admits no `/`, `.`, `%` or other
character a URL parser would normalize, so the request cannot leave the
evidence path. A body whose `evidenceId` is not the requested id, compared
exactly, is refused (step 9).

**Fetch contract.** Both documents are fetched over https, without following
redirects, with a 10 s timeout and a body cap (64 KiB discovery, 8 KiB
evidence). Every evaluation reads documents fetched for it: a consumer never
evaluates a cached copy, and never substitutes one for a failed fetch.
Concurrent evaluations MAY share one in-flight fetch of the same URL (its
response serves every evaluation that started before it completed, and none
after). A held grant's scheduled re-evaluations follow the grant's own jittered
schedule and backoff (§10.7 Held grants), which take precedence over the
host's: a grant's retry fetches when due even while its host backs off. Every
other fetch of a failing host is retried with exponential backoff capped at
the smaller of its `revocationCheckSeconds` and the consumer's deployment
maximum (the smallest, for a host allowlisted on several deployments), so a
recovering provider does not meet a synchronized retry storm.
Outcomes:

- `200` with a body that validates against its schema: evaluate it.
- `410` for an evidence id: **gone**, final. The consumer records
  (`trustDomainId`, `evidenceId`) as revoked once §10.5 steps 1-3 pass (an
  allowlisted host, a valid announced id, fetched from the same host as
  discovery), whatever the discovery fetch returned (step 4 precedes every
  discovery check).
- `200` with a body that validates, carries the announced `evidenceId` exactly
  and has `status: "revoked"`: likewise final and recorded as revoked once
  steps 1-3 pass, whatever the discovery fetch returned (step 5). Only
  `status` and `evidenceId` are read; nothing else in the body is trusted or
  recorded before the discovery checks pass, and the record can only revoke,
  never grant. Either record of an id no grant rests on MAY go unwritten
  under the revocation bound (§10.7); the evaluation is refused all the same.
- `200` with a body that fails its schema, including an unsupported
  `protocolVersion` or an out-of-range timestamp: a **fetch failure**, refused
  at step 6 or 7.
  A revoked body that fails its schema, or that carries another `evidenceId`
  than the announced one, is not recorded: it is refused as
  `discovery_unavailable` while the discovery fetch fails or its body fails
  the discovery schema,
  and otherwise at the first of steps 7-9 it meets: `evidence_unavailable`
  (schema), `trust_domain_mismatch` (a discovery document naming another host,
  or a body naming another trust domain) or `evidence_id_mismatch` (id).
- Anything else (`3xx`, `404`, `5xx`, timeout, TLS failure, over the cap): a
  **fetch failure**.

A fetch failure refuses the evaluation at step 6 or 7 (`discovery_unavailable`,
`evidence_unavailable`) and is never recorded (a held grant is suspended,
§10.7), so a provider outage, misdeploy or schema change degrades users rather
than revoking them. It is a refusal, unlike an evaluation that is
**unavailable** (§10.5, Block pair), which is neither refused nor accepted.

A provider MUST serve a revoked evidence with `status: "revoked"` or `410` at
least until its `expiresAt`, answers `404` only for ids it never issued and
`410` only for ids it did, serves the evidence endpoint with `Cache-Control:
no-store` (a cached active body would delay its revocation), and never
redirects. A consumer cannot check where a `410` came from, so a provider MUST
also make sure nothing in front of its evidence endpoint answers `410` for a
path it did not decide to revoke: a hosting platform that answers `410` on
every path of a removed or retention-expired deployment (Vercel's
`DEPLOYMENT_DELETED`, for example) finally revokes every evidence a consumer
fetches meanwhile, and the only recovery is re-issuing it under new ids.

An active evidence document is recorded under (`trustDomainId`, `evidenceId`)
once it passes steps 1-9 (the requested id, from the trust domain's own host,
naming that trust domain), whatever later steps decide. A revocation (a `410`
or a revoked body, steps 4-5) is keyed by the fetch host, which step 1 matched
to an allowlisted `trustDomainId`, and the announced `evidenceId`, never by the
body's `trustDomainId` or `evidenceId`. It is recorded only once steps 1-3
pass (an allowlisted host, an announced id that passes the id rule, fetched
from the discovery host), and step 5 looks the store up by that same key. A
host therefore revokes only under its own trust domain: a revoked body naming
another trust domain is recorded under the host that served it.

### 10.5 Evaluation

A consumer evaluates one evidence fetch against: the discovery document of its
trust domain; its allowlist; its own deployment (`chainId`, `oracleAddress`);
the wallet it is acting for; the statement it requires the proof to prove; its
clock; its Oracle reads; the announced `evidenceId`; the host and status of both
fetches; its observation store (§10.7); and the Oracle-verified proof the
evidence feeds (its public inputs and the Oracle's record of it). The checks run
in this order and the first failure is the refusal; on an unusable block pair
(below) the Oracle steps are skipped and the others still run in order. An
evaluation ends in one of three outcomes: accepted, refused (with the first
failing step's code), or **unavailable** (below).

**Clocks.** The consumer's, the provider's and the prover's clocks may differ
by up to 60 s (`limits.clockSkewSeconds`), and one rule applies throughout:
where a check compares instants from two different clocks and would refuse
because the later party's instant is ahead, it tolerates 60 s; a check that
ends something (evidence `expiresAt`, a signed-signals key's `notAfter`, the
Oracle attestation's `expiresAt`) never tolerates skew, so skew never delays a
revocation or an expiry (nor does chain finality, or an unusable block pair:
Oracle reads and Block pair, below; what bounds a revocation's reach is
stated there and in §10.9);
instants from one clock compare exactly. So: steps
11 and 28 accept a provider `updatedAt` / `issuedAt` up to 60 s ahead of the
consumer's clock; step 22 stops treating a key as current 60 s before its
`notAfter`; step 31 accepts a proof `timestamp` up to 60 s before `issuedAt`;
the block pair check (below) accepts a latest block dated up to 60 s ahead of
the consumer's clock, and up to `limits.maxBlockAgeSeconds` (120 s) behind it;
steps 20 and 29 and step 31's attestation expiry compare the consumer's clock
exactly; step 19 (`issuedAt` against the key window, both provider instants)
and step 27 compare exactly.

**Oracle reads.** Each evaluation resolves the chain's `finalized` and
`latest` block tags itself and reads every Oracle input (steps 21-23, 30, 31)
at the blocks they resolve to. It never carries an earlier evaluation's reads
over to another block; evaluations that resolve to the same block MAY share
that block's reads (the finalized block moves only with finality, every few
minutes, while a held grant may be re-checked every 60 s). An evaluation that
can grant (a new one, or the re-evaluation of a held grant; a quorum member's
is held to the same rules, §10.6) reads at the
finalized block, which MUST be at or after the block that included the
proof's `submitCompliance`, so its reads agree with each other and with a
proof that cannot be reorganized away. The revocation and denial reads (step
21, step 23, and step 31's `isAttestationRevoked`) are also made at the
latest block, and a refusal at either block refuses: an on-chain revocation
or denial takes effect once included, not once finalized, while acceptance
still rests on finalized reads. Step 22 compares a rotation, not a
revocation, so it reads only at the finalized block: §10.7 Rotation runs
`setCredentialSigner` at the predecessor's `notAfter`, which step 22's 60 s
margin covers, and issues successor evidence only once that call is
finalized. The Oracle itself switches the signer the moment that call is
included, whenever it runs (`ERC8262Oracle.setCredentialSigner`,
`REGISTRAR_ROLE`, also to `address(0)` to stop a provider publishing roots),
so an emergency switch away from a compromised credential signer reaches
step 22 only once finalized (§10.9). What refuses that key's evidence at once
is the provider's `revokedAt` on the key (step 18) and `revokeCredentialRoot`
on its roots (step 23, read at the latest block too).

Every Oracle read, the block pair and the `submitCompliance` transaction read
trust the consumer's RPC endpoint as the consumer trusts its observation
store: the pair check below catches a stuck, lagging or mis-pointed node,
never a dishonest one (an endpoint answering from a fork, or answering
`isProviderDenied` false on the real chain). An instance that grants on real
evidence reads through nodes it operates or trusts that far (§10.9).

**Block pair.** Before its first Oracle read, an evaluation that can grant
checks the pair of blocks it resolved against the consumer's clock at
that moment (a quorum checks its one pair once every member's fetches have
completed, §10.6). The pair is **invalid** when the node's `eth_chainId` is not the
deployment's `chainId` (an Oracle may sit at the same address on another
chain), the finalized block is after the latest one (by number or by
timestamp; equal is not after: a node whose finalized tag is its head, on a
chain with instant finality or an anvil node with fewer than 64 blocks, and
blocks mined within one second, are valid), or the latest block's timestamp
is more than 60 s after the consumer's clock (a mis-parsed or fabricated
head). Otherwise it is **stale** when the latest block's timestamp is more
than `limits.maxBlockAgeSeconds` (120 s) before the consumer's clock: a stuck
node, or a load-balanced RPC answering from a lagging replica, whose
latest-block revocation and denial reads would miss whatever was included
since. 120 s is the 60 s clock skew plus 60 s of head lag (five Ethereum
slots, far more blocks on an L2). The bound is in time, not blocks, so it
holds on every chain, and it reads only the latest block, so the finalized
tag's cadence never trips it: on an OP-stack chain such as Base, op-node
polls L1 for finality every 6 min 24 s by default and `finalized` jumps
several minutes of blocks at a time, while `latest` moves every block. A
node that mines only on demand (an idle anvil) goes stale; a fork that keeps
mining is never stale but is not the chain (§10.9). The latest block's age
is checked once more, against the consumer's clock, immediately before the
evaluation commits a grant or keeps a held one (after its last Oracle and
transaction read; a quorum likewise before its result is acted on,
§10.6): if the pair is stale by then, the evaluation is unavailable
(`blocks_stale`) and commits only what steps 1-20 record. So an on-chain
revocation or denial included in a block dated *t* refuses every evaluation
whose pair is checked after *t* + 120 s by the consumer's clock, and no
grant resting on a pair that predates it is committed or kept after then:
a usable pair's latest block is then dated after *t*, so it is at or after
the including block, since block timestamps never decrease (blocks may share
a timestamp). Until then a node that has not yet seen the block may still
accept, as one that has not yet received it would; what that leaves open,
for new evaluations and held grants, is §10.9.

An invalid or stale pair is **unusable**. The evaluation then makes no Oracle
read: steps 21-23, 30 and 31 are skipped, and every other step (1-20 and
24-29, which read no block) still runs in order and refuses as usual, so an
unusable pair never delays a key revocation (step 18), a key retirement (step
20) or an expiry (step 29, or the attestation `expiresAt` a held grant's
record carries, §10.7 Held grants). If none of them refuses, the evaluation is
**unavailable**, with code `blocks_invalid` or `blocks_stale`: neither
refused nor accepted, it grants nothing and records only what steps 1-20
record (§10.3, §10.4). A held grant's unavailable re-evaluation cannot
complete, so it **suspends** the grant (§10.7 Held grants), however long its
`recheckBy` still runs: an unusable pair never keeps a grant, not even until
its `recheckBy` (§10.9 Unavailable suspends early). Unavailable is not the
refusals `discovery_unavailable` and `evidence_unavailable` (steps 6, 7),
which a fetch failure causes (§10.4).

When either block of a usable pair cannot be read (the proof is not yet
finalized, the node is behind it or fails) or `getHistoricalProof` reverts
`AttestationNotFound`, no Oracle step refuses on it: the evaluation is
unavailable as on an unusable pair (every step that reads no block still
runs and refuses as usual; these causes have no code in the vectors, §10.8),
and a held grant's re-evaluation suspends it. A consumer that cannot read
its observation store does not evaluate at all (§10.7 Observation store): no
step runs, nothing is recorded or granted, and a grant whose record it
cannot read is not exercised. A precondition run (steps 1-29, below) reads
at any one block and skips the pair checks.

| # | Refusal | Refused when |
|---|---|---|
| 1 | `trust_domain_not_allowed` | the discovery host is not in the consumer's allowlist for its deployment |
| 2 | `evidence_id_invalid` | the announced `evidenceId` fails the schema's `evidenceId` rule (never fetched) |
| 3 | `origin_mismatch` | the evidence was not fetched from the discovery host (a push body, a relay, another provider) |
| 4 | `evidence_gone` | the evidence fetch returned `410` (recorded as revoked, whatever the discovery fetch returned) |
| 5 | `evidence_revoked` | a revocation (from a `410` or a revoked body) is recorded for (this host, the announced `evidenceId`); or the evidence fetch returned `200` with a body that validates, whose `evidenceId` is the announced id and whose `status` is `revoked` (recorded as revoked, whatever the discovery fetch returned). Recorded evidence documents are always active: a revoked one is recorded only as a revocation |
| 6 | `discovery_unavailable` | the discovery fetch was not `200`, or its body fails the discovery schema |
| 7 | `evidence_unavailable` | the evidence fetch returned anything else but `200`, or its body fails the evidence schema |
| 8 | `trust_domain_mismatch` | discovery's `trustDomainId` is not the host it came from, or the evidence names another trust domain |
| 9 | `evidence_id_mismatch` | the evidence body's `evidenceId` is not the requested id |
| 10 | `discovery_invalid` | discovery repeats a (`chainId`, `oracleAddress`), `keyId` or `sourceId` |
| 11 | `discovery_from_future` | discovery's `updatedAt` is more than 60 s after the consumer's clock (refused and never recorded) |
| 12 | `discovery_stale` | discovery's `updatedAt` is older than a document recorded for the trust domain (equal is not stale) |
| 13 | `deployment_mismatch` | the evidence's `chainId` or `oracleAddress` is not the consumer's deployment |
| 14 | `attestor_mismatch` | the evidence's `attestorProviderId`, or discovery's for that deployment (absent counts as different), is not the allowlisted attestor |
| 15 | `claim_not_declared` | the source does not declare (`claimType`, `policyId`, `artifact.proofType`) |
| 16 | `key_not_declared` | `keyId` is not in discovery `keys[]` |
| 17 | `key_use_mismatch` | proof type 4 names a key whose `use` is not `credential-root`, or 7/8/9 one not `signed-signals` |
| 18 | `key_revoked` | the key, or any key with the same key material (`credentialSigner` / `signerPubkeyHash`), has `revokedAt` in this document or in one recorded earlier for the trust domain (whatever attestor it was recorded under, or none, and whatever the trust domain is pinned to now); or a key with the same key material has `revokedAt` in a document recorded for another trust domain under the attestor this trust domain is pinned to now on this deployment (never one recorded under no attestor; §10.7 Revocation; retroactive: a compromised key can backdate) |
| 19 | `key_not_valid_at_issuance` | `issuedAt` is outside the key's [`notBefore`, `notAfter`) |
| 20 | `key_retired` | proof type 7/8/9 and the consumer's clock is at or past the key's `notAfter` |
| 21 | `attestor_denied` | the Oracle reports `isProviderDenied(attestorProviderId)` at the finalized or the latest block |
| 22 | `credential_signer_mismatch` | proof type 4, the key is current (no `notAfter`, or the consumer's clock more than 60 s before it), and its `credentialSigner` is not the Oracle's `getCredentialSigner(attestorProviderId)` at the finalized block |
| 23 | `not_registered_on_oracle` | at the finalized or the latest block, type 4: `isValidCredentialRoot(credentialRoot)` is false or `getCredentialRoot(credentialRoot).providerId` is not `attestorProviderId`; 7/8/9: `signerProvider(signerPubkeyHash)` of the key named by `keyId` (not any key of the trust domain) is not `attestorProviderId`, or `isValidConfig` is false for the `config_hash` of the consumer's statement for this evidence's proof type (any other statement, or none, is refused at step 30). The code covers each artifact the Oracle must hold valid, the config included, not only a registration |
| 24 | `subject_mismatch` | `subject` is not the wallet the consumer acts for, both compared as 20-byte addresses in lowercase hex (the schema requires lowercase; the consumer lowercases its own wallet, never applies EIP-55) |
| 25 | `evidence_id_conflict` | a document recorded for this (`trustDomainId`, `evidenceId`) differs in any field other than `status`/`revokedAt` |
| 26 | `invalid_validity_window` | `expiresAt <= issuedAt` |
| 27 | `validity_too_long` | `expiresAt - issuedAt` exceeds 365 days |
| 28 | `not_yet_valid` | `issuedAt` is more than 60 s after the consumer's clock |
| 29 | `expired` | the consumer's clock is at or past `expiresAt` |
| 30 | `proof_mismatch` | the verified proof is not the one the Oracle recorded, does not feed the evidence, or does not prove the consumer's statement: provenance, identity, statement (below) |
| 31 | `proof_stale` | the Oracle attestation is revoked (at the finalized or the latest block) or the consumer's clock is past its `expiresAt`, or the proof's `timestamp` is outside [`issuedAt` - 60 s, `expiresAt`) (below) |

**Steps 30 and 31, the proof binding.** The consumer reads the proof the
evidence feeds from the Oracle of the evidence's deployment: the `publicInputs`
bytes of the `submitCompliance` call that verified it (from the transaction,
never inputs a wallet supplies next to a proof hash), and the Oracle's record of
the verification, `getHistoricalProof(proofHash)` (its `subject`, `proofType`,
`publicInputsHash` and `expiresAt`) and `isAttestationRevoked(proofHash)`. The
inputs are 32-byte words in ERC-8262's order; a word equals a value when it is
that value's 32-byte big-endian encoding (an address or integer zero-padded on
the left, a root or hash as it is). Steps 30-31 read these words:

| Type | Words | Read (index: input) |
|---|---|---|
| 4 | 6 | 0 `provider_id`, 1 `credential_type`, 3 `credential_root`, 4 `current_timestamp` (its timestamp), 5 `submitter` |
| 7 | 9 | 0 `jurisdiction_id`, 2 `config_hash`, 3 `timestamp`, 5 `signer_pubkey_hash`, 8 `submitter` |
| 8 | 12 | 0 `proof_type`, 1 `direction`, 2 `bound_lower`, 3 `bound_upper`, 5 `config_hash`, 7 `timestamp`, 8 `signer_pubkey_hash`, 11 `submitter` |
| 9 | 14 | 0 `jurisdiction_id`, 2 `config_hash`, 3 `timestamp`, 5 `threshold_m`, 6-10 the signer slots (active when nonzero), 13 `submitter` |

Step 30 requires provenance, identity and the statement; step 31 that the proof
is live:

- **Provenance (step 30).** The record's `proofType` is `artifact.proofType`
  and its `subject` is `subject`; the inputs have that type's word count, and
  `keccak256` of their concatenation is the record's `publicInputsHash`
  (`ERC8262Oracle` stores `keccak256(publicInputs)` of the verified call).
  Inputs that fail this were never verified, whatever they say. The outcome
  input (type 4's index 2 `is_valid`, index 4 of the others: `meets_threshold`
  for 7 and 9, `result` for 8) is not read: the Oracle verifies a proof only
  when it is true (it reverts `ProofResultNegative` otherwise), so provenance
  covers it.
- **Identity (step 30).** `submitter` is `subject`; for type 4, `provider_id`
  is `deployment.attestorProviderId` (the pin, step 14), `credential_type` is
  `artifact.credentialType` and `credential_root` is `artifact.credentialRoot`;
  for types 7 and 8, `signer_pubkey_hash` is the signerPubkeyHash of the key
  the evidence names in `keyId` (not any key of the trust domain); for type 9,
  one of the active signer slots (inputs 6-10, the last included) is that
  hash. Step 23 holds that hash registered to the pinned attestor, so a proof
  signed by any other key, of this or any other attestor, or carrying any other
  root, never feeds the evidence. On a real Oracle the word count and the
  `submitter` check follow from provenance (`submitCompliance` requires
  `submitter == msg.sender` and records `msg.sender` as the `subject`), so no
  vector isolates them; a consumer checks them anyway.
- **Statement (step 30).** A signed proof's statement is the wallet's choice
  (the Oracle refuses only trivial risk bounds, so "score < 10000" verifies),
  so the consumer's requirement names the statement and the proof must prove
  it. A statement names the one proof type it is for, and the consumer refuses
  evidence of any other: type 4 evidence when the consumer has a statement at
  all (type 4 has none: its `artifact.credentialType`, held under identity, is
  what it proves), and type 7, 8 or 9 evidence when the consumer has no
  statement or one for another type. For types 7 and 9,
  `jurisdiction_id` is one the requirement accepts and `config_hash` is the
  requirement's; for type 9, `threshold_m` is also at least the requirement's
  minimum. For type 8, `proof_type`, `bound_lower` and `config_hash` are the
  requirement's, and so is the one further word `risk_score_signed` constrains
  in that mode: `direction` for a threshold (`proof_type` 1), `bound_upper`
  for a range (`proof_type` 2). The circuit leaves the other word free (a
  threshold proof's `bound_upper`, a range proof's `direction`; `@xochi/sdk`
  sets it to 0), so a consumer never compares it.
- **Time (step 31).** The proof's `timestamp` lies in [`issuedAt` - 60 s,
  `expiresAt`): a proof made more than 60 s before `issuedAt` (for instance
  under an earlier evidence for the same subject and key, since revoked) does
  not feed it, while one made within the 60 s before a re-issue still does. A
  prover that dates proofs by chain time (the latest block's timestamp) waits
  until chain time is at least `issuedAt` - 60 s before proving, or the proof
  is refused here.
- **Liveness (step 31).** The Oracle attestation is live: `isAttestationRevoked`
  is false and the consumer's clock is at or before the record's `expiresAt`
  (the Oracle's own `block.timestamp <= expiresAt`). `isAttestationRevoked` is
  true for a proof the guardian invalidated (`invalidateAttestation`) and for
  every proof verified by a verifier version since revoked
  (`revokeVerifierVersion`, or `executeVersionRevocation` after its timelock;
  final): that ends every grant resting on the version at once, and the
  remedy is a new proof under the current version, the evidence staying
  valid. A held grant does not outlive the attestation it rests on. A
  revocation read only at the latest block refuses but ends no held grant
  until it is read at the finalized block (§10.7 Held grants): a guardian
  transaction can still be reorganized away.

A consumer MAY run steps 1-29 before a proof exists (to tell the wallet what to
prove); the result is a precondition and grants nothing.

Otherwise the evidence is accepted. Acceptance is a statement about bindings
only; what an accepted claim is worth is the consumer's policy.

### 10.6 Quorum

A multi-provider requirement names one subject, one deployment, one
`claimType`, one `proofType` (e.g. `kyc.individual` fed to proof type 9), the
statement each member's proof must prove (§10.5 step 30) and a `threshold`; the
consumer's policy chooses which `policyId`s it accepts. It counts the
**distinct attestors** among the evidence accepted by §10.5, steps 30-31
included, that matches both the `claimType` and the `proofType`, and is
satisfied when that count is at least `threshold`. Evidence for another claim
or proof type is not evaluated. Every other member is evaluated against one
snapshot of the consumer's state taken when the quorum evaluation starts,
observation store included, and against one finalized and one latest block,
resolved once when it starts, so every member reads the same Oracle state at
both blocks. The pair is checked (§10.5 Block pair) against the
consumer's clock when every member's fetches have completed and before any
Oracle read, so the fetches' time counts toward its age, and its age again
before the quorum's result is acted on. An unusable pair
leaves the whole quorum unavailable, with the pair's code, counting no
member; each member's
evaluation still runs the steps that read no block and records what they
record, as any evaluation does (a `410` met then is recorded all the same;
the vectors pin each member's writes, §10.8). The
revocations any member's evaluation records
(an evidence revocation, §10.4, and the revoked keys of a discovery document
it records, §10.3) then apply to every member before counting, keyed as they
are recorded (a key revocation reaches a member of another trust domain only
when that one is pinned to the attestor it was recorded under, and never
when it was recorded under none, §10.7 Revocation): a member is counted only
if it is still accepted against the snapshot plus those
revocations, so two members never disagree about a key or an evidence one of
them saw revoked (two copies of one host's discovery document, a `410` and an
active body for one id). Applying them can only refuse, and everything the
members' evaluations record is committed after all of them ran, so with one
snapshot and one pair of blocks the result never depends on member order.
Two hosts pinned to one Oracle `providerId` are one member, and so are two
sources behind one gateway. Evidence refused by §10.5, or for another claim or
proof type, never counts. Distinct `sourceId`s never count. A quorum
evaluation grants nothing, yet it and each member's evaluation in it are held
to every rule §10.5 and §10.7 state for an evaluation that can grant: reads
at a finalized block at or after each member proof's `submitCompliance`
block, the block pair, the durable shared store and read-your-writes. A
satisfied quorum authorizes nothing until the proofs verify, and a consumer
holds no grant on a quorum result (§10.9 Quorum results are not held): it
acts on a result for one decision only (a trade, one step of a schedule),
committed before the pair's latest block is `limits.maxBlockAgeSeconds` old
by its clock (the age checked before the result is acted on, above), and
evaluates the quorum again for any later one. A decision that would last
longer (a session, a whole schedule of trades) is a held grant in all but
name, which this version forbids. Nor does a consumer count held §10.7
grants toward a quorum: a member counts only through its evaluation within
the quorum evaluation, which re-evaluates, replaces or ends no held grant
(what it records still binds them, §10.7). The vectors list the counted
attestors in ascending numeric order.

### 10.7 Replay, rotation and revocation

- **Replay.** Evidence binds `subject`, `chainId`, `oracleAddress` and
  `attestorProviderId`, so it serves one wallet on one deployment (§10.5 steps
  13, 14, 24); the on-chain artifacts it feeds bind the same values, and steps
  30-31 hold the proof to them. Fields other than `status`/`revokedAt` are
  immutable per (`trustDomainId`, `evidenceId`): identical re-delivery is
  idempotent and counts once, any other change is refused, and renewal is a
  new `evidenceId`. Evidence lives at most 365 days. A consumer keeps the first
  document it recorded for an id. A provider that served wrong fields under an
  id (a misdeploy) MUST re-issue that evidence under new ids: every consumer
  that recorded the wrong copy refuses the corrected one (`evidence_id_conflict`)
  until the recorded `expiresAt`.
- **Rotation.** Announce first: set the predecessor's `notAfter` at least
  `revocationCheckSeconds` plus the host's cache propagation time ahead, so
  every consumer sees the rotation announced before it happens. When the
  Oracle takes the successor depends on the key's use (below); it drops the
  predecessor at its `notAfter`, never earlier. A key never issues before the
  Oracle holds it. A key is **current** while it has no `notAfter` or the
  consumer's clock is more than 60 s before it (step 22), so a consumer whose
  clock lags the provider's, or that read the announcement late, never
  compares a current key against an Oracle that already holds the successor.
  Key ids and key material are never reused.
  - **Credential-root keys.** The Oracle holds one credential signer per
    attestor, so the successor's `notBefore` is the predecessor's `notAfter`,
    `setCredentialSigner` runs at that instant, and successor evidence is
    issued only once the switch is finalized (step 22 reads the finalized
    block; §10.9). A retired credential-root key's evidence is
    not refused for the retirement. Every type 4 evidence, from a current key
    or a retired one, is acceptable only while the Oracle holds its
    `credentialRoot` valid (step 23), which it does for `CREDENTIAL_ROOT_TTL`
    (48 h) from the root's registration; a root is never re-published, so a
    provider SHOULD set a type 4 evidence's `expiresAt` no later than its
    root's registration plus 48 h.
  - **Signed-signals keys.** The Oracle holds any number of signer hashes, so
    `registerSignerPubkeyHash` the successor first and then publish it with a
    `notBefore` before the predecessor's `notAfter`: in that overlap both keys
    issue, and evidence under the predecessor is re-issued under the successor
    before the predecessor ends. The predecessor still ends at its `notAfter`:
    proof types 7-9 are signed per proof, so its evidence is refused from then
    on (`key_retired`), and `revokeSignerPubkeyHash` removes it from the Oracle
    at that instant.
- **Revocation.** Five levels. Two are recorded and final: an evidence
  (`status: "revoked"` or `410`, monotonic, keyed as §10.4 states) and a key
  (`revokedAt`, retroactive over everything it issued). The consumer records
  a key revocation by `keyId` and key material for the trust domain whose
  document lists it. It applies by `keyId` or material to that trust domain
  whatever attestor the trust domain is pinned to, when it was recorded or
  later (re-pinning a trust domain never forgets its own revocations), even
  if a later document drops the key or lists the material under a new
  `keyId`. It is shared with other trust domains only when the consumer
  recorded it under an attestor: the `attestorProviderId` it pinned the
  recording trust domain to on the deployment when it recorded it, and only
  if that document's own entry for the deployment named that attestor
  (§10.3); otherwise it is recorded under none and never shared. A key
  revocation record is keyed by (`trustDomainId`, the attestor it was
  recorded under or none, `keyId`, key material) and inserted if absent, so a
  record under none never stops one under an attestor: once the pin is
  corrected (or the allowlist catches up with a document naming a new
  attestor), the next recorded document that still lists the key with
  `revokedAt` writes a record under the attestor beside the one under none,
  and from then it is shared. The record under none stays, and both apply to
  their own trust domain (the vectors pin this key: a store keyed without the
  attestor fails the `follows` chain ending in
  `key-revocation-shared-after-pin-corrected`, §10.8). A document that no
  longer lists the revoked key
  cannot re-record it: the revocation then stays with its trust domain until
  the provider lists the key with `revokedAt` again. A shared
  revocation applies by material alone (another host's `keyId` is its own
  name) to every other trust domain the consumer pins to that same attestor on
  the deployment now: whether pinned before or after the recording, and
  whether or not the recording trust domain is still listed or still pinned
  there (an alias host outlives neither its sibling's revocation nor the
  sibling's removal). It never applies to another trust domain pinned to
  another attestor, whose public material any host can list, in a quorum
  included (§10.6). A
  `revokedAt` published by mistake is final too: the recovery is a new key
  (fresh material and `keyId`, registered on the Oracle) and the evidence
  re-issued under it. The three on-chain levels are read at every evaluation
  (§10.5, Oracle reads) and never recorded: revocation of a root or signer
  hash (`revokeCredentialRoot`, `revokeSignerPubkeyHash`, step 23; a revoked
  root never returns, a signer hash can be registered again), invalidation of
  the weight config the consumer's statement names (step 23: the guardian's
  `revokeConfig`, which is permanent, or eviction from the Oracle's 256-entry
  config history by a later `updateProviderConfig`, after which the config can
  be registered again), and denial of the attestor (the Oracle guardian's
  `denyProvider`, read as `isProviderDenied` at step 21, which the Oracle's own
  ATTESTATION check does not apply; `undenyProvider` lifts it). A `410` or a
  revoked body from the allowlisted host is recorded whatever that host's
  discovery fetch returned (§10.4), so a discovery outage never delays an
  evidence revocation. `404` is never revocation.
- **Held grants.** A consumer holds at most one grant per key: the subject
  it was granted to, the discovery host (`trustDomainId`, the host both
  fetches came from: §10.5 step 3) and the announced `evidenceId` it was
  granted on. Its record carries the hash of the proof it rests on (the key
  of `getHistoricalProof`), that proof's attestation `expiresAt`, its
  `recheckBy` and its suspension. A consumer holding a grant re-evaluates it
  (both fetches, every Oracle read afresh, §10.5) against the proof it rests
  on. An evaluation for the key against another proof (a renewal, or an
  older proof announced again) is not its re-evaluation:
  - if it accepts, it **replaces** the grant unless the grant can still be
    exercised (below) and its record's attestation `expiresAt` is no
    earlier than that proof's: in one write the record comes to rest on
    that proof, with its attestation `expiresAt` and a new `recheckBy`
    (below), unsuspended. Between a grant that can be exercised and an
    accepting proof the later attestation wins; a grant that cannot
    (suspended, at or past its `recheckBy`, or past its record's
    attestation `expiresAt`) gives way to any accepting proof, even one
    whose attestation expires sooner (ERC-8262's `updateAttestationTTL`
    lowers the TTL for every later proof, so a newer proof can expire
    almost 30 days before an older one). An accepting evaluation never
    ends a grant: a renewal accepted after the record's attestation
    expired replaces it, a fresh grant on the renewal;
  - if it is refused at step 1, 4, 5, 18, 20 or 29, ends that are the
    evidence's rather than the proof's (below), it **ends** the grant;
  - anything else leaves the grant **untouched**, its `recheckBy` included:
    an acceptance whose attestation expires no later than that of a grant
    still exercised, a refusal at any other step (31 is about that proof; 2
    and 3 about what the announcement supplied), or unavailable. It never
    suspends the grant, so announcing another proof cannot suspend one.

  Every write to a grant's record applies these rules to the record as it
  stands when the write commits (compare-and-set on the record): an
  evaluation whose proof the record no longer rests on, such as the old
  proof's re-evaluation committing after a replacement, is an evaluation
  of another proof. So a subject holds one grant per evidence and
  discovery host however many proofs it submits, and acceptances commute:
  whatever their commit order, the record ends on the proof whose
  attestation expires latest among those accepted and the one it rested
  on, if that one could still be exercised (on a tie, the one it rested on
  or the first to commit). A suspension and an acceptance of another proof
  do not commute: committed first, the suspension lets the acceptance
  replace the grant; committed second, it suspends the grant the
  acceptance left untouched, until the next accepting evaluation of either
  proof. The record's attestation `expiresAt` decreases only when a grant
  that cannot be exercised is replaced, so a record can come to rest again
  on a proof it left; an evaluation of that proof begun before then commits
  as its re-evaluation, racing as two re-evaluations of one proof do
  (§10.9 Lagging replicas). Nor does an evaluation for another wallet touch
  the subject's grant: anyone holding the bearer id can announce it under
  another wallet, which is refused at step 24 and suspends only that wallet's
  grant on it, if one exists. A consumer holds no grant on a quorum result
  (§10.9 Quorum results are not held), and a quorum member's evaluation
  re-evaluates, replaces or ends no held grant.

  Each evaluation that accepts (the one that made the grant, each
  re-evaluation that accepts, and each replacement) records the grant's
  **`recheckBy`**: the consumer's clock then plus the smaller of the
  `revocationCheckSeconds` of the discovery document that evaluation fetched
  and the consumer's own **deployment maximum**, a re-evaluation interval it
  sets per deployment, at least `limits.minRevocationCheckSeconds` (60 s, the
  provider's own floor: a shorter one can run out before its own fetches
  finish) and at most `limits.maxRevocationCheckSeconds`. A grant is
  exercised only while it is not suspended, the consumer's clock is before
  its `recheckBy`, at or before the attestation `expiresAt` its record
  carries and before its evidence's `expiresAt` (the recorded document's:
  a grant rests on a recorded evidence, §10.4), and the store records no
  revocation of that evidence (whichever evaluation recorded it, a quorum
  member's included; the grant's next re-evaluation then ends it at step 5).
  From `recheckBy` on it is suspended until a re-evaluation accepts. So a
  provider cannot lengthen an interval already running (a raised
  `revocationCheckSeconds` applies from the next accepting re-evaluation
  that reads it) nor exceed the consumer's maximum. Each accepting
  re-evaluation or replacement overwrites `recheckBy`, even with an earlier
  instant. A consumer that lowers its maximum clamps every recorded
  `recheckBy` later than its clock plus the new maximum to that instant, a
  store write that needs no fetch, so the lower maximum bounds grants
  already held at once; their re-evaluations then run on their jittered
  schedules, never all at once. On instances sharing a store it clamps once
  no evaluation begun under the older maximum can still commit, since such
  an evaluation's acceptance would write the longer `recheckBy` back. A
  consumer schedules re-evaluations well before `recheckBy`, with random
  jitter (for instance at half the interval), and retries one that fails or
  suspends the grant with random jitter and exponential backoff capped at
  its deployment maximum, so a suspended grant is re-evaluated at least once
  per deployment maximum until it is kept or ends, and an outage does not
  become a synchronized storm against every provider. That schedule and
  backoff are the grant's own and take precedence over the host's fetch
  backoff (§10.4): a retry fetches when due even while its host backs off.
  An unusable pair or an unreadable block is not the provider failing, and
  never backs off the host's fetches.

  What a re-evaluation does to the grant depends only on its outcome, never
  on the grant's state, and touches no other grant, with one exception: a
  grant past the attestation `expiresAt` its record carries, or at or past
  its evidence's `expiresAt`, ends whatever any evaluation decides, its own
  re-evaluation included (an expiry needs no block read, so an unusable pair
  never delays it), except that an accepting evaluation of another proof
  replaces a grant past its attestation `expiresAt` (above). One that
  accepts **keeps** the grant, lifting a suspension. One that is
  unavailable (§10.5) cannot complete and
  **suspends** it, however long its `recheckBy` still runs: an unusable pair
  never keeps a grant, not even until its `recheckBy` (§10.9 Unavailable
  suspends early).
  A refusal at step 1 (the consumer chose to stop relying on the trust
  domain), 4 or 5 (the evidence is revoked), 18 (a key revocation), 20 (a
  signed-signals key past its `notAfter`), 29 (the evidence expired) or 31
  (the attestation is revoked or expired, or the proof lies outside the
  evidence's window) **ends** the grant: each is the consumer's own
  decision, recorded and final, or fixed on-chain or by time. A step-31
  refusal whose only cause is an attestation revocation read at the latest
  block, not yet at the finalized one, suspends instead, and ends the grant
  once a re-evaluation reads it finalized. Steps 2 and 3 end it too, listed
  for completeness: a re-evaluation of the recorded id from the discovery
  host cannot meet them. Every other refusal (a fetch failure at step 6 or 7
  included) **suspends** it: the consumer records none of them, and most
  describe a provider document, an Oracle read or the consumer's own
  requirement that can change back (a misdeploy, a rollback or a lagging
  cache edge, an early `setCredentialSigner`, a lifted denial, an evicted
  config registered again), not the user. A root or config revoked on the
  Oracle (step 23) cannot change back, but reads as one not yet registered,
  so it suspends too and the grant is retried until it ends (§10.9
  Suspended grants that cannot recover). A suspended grant is not
  exercised; it is neither ended nor revoked, and the store records what
  §10.3 and §10.4 record for any evaluation. A new evaluation refused at any
  step is refused.
- **Observation store.** What a consumer records (evidence documents and
  evidence revocations, keyed as §10.4 states; key revocations, as Revocation
  above states; the highest recorded `updatedAt` per trust domain; each held
  grant, keyed as Held grants above states, with the proof hash it rests on,
  its attestation `expiresAt`, its `recheckBy` and its suspension) MUST be
  durable across restarts and shared by every instance that can grant on an
  evaluation or act on a quorum result, so one instance's observation binds
  them all. Evidence documents are kept at least until the latest
  `expiresAt` recorded for that (`trustDomainId`, `evidenceId`); a revocation
  recorded from a `410` or an early revoked body (no trusted `expiresAt`) at
  least 365 days plus 60 s after it was recorded, past which no evidence
  valid at that instant can still be unexpired; key revocations and the
  highest `updatedAt` are never discarded, including when a trust domain
  leaves and re-enters the allowlist, and a held grant's record is kept while
  the grant is. A consumer that cannot read the
  store MUST NOT evaluate (it is unavailable, not empty) and does not
  exercise a grant whose record it cannot read, and a new instance
  starts from the shared store. Writes are atomic and monotonic: the highest
  `updatedAt` is an atomic maximum (never lowered by a concurrent write),
  evidence revocations
  and key revocations are insert-if-absent (key revocations keyed as Revocation
  above states) and never removed before their retention,
  and an evidence document is inserted only if absent (a differing document is
  a conflict and the first stays, never an overwrite). An evaluation that can
  grant, and every evaluation in a quorum (§10.6), reads a store state that
  includes every write committed before it began (read-your-writes across
  instances), so no instance accepts or counts against a state another
  instance has already moved past.
- **Revocation bound.** A consumer records only `evidenceId`s it was itself
  announced, and never bounds, drops or skips the revocation of an id it has
  granted on: those number at most the grants it made within their retention,
  and a recall of many grants at once must not stop new evaluations. The bound
  counts exactly one kind of record: an evidence revocation (from a `410` or a
  revoked body, §10.4) of an id no grant rests on when it is written. Evidence
  documents (each one an evidence the provider issued), discovery records, key
  revocations and held-grant records never count and are never bounded here
  (a subject holds at most one grant per evidence and discovery host, so held
  grants number at most the evidences issued to the consumer's users). A
  consumer MAY bound those revocation records per (trust domain, announcing
  party), at no fewer than `limits.minUngrantedRevocationsPerAnnouncer`. The
  announcing party is whoever made the announcement as the consumer
  authenticated it (a session, an API key, a SIWE signature), never the
  subject wallet it names: anyone can name a wallet, and a `410` names no
  subject, so a bound charged to the subject would let anyone lock that wallet
  out. An integrator that relays many users' announcements under one
  credential is one party unless it attributes each to its end user. The
  trust domain's own callback or push is not charged to any party bound only
  when the consumer authenticates it as the provider's, by a credential it
  set up with that provider when it allowlisted it (a shared secret, mutual
  TLS; §10 leaves the callback route, and so this credential, out of scope).
  A source address, a host header, a claimed sender or anything else a third
  party can send is not that authentication: such a push is unattributed
  (below). An authenticated push carries one id per revocation the provider
  makes for any of its users, which is ordinary traffic, and the consumer
  accepted that volume when it allowlisted the trust domain. Announcements
  the consumer cannot attribute (an unauthenticated callback or push) MAY
  share one per-trust-domain bound, itself no smaller than
  `limits.minUngrantedRevocationsPerAnnouncer`. Reaching a bound never evicts
  a record and never stops an announcement being evaluated: the consumer still
  fetches and evaluates it, so an active evidence is accepted as usual (and a
  grant on it makes its later revocation unbounded), and a `410` or revoked
  body is still refused; only the revocation record for that ungranted id is
  not written. The cost is the protection that record gives: a later
  announcement of the id fetches it again, and only a provider that serves a
  revoked id as active again (against §10.4) is then not refused at step 5.
  Every other party, the subject wallet's own announcements and every held
  grant are untouched. A trust-domain-wide bound on attributed announcements
  is not allowed: one party holding enough of a provider's expired or revoked
  ids (each answers `410`) could fill it and leave every other party's
  revocations unrecorded. 10 000 is far above a wallet's or a session's
  honest use (it announces one id per evidence it is issued, and 10 000 within
  the 365-day retention is about 27 a day, every day) and caps one party at
  about 2 MB per trust domain (200 bytes a record). The total is that times
  the parties the consumer authenticates, plus the unattributed bound and the
  provider's own announcements, per trust domain, so storage is bounded only
  as tightly as authenticating a new party costs. A consumer MAY also cap the
  total per trust domain; over that cap no ungranted revocation is recorded
  for any party (availability is unaffected; only the step-5 protection above
  is lost for those ids), and revocations of granted ids are still recorded.

### 10.8 Conformance

`erc8262/vectors.json` holds the fixtures: every `discovery` and `evidence`
document MUST validate against its schema, every `schemaCases` document MUST
fail it, and a conformant consumer MUST reproduce each `evaluationCases`
outcome (accepted, the §10.5 refusal, or `unavailable` with its code,
`blocks_invalid` or `blocks_stale`, §10.5 Block pair) together with what it
writes, what it does to the grant held on the evidence and when that grant's
next re-evaluation is due, and each `quorumCases` result (`attestors`,
`count`, `satisfied` = `count >= threshold`, counted as §10.6 states,
`unavailable` with its code when the quorum's block pair is unusable, and
what each member's evaluation writes; a quorum case carries no held grant,
§10.9 Quorum results are not held). Both case types encode an outcome
that is not unavailable the same way: `expected` has no `unavailable`
member. Every step is pinned on each kind of unusable pair, invalid and
stale: a case per step that reads no block refusing there as usual, and a
case per Oracle step, refusing at it on a usable pair, unavailable there.
Each of these cases holds an exercised grant on its own evidence whose
`recheckBy` is still ahead (step 2's excepted: its announced id fails the id
rule, so no grant rests on it), so a consumer that keeps a grant on an
unusable pair, even only until its `recheckBy`, fails them. `expected.records`
is what the evaluation writes: the discovery document's `updatedAt` and
revoked keys under the `attestorProviderId` the allowlist pins its trust
domain to if the document names it for the deployment (else `null`, §10.3),
the revocation pair, and the active evidence document. An
insert-if-absent or atomic-maximum write counts even when the store already
holds the value (an identical re-delivery, a conflicting document, a
re-fetched `updatedAt`, a revocation met again); a record is `null` only when
the evaluation writes nothing of that
kind. After a conflict the store keeps the first document; a key revocation
recorded under an attestor is a write even when the store holds the same key
under none (§10.7 Revocation). A quorum case's `expected.records` lists, in
member order, what each member's evaluation writes, the same way (`null`
for a member for another claim or proof type, which is not evaluated).
`expected.heldGrant` is what the evaluation does to the grant the store
holds for the case's subject, discovery host (`context.discoveryFetch.host`)
and announced id (§10.7, Held grants). When that grant rests on
`context.proof` (or none is held: what would happen to a grant on it,
whatever state the grant was in, its `recheckBy` included), it is `kept`
(accepted), `ended`, or `suspended` (a suspending refusal, a step-31
refusal read only at the latest block included, or unavailable). When it
rests on another proof, it is `replaced` (accepted, unless the grant is
still exercised at `context.now`, its `recheckBy` non-null and later and its
record's attestation `expiresAt` not passed, and that `expiresAt` is no
earlier than `context.proof`'s), `ended` (a refusal at step 1, 4, 5, 18, 20
or 29) or `untouched`. Either way a grant at or past its recorded
evidence's `expiresAt` is `ended` whatever the outcome, and one past the
attestation `expiresAt` its record carries is `ended` whatever the outcome
but acceptance on another proof (`replaced`): an accepting evaluation never
ends a grant. `expected.recheckBy` is when the grant's next re-evaluation
is due afterwards (`context.now` plus the
smaller of the discovery document's `revocationCheckSeconds` and
`context.maxRecheckSeconds` when kept or replaced, whatever the store held;
the store's own value when untouched; else `null`). A case's `follows` names
an earlier case: its store (`seenDiscovery`, `seenEvidence`, `seenRevoked`
and `heldGrants`) is exactly the earlier case's store plus what that case
wrote, keyed as §10.7 keys each record, and the grant it touched as it
left it (`recheckBy` set to the earlier `expected.recheckBy`; resting on the
earlier case's proof if replaced; unchanged if untouched; removed if ended;
replay creates no grant and touches no other). A consumer MUST run
each `follows` chain on its own store: the first case from its context,
each later case on the store the earlier ones left. A store that keys or
writes a record otherwise then reaches another outcome or another store: a
key revocation stored without its recording attestor accepts
`key-revocation-shared-after-pin-corrected`; a grant keyed without its
subject fails the chain ending in
`held-grant-of-subject-kept-after-other-wallet`, and one keyed by
`evidenceId` alone that and the chain ending in
`held-grant-of-other-host-kept`; a store that keeps a grant per proof,
re-evaluates the grant on any proof of its evidence, lets an older proof
replace it while it can be exercised or the newest commit replace it, lets
another proof's suspension or step-31 refusal reach it, or leaves it when
another proof meets an evidence
revocation fails the chain from `held-grant-replaced-by-renewed-proof` to
`held-grant-renewed-ended-by-old-proof-gone`; a store that leaves a grant's
record unchanged when it is suspended on an unusable pair fails the chain
from `held-grant-suspended-on-stale-pair` to
`held-grant-lifted-after-other-chain-pair`, at its second and fourth cases;
one that keeps the later of two `recheckBy`s fails the chain ending in
`held-grant-shortened-recheck-carried`; one that compares attestation
expiries alone fails `held-grant-suspended-replaced-by-shorter-proof`, one
that treats a grant as exercised at its `recheckBy` (or whenever it has
one) fails `held-grant-past-recheck-replaced-by-shorter-proof`, and one that
ends a grant past its record's attestation `expiresAt` on an accepted
renewal fails `held-grant-expired-replaced-by-renewed-proof`. An
evaluation names each document as a fixture or as `{ "schemaCase": name }`,
a `200` whose body fails its schema.

Context keys, as the vectors spell them: `context.allowlist` is the
consumer's pin; `context.registry` stands in for the per-attestor Oracle reads
(`denied`, `credentialSigner`, `credentialRoots`, `signerPubkeyHashes`; an
attestor with no entry has nothing registered) and `context.validConfigs` for
`isValidConfig`, both at the finalized block, as is `context.proof`'s
`attestation`; `context.latest` gives the revocation and denial reads at the
latest block where they differ (`registry` for `denied`, `credentialRoots` and
`signerPubkeyHashes`, `validConfigs`, and `attestationRevoked`; `null` when
they are the same); `context.seenDiscovery` names discovery documents in the
observation store, each with the `attestorProviderId` its key revocations were
recorded under (`null`: not shared, §10.3),
`context.seenEvidence` evidence documents there (always active) and
`context.seenRevoked` the pairs recorded as
revoked (§10.5 step 5); `context.statement` is what the consumer requires the
proof to prove, tagged with its `proofType` (`null` for type 4;
`jurisdictionIds` and `configHash` for 7; `riskProofType` and `configHash`
with `direction` and `boundLower` for a threshold or `boundLower` and
`boundUpper` for a range for 8; those of 7 and `minThresholdM` for 9);
`context.announcedEvidenceId` is the
id the consumer was given; `context.discoveryFetch` / `context.evidenceFetch`
give each fetch's `host` and `status` (`null` when no HTTP response arrived; a
non-`200` evidence fetch evaluates no document); `context.proof` is the
verified proof: `proofHash` (the key the Oracle indexes it by; the vectors
ship no proof bytes, so it is a stand-in fixture a runner never
recomputes), `publicInputs`, its words, and `attestation` (`subject`,
`proofType`, `publicInputsHash`, `expiresAt`, `revoked`), the Oracle's record;
`context.blocks` is the block pair the evaluation resolved (the node's
`chainId`, and each tag's `number` and `timestamp`); `context.heldGrants`
lists the held grants in the store, at most one per key: the `subject`,
`trustDomainId` (the discovery host) and `evidenceId` it was granted on;
each with the `proofHash` it rests on, that proof's
`attestationExpiresAt`, and its `recheckBy` (`null` while suspended). The
entry for the case's subject, discovery host and announced id, if any, is
the grant `expected.heldGrant` describes; every other entry is another
grant, which the evaluation never touches; `context.maxRecheckSeconds` is
the consumer's deployment maximum on the re-evaluation interval. A quorum
case's `context`
carries one consumer state for every member, its one `latest` (`registry` and
`validConfigs` only: each member's attestation reads the same at both
blocks) and `blocks`, its `requirement` the
`claimType`, `proofType` and `statement`, and each member adds its own
fetches, announced id and proof: no field has a default.
`limits` carries the constants above. Every address, root and signer hash is
a fixture: no Oracle is deployed. Reference runner:
[`packages/spec/test/erc8262-provider.test.ts`](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/spec/test/erc8262-provider.test.ts).

The suite does not cover: the transport of the fetch contract (redirects,
timeouts, body caps, TLS, jitter and backoff: a fetch is only its host and
status); the store's durability, sharing, atomicity, retention and
read-your-writes, and the commit order of a quorum's writes; when a held
grant is re-evaluated and whether it is exercised at a given instant (the
schedule, its jitter and backoff and the backoff's cap, the clamp a lowered
maximum calls for, the comparison against `recheckBy` and the expiries, and
the store's revocations, except where a replacement turns on them: a case
is one evaluation at its `now`), the commit order of a suspension and an
acceptance of another proof (§10.7 Held grants), and the revocation
bound (the vectors give only the outcome); the instants at which a pair's
age is checked (after a quorum's fetches, again before a commit: a case has
one `now`); how a tag is resolved; an unreadable Oracle
or store, which has no code; the logging and referrer rules; punycode hosts;
how a provider push is authenticated; and the provider's obligations
(§10.4), which a consumer cannot observe.

### 10.9 Residuals

What the rules above leave open. Each is stated rather than closed with
further mechanism; a consumer that cannot accept one narrows its own
configuration (a smaller deployment maximum, its own nodes) instead.

- **Lagging replicas inside the bound.** A usable pair may be 120 s old by
  the consumer's clock, and that clock may run 60 s slow (§10.5 Clocks), so
  a node that has not yet seen an on-chain revocation or denial included at
  *t* may still accept, and commit or keep a grant, until about *t* + 180 s
  by a correct clock: the commit re-checks the pair's age (§10.5 Block
  pair), so the bound runs to that last check, not only to the first. It
  does not run to the store write itself: the check comes immediately
  before the commit, and whatever the write then takes (a contended
  compare-and-set, a slow store) adds to the bound; a consumer that cannot
  accept that conditions the write on a deadline of the latest block's
  timestamp plus 120 s. Such a
  node also lifts a suspension that another instance's fresher read caused
  (`held-grant-lifted-by-accepting-re-evaluation`), and an accepting
  re-evaluation that commits after another instance's suspending one leaves
  the grant kept; the next re-evaluation on a node past the revocation
  refuses again. A held grant meets a revocation only at its next
  re-evaluation, so it can be exercised until its `recheckBy`: up to the
  consumer's deployment maximum after its last accepting re-evaluation,
  which itself may have run inside that window.
- **Chain halts.** The staleness bound cannot tell a stalled node from a
  stalled chain. While the chain produces no block nothing can be revoked,
  yet 120 s into a halt every evaluation is unavailable and every held grant
  re-evaluated is suspended. A suspended grant is retried at least once per
  deployment maximum (§10.7 Held grants), so each comes back within one
  deployment maximum, plus its jitter, of blocks resuming, and a provider's
  `revocationCheckSeconds` never lengthens that; a consumer that cannot
  accept the gap sets a smaller maximum (Base halted block production for
  116 minutes on 25 June 2026).
- **Unavailable suspends early.** A re-evaluation on an unusable pair
  carries no news of a revocation, and the grant it suspends was confirmed
  by its last accepting re-evaluation: a consumer that re-evaluated only at
  `recheckBy` would have exercised it that long anyway. This version
  suspends all the same (fail closed: a node that cannot show a recent head
  may be missing exactly the revocation the re-evaluation looks for). The
  cost is availability, not safety: one lagging replica suspends every grant
  re-evaluated through it until a re-evaluation through a usable node
  accepts, so an early re-evaluation risks a suspension a late one would
  not, but never lengthens a grant's exposure, which ends at the same
  `recheckBy` either way. A consumer that wants fewer such suspensions
  retries through another node.
- **Suspended grants that cannot recover.** A grant suspended at step 23
  because its root or config was revoked on the Oracle stays suspended
  until it ends at its expiries (the attestation's `expiresAt` at the
  latest: 30 days at most under ERC-8262's `updateAttestationTTL` bound)
  or the subject's next accepted proof of that evidence replaces it,
  whenever that proof's attestation expires (§10.7 Held grants: a grant
  that cannot be exercised gives way to any accepting proof), and is
  retried meanwhile at least once per deployment maximum, as often as a
  kept grant is re-evaluated, since one read cannot tell a revoked root or
  config from one not yet registered. A provider that rate-limits those
  retries fails their fetches (step 6 or 7), which suspends only grants
  already unusable but slows every re-evaluation on that host. Held grants
  number at most one per subject, evidence and discovery host (§10.7 Held
  grants), so this load grows with the evidences issued, never with the
  proofs a wallet submits.
- **Same-chainId forks with fresh timestamps.** A fork of the chain that
  keeps mining (`anvil --fork-url` with `--block-time`, a devnet reusing the
  chain id) passes every pair check: the deployment's `chainId`, a fresh
  latest block, ordered tags. Its Oracle state is frozen at the fork block,
  so it misses every revocation and denial included since, and refuses
  every root, key and config registered since. A consumer MUST NOT point an
  instance that grants on real evidence at anything but the deployment's
  chain, through an endpoint it trusts as it trusts its store (§10.5 Oracle
  reads): a third-party or load-balanced RPC answering from a fork or a
  devnet breaks this as surely as a wrong configuration, and could as well
  answer any read falsely on the real chain. Nothing in the pair check
  detects a fork, or a dishonest endpoint.
- **Step 22 lags a rotation by finality.** Step 22 reads only at the
  finalized block, which on an OP-stack chain trails the latest one by
  minutes (about 20 minutes on Base mainnet). Successor credential-root
  evidence therefore waits for `setCredentialSigner` to be finalized
  (§10.7 Rotation); any issued earlier is refused
  `credential_signer_mismatch`, and a held grant on it suspended, until
  then. An emergency switch away from a compromised signer likewise reaches
  step 22 only once finalized; steps 18 and 23 are what refuse that key's
  evidence at once.
- **A finalized tag that answers the head.** A node or proxy that resolves
  `finalized` to its head passes the pair check (equal is valid, §10.5
  Block pair), so a grant made through it rests on reads that can still be
  reorganized. If the proof is reorganized away, the next re-evaluation
  meets `AttestationNotFound` and suspends the grant.
- **Quorum results are not held.** §10.7 Held grants re-evaluates a grant
  resting on one evidence; this version defines no re-evaluation of a grant
  resting on a quorum (which members, whose `revocationCheckSeconds`, what
  one refusing or revoked member does to it). So in protocol version `1`
  (SPEC `0.9.0`) a consumer MUST NOT hold a grant on a quorum result: it
  evaluates the quorum (§10.6) afresh for each decision, acts on it only
  while its pair is usable and only for that decision (§10.6), and never
  counts held grants toward a quorum. The vectors carry no
  held grant on a quorum case. A later version may define quorum grants.

---

## Appendix A — Canonical test vectors

- **Signatures:** `conformance/conformance.json` (vector counts per protocol:
  [README.md](README.md)), schema `conformance/schema.json`.
- **Fees:** `fee/vectors.json` (16 vectors: the tier × asset_class matrix,
  attestation gating, ACP waiver, price impact, per-layer floor truncation),
  schema `fee/schema.json`, schedule `fee/schedule.json`.
- **ERC-8262 provider protocol:** `erc8262/vectors.json` (27 discovery and 50
  evidence fixtures, 25 schema rejections, 322 evaluation and 23 quorum cases;
  §10.8), schemas `erc8262/provider-discovery.schema.json` and
  `erc8262/provider-evidence.schema.json`, set schema `erc8262/vectors.schema.json`.
- **Route contract (0.15):** `conformance/capability-routes-v2.json`,
  `quote-guarantee.json`, `mandate-binding.json`, `asset-ids.json`,
  `route-cost.json`, `long-tail-seller.json`, `http-cases.json` (§8.5).

## Appendix B — Reserved fields

Added as additive MINOR bumps behind capability flags:

- **Escrow envelope:** live behind the §6 capability (§5.2); `proof_receipt`
  (§5.2.3) is still reserved.
- **ZK-attestation fields**, **multi-solver fee attribution (§4).**

## Appendix C — Glossary

Intent, announcement, bid, award, exclusive window, fill proof, reserve bid,
backstop, `SolverRegistration`, `SolverReputation`, `OrderTerms`, `DestOpening`, `OpenAuth`, proof-of-fill
tier (attested / optimistic / verified).
