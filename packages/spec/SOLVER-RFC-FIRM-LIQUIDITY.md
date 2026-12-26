# Solver RFC: firm liquidity (section 13 and Appendix C)

## 13. Firm liquidity: regimes, commitment class, award log  `[PROPOSED]`

Everything in this section is net-new and MUST be built server-side before it
is real (legend, top of file). Nothing here changes a shipped digest: §13.2 is a
SolverBid **v3** with its own vector set. Not every clause is additive for an
existing `@xochi/solver-sdk`, which refuses what it does not parse: SolverBid
v3 (§13.2), the announcement's size bins and the `lost` feed event (§13.6)
change what it signs or parses, so each lands with an `rfcVersion` bump (§12)
under the rollout gate stated in §13.6. §13.1's capability and announcement
fields, §13.2's and §13.3's capability fields, §13.3's decline endpoint and
§13.4's award log are additive (the SDK parses every feed and capability
object with `.passthrough()`). The FX-market measurements each clause rests
on, and where the FX analogy stops applying, are in §13.10; everything else
here is protocol. Work is tracked in xochi-fi/xochi-sdk#31.

The goal is one property, stated so it can be measured: **an awarded bid is
honored**. §5.1 already makes the bid's expiry verifiable (`validUntilMs` is in
the digest) and §5.3 already makes a sent FillAcceptance slashable. What is
missing is the class of commitment a bid makes, the reason an award is declined,
a record from which an honored rate can be computed, and the market regime
against which that rate is bucketed.

Terms used throughout §13, one name per instant (all on the venue clock):

- **Selection** is the venue picking the winning bid after `closesAt` (§5.1);
  `selectionTime` (unix ms) is that instant. Eligibility (§13.2), scoring
  (§13.5) and the regime an outcome is bucketed under (`regimeAtSelection`,
  §13.1) are decided at `selectionTime`. `regimeAtSelection` also governs
  §13.2's path for a declined or abandoned award and its `:backstop` price
  rule; the regime at the decline, at `acceptBy` or at the `:backstop`'s
  issue plays no part.
- An **award** is the venue's issue of the `:winner` FillAuth (§5.2) to the
  selected bid's solver, in an escrowed award (§5.2 `escrow` envelope);
  `awardedAt` (unix ms, comparable with `validUntilMs`) is that instant and
  the award feed event carries that FillAuth. It follows selection by as much
  as the taker's execute plus origin finality, since the FillAuth is issued
  only once the open is final (§5.2). An award without an `escrow` envelope
  (§5.2), such as P0's reserve-sentinel award, carries no FillAuth, so there
  is nothing to accept or decline: §13.3 and §13.4 apply to escrowed awards
  only.
  A shielded-Aztec leg is never announced (§2.2), so until §2.4 re-admits
  private flow its `:winner` FillAuth goes to the venue's own solver with no
  sealed round: that award is not selected or scored (§13.3, §13.5), and
  §13.8 states its outcomes.
- **FillAuth roles** (§5.2, §5.3; ESCROW-RFC §6.1): `:winner` is the
  awardee's; `:reserve` is the venue's reserve solver's when no `:winner` is
  issued on an escrowed panel order (the reserve won the selection, the
  escrow node refused the `:winner`, or §13.3's pending-award cap withheld
  it); `:backstop` is the
  reserve solver's after a `:winner` was issued and then declined, abandoned
  or not filled. All three name the order's one
  `fillId`, and RiddlerFiller lands at most one fill per `fillId`. A
  shielded-Aztec leg's only role is `:winner`: ESCROW-RFC §5.1 issues no
  `:reserve`, `:backstop` or re-award FillAuth for its `fillId`, before or
  after a `:winner`, and when the escrow node refuses its `:winner` or one of
  ESCROW-RFC §5.1's "Exposure stops" withholds it, no FillAuth is issued and
  the order refunds through `refund` at `refundableAt` (§13.8).

### 13.1 Regime, price sources, regime-indexed solver layer

- `GET /solver/capabilities` gains `regime: { state, asOf, pairs? }`, `state ∈
  {calm, elevated, stress, feed_degraded}`, computed by the venue from its own
  **reference sources** for each quoted pair: oracle aggregates and
  multi-venue CEX trade or book aggregates, prices no panel member can move
  cheaply. A single DEX pool, any other price a panel member can move with its
  own trades, and every solver-declared source (below) are never reference
  sources. Realized volatility is the median across a pair's fresh
  reference sources (a stale one is left out, so it never reads as zero
  volatility), so one source cannot push the pair to `elevated` or `stress`.
  `feed_degraded` is set only when at least `k` of the pair's `n` reference
  sources are stale or diverge from the rest, with `k ≥ 2`. A pair with
  `n ≤ k` reference sources (every DEX-only token has `n = 0`) is too thin
  for the detector to tell `k` failing sources from the rest, so it has no
  computed regime: its `pairs` entry reads `thin` (a `pairs` value only,
  never a `state`, so it is told apart from a detected `feed_degraded`) for
  as long as `n ≤ k`, its intents are never announced to the panel, and the
  reserve quotes it alone (§2.1) with the `feed_degraded` solver-layer
  multiplier (below). With no panel bid there is no award, so §13.2's
  `indicative` eligibility and re-auction and §13.3 scoring never apply to
  such a pair, no solver holds an option on it, and §13.9's `feed_degraded`
  figures leave it out. It is announced again once its published source list
  has more than `k` sources. The detector's thresholds, the source list, `n`
  and `k` are published here when built. `pairs`, when present, gives a
  quoted pair's value, one of `{calm, elevated, stress, feed_degraded,
  thin}` (`state`'s four plus `thin`), and overrides `state` for that pair.
- `IntentAnnouncement` gains `regime` (the state at `opensAt`); `Award` gains
  `regimeAtSelection` (the state at `selectionTime`). A solver MAY read them;
  the venue MUST stamp them.
- `SolverCapabilities` gains `priceSources: [{ kind: "oracle" | "cex" | "dex" |
  "internal", id: string, weight: number }]`, weights summing to 1. The venue
  computes, per pair, the fraction of active solver weight on each `id` and
  publishes it (§13.9). Declared sources feed that telemetry only and MUST NOT
  move the regime: `feed_degraded` is set only from the venue's reference
  sources (above), never because a solver-declared source is
  degraded, since a solver that declares a source it controls could otherwise
  degrade it to make its awards non-binding (§13.2).
  A solver whose own declared source is down declines with
  `price_source_down`, which is the solver's reason (§13.3).
- The solver layer of `fee/schedule.json` (`SPEC.md` §4) gains a served
  multiplier per regime: `calm = 1.0`, the others published beside the
  schedule. **Only the solver layer widens**; the venue and routing layers are
  regime-invariant. The multiplier is applied to the reserve bid too, so the
  taker floor widens in step and a third party still wins only by strictly
  beating it (§2.1).

### 13.2 Commitment class (SolverBid v3)

`BidDraft` / `Bid` gain `commitmentClass: "firm" | "indicative"`, signed into the
bid. The v3 type string is

```
SolverBid(bytes32 orderId,string auctionId,string intentId,uint256 output,uint64 validUntilMs,uint64 minExclusiveMs,uint8 commitmentClass)
```

with `firm = 1`, `indicative = 2`, domain version `"3"`, vectors in
`conformance/solver-bid-v3.json` (v2 vectors stay as the pinned history of the
v2 digest). Rules:

- A `firm` bid MUST satisfy `validUntilMs − closesAt ≥ minFirmValidityMs`, a
  venue constant served in capabilities; below it the bid is rejected `422`
  (admissibility, same class as `minOutput`). **Decided 2026-10-17: 15 000 ms.**
  It excludes pure latency quoting (FX non-bank order life is 1.6–3 s) and
  stays inside typical origin-finality budgets, so cross-chain inventory risk
  is priced rather than refused. It is served, not hard-coded, so it can move
  without a wire change. It is the venue-wide floor: capabilities also serve
  `minFirmValidityMsByOrigin: { [originChainId: string]: number }`, each
  value at least that origin's quote TTL plus finality budget (§5.1 sizing
  rule) and never below the floor, because the `:winner` FillAuth is issued
  only once the open is final and never past `validUntilMs`, so a bid below
  its origin's value could never be awarded: it is rejected `422` like one
  below the floor. An origin absent from the map uses the floor.
- A `firm` bid commits to its award when `awardedAt ≤ validUntilMs`, through
  that award's `acceptBy` (§5.3), which may fall after `validUntilMs`; size
  validity knowing that.
- Only `firm` bids are eligible at `selectionTime` in `calm` / `elevated` /
  `stress`. In `feed_degraded` an `indicative` bid is eligible after every
  `firm` bid above the reserve, and an `indicative` award is a `[PROPOSED]`
  **non-binding** award: declining it is never a broken commitment (§13.3).
- The reserve bid is always `firm`.
- **An award declined or abandoned.** `regimeAtSelection` decides the path
  (§13 terms). For an `indicative` award, and for any award selected outside
  `feed_degraded`, the reserve fills under a `:backstop` FillAuth issued at
  once: on the decline, or at `acceptBy` for an abandoned award (§5.3,
  §13.3). The declined or abandoned `:winner` FillAuth can still fill and
  races it; the second fill reverts (§13.3). So an `indicative` award holds
  its exclusive window only until its decline or `acceptBy`, plus the
  `:backstop`'s inclusion, never through a re-auction wait. Within that
  window it is an option by design (non-binding is what `indicative`
  means), eligible only in a transient `feed_degraded` where no `firm` bid
  beats the reserve (§13.1 never announces a pair that would stay
  `feed_degraded`), and a fill under it with no recorded FillAcceptance
  earns no credit (§13.3). A `firm` award selected in
  `feed_degraded` is first re-auctioned **once**, in that regime and against
  the same reserve: the re-auction's floor is the original `firm` reserve,
  never a reserve widened for the retry, so a decline cannot lower what the
  taker gets (§2.1). This amends ESCROW-RFC §6.1's abandonment rule (an
  abandoned `:winner` goes to a `:backstop` for the same `fillId`) for that
  case only. The re-award reuses the order's `fillId` (ESCROW-RFC §9.4
  derives `fillSalt` from `orderId`, so every filler of one order gets the
  same `fillId` and the destination single-shot still binds); it never mints
  a new one, and its FillAuth waits for the declined one to expire (§13.3).
- **The re-auction runs only if it fits.** When such a `firm` award is
  declined, or at `acceptBy` when it is abandoned, the venue adds up the
  declined FillAuth's `deadline`, the destination's finality, one sealed
  round (the original announcement's `closesAt − opensAt`, §4.2), one
  acceptance window (`ESCROW_ACCEPTANCE_WINDOW_SECONDS`, §5.3) and the
  shortest exclusive window the escrow node grants a `:winner`
  (`max(exclusiveWindowSec, fillLatencySec(toChain))`, §5.1). The re-auction
  fits only if that sum is at most the winner-deadline cap (`maxDeadline −
  backstopBudget`, §5.1; ESCROW-RFC §6.1); otherwise the venue skips it and
  issues the `:backstop` at once. If the re-award fails too (declined,
  abandoned, refused by the escrow node or not filled), the `:backstop`
  follows it at once, and in any case no later than that cap. When
  `regimeAtSelection` is `feed_degraded`, a `:backstop` that follows a failed
  award pays the reserve re-quoted at its issue and never less than the
  original `firm` reserve, so neither the wait nor a move in the market
  lowers what the taker gets. The taker is never returned an empty result
  (§2.1 price floor), except on a shielded-Aztec leg, which is never
  re-auctioned or reserve-filled (§13 terms, §13.8). The retry, a skipped
  retry and the reserve fill are stamped in the award log (§13.4) so the
  failure is counted, not hidden.

### 13.3 Decline on the wire; what "broken" means

`POST /solver/awards/:auctionId/decline` carries
`{ fillId, fillAuthDigest, reason, signature }`. `fillAuthDigest` is the
EIP-712 digest of the `:winner` FillAuth being declined under `RiddlerFiller`'s
domain (ESCROW-RFC §9.4; the value a FillAcceptance carries as `fillAuth`).
`reason` is one of the 21 `EscrowRefusal` codes (`escrow-verify.ts`) the
pre-acceptance re-gate (§5.3, §7.1) can raise, each listed by class below,
plus `price_source_down` and `other`; any other value is refused `422` and
changes nothing. The other three codes (`attestation_mismatch`,
`already_claimed`, `not_accepted`) arise only after acceptance or at claim,
when a decline is refused `409` anyway (below).
The venue accepts a decline only from the awardee: the panel-authenticated
`solverId` MUST be the award's, and `signature` MUST recover to the award's
`fillAuth.filler` (the bid signer) over

```
SolverDecline(string auctionId,bytes32 fillId,bytes32 fillAuthDigest,string reason)
```

under the domain `{ name: "RiddlerSolverDecline", version: "1" }`, distinct
from SolverBid's `RiddlerSolver` and FillAcceptance's `RiddlerSolverBond`, so
no signature over one verifies as another; its vector set is generated when it
is built. The domain binds no `chainId` or `verifyingContract`, which suffices
for scoring: `fillAuthDigest` already binds the RiddlerFiller deployment
(`fillAuth.chainId`, `fillAuth.fillerContract`) and the `fillId`, so a decline
replays across venues or environments that share a panel key only if
`auctionId`, `fillId` and `fillAuthDigest` all collide; P2 needs more
(below). Any other decline is refused `403` and changes nothing: a panel
member cannot decline a rival's award. A decline whose `fillAuthDigest` is not
the digest of the FillAuth the venue issued for this award is refused `422`
and changes nothing. A re-award's FillAuth always has a later `deadline` than
the declined one (below), so its digest differs and a decline cannot be
replayed onto a later award of the same `fillId`, even to the same solver.

Acceptance and decline of one award are a single compare-and-set on the
venue's shared order store, on every API node: whichever is recorded first
wins, and the other is refused `409` and changes nothing. An acceptance is
well-formed only if no decline of the award was stored before it; a decline is
well-formed only if no acceptance was stored before it. Either request that
arrived in full at the outermost hop before `acceptBy` participates in the
compare-and-set before abandonment is written, even if verification or the
store completes after `acceptBy`. A request arriving after `acceptBy` is
refused `409`. An accepted award is owed (§5.3) and is never moved to the
reserve, so its only failure outcome is the slashable no-show
below; a refused acceptance is never stored, so the slash attester cannot act
on it (ESCROW-RFC §6.1 `no_fill_acceptance`). A solver MUST post a decline
when its re-gate refuses an award it received, instead of letting `acceptBy`
pass silently; an award abandoned with no decline is still `winner_abandoned`
(§5.3), and the award log records it with `reason: "no_response"`, a value
the venue records and a solver never sends. On a shielded-Aztec leg a decline
is recorded but not scored, and re-awards nothing (§13 terms, §13.8). A
shielded-Aztec award has no sealed round, so the venue mints its `auctionId`
when it issues the `:winner` FillAuth, never reusing an announced auction's,
and the accept (§5.3) and decline endpoints and `SolverDecline` address that
award by it. No announcement or `SolverBid` backs that `auctionId`, so
§5.1.1's index from `auctionId` to the priced announcement has nothing to
hold for it; what a solver other than the venue's own checks a shielded award
against before it signs a FillAcceptance is one of ESCROW-RFC §5.1's
"Shielded admission" preconditions.

**A declined FillAuth stays fillable.** RiddlerFiller fills a `fillId` at most
once and cannot revoke a FillAuth (ESCROW-RFC §4, §9.4), so the decliner can
still fill under its FillAuth until that FillAuth's `deadline`. The venue
therefore issues a re-award to another panel solver (§13.2's `feed_degraded`
re-auction) only once a finalized destination block after that `deadline`
shows `filled(fillId)` false; if it shows a fill, that fill settles the order
and nothing is re-awarded. A `:backstop` FillAuth is issued without that wait
(§13.2; ESCROW-RFC §6.1: at most one fill lands). Whichever fill comes second
reverts, and the slash attester never attests no fill while `filled(fillId)`
is true for any filler, so a solver whose FillAcceptance cannot be honoured
because the `fillId` was already filled is never slashed.
A decline stays scored as a decline even if its own FillAuth later fills.
Residual: a `feed_degraded` re-award waits out the declined FillAuth's
`deadline` plus destination finality, minutes on an L1 destination, so the
taker waits at least that long for the second auction; §13.2's fit test caps
the wait at what still leaves the backstop its budget, and the `:backstop`
fills at once when the re-auction cannot fit.

Five outcomes are kept distinct in the award log (table below). The fill
result (§13.4) is read first. An award the awardee did not decline whose
`fillId` was filled under its own `:winner` FillAuth is **Honored** only when
the venue recorded (stored) a FillAcceptance for it (§5.3). Filled with none
recorded, it scores **Lapsed**: the fill still settles the taker's order and
is never Broken, but a fill the awardee never committed to earns no credit.
So a winner that skips acceptance and fills only when the price moved its
way gains nothing over accepting: those fills earn no credit, and each award
it lets pass unfilled is `no_response` (step 3). An accepted award not
filled by `fillAuth.deadline` is a **Slashable no-show** (§5.3). A declined
award stays scored as a decline even if its own FillAuth later fills
(above). Every other award is judged in three steps, in order:

1. **Binding.** A `firm` award binds when `awardedAt ≤ validUntilMs` (§13.2);
   `awardedAt > validUntilMs` scores Lapsed. The moment the solver declined
   or abandoned plays no part in this step, so waiting out `validUntilMs` cannot
   turn a broken firm commitment into a Lapsed one. An `indicative` award
   never binds (§13.2), and a shielded-Aztec leg's award is never selected
   (§13 terms): declined or abandoned, either is recorded with its reason and
   Unscored.
2. **Delivery.** A venue-side delivery failure (below) scores Lapsed.
3. **Reason.** A decline for a confirmed venue-attributable reason (below)
   scores Lapsed. Any other decline, and no FillAcceptance by `acceptBy`
   (`no_response`), scores Broken.

`minAcceptBudgetMs`, `awardToAcceptAllowanceMs` and `maxPendingAwardsPerToken`
are served in `GET /solver/capabilities`. `minAcceptBudgetMs` (absent means
15 000, and at least that) covers the reference SDK's default
`acceptBudgetSec` (15 s, `escrow-gateway.ts`). `maxPendingAwardsPerToken`
(absent means 1, and at least 1) is the pending-award cap (below).
`awardToAcceptAllowanceMs` covers an awardee's **award latency** plus its
**clock lead**; this section gives it no default or floor, because how it is
sized is open (Appendix C), and the venue scores no award under §13.3 until
that is settled here. The award latency is the time from `deliveredAt` to the
instant the SDK reads its clock for its timing checks
(`accept_window_closed`, `window_closed`, `auth_expired`; **Reasons**
below): the feed read that returns the award, any wait behind other work in
the solver's event loop, the version re-check the SDK runs before acting on
its own award (§12), all of `prepare` before that clock read, and the wait
for and hold of its per-`(destination chainId, token)` accept slot.
`prepare` includes §7.1's "Final before fill" wait (`awaitOpenedFinal`,
`escrow-gateway.ts`): each pass scans for the `Opened` log (`eth_getLogs`
over the last `lookbackBlocks` in `maxLogRange` spans, one after another),
reads the solver's own origin `safe` head (`finalized` where the chain has
none), and pauses `finalityPollMs` until that head covers the `Opened`
block, then reads that block and the lock; every pass repeats the whole
scan. The venue publishes the award once its own node sees the lock final
(§5.2), so the solver's node can still trail it: the **safe lag** is how
long after `deliveredAt` the solver's origin node's `safe` head reaches the
`Opened` block (zero if it already has), and the award latency includes it,
the passes it costs and the pause that ends after it. Which head §5.2's
"final" is read at, and so how long a safe lag runs, is open (Appendix C);
on Base mainnet, in the one sample taken, two healthy providers' `safe`
heads trailed a third's by 47 s to 145 s. The clock lead is how far
the SDK's clock, the later of the local clock and the latest block times of
the order's origin and destination chains (`escrow-gateway.ts` `nowSec`),
runs ahead of the venue clock at that instant; a chain head that leads the
venue clock fails a check earlier than the venue's replay at `checkAtMs`
(**Reasons**).

A lead of the solver's local clock over UTC is the solver's, and an offset
of the venue clock behind UTC is the venue's: each keeps its own clock.
§13.3 counts the allowance from delivery, so the delivery time is the
venue's. §5.1 states the bid-sizing term the allowance enters. Which parts
the allowance is sized from, by whom, and against which measurement of the
safe lag, are open (Appendix C). Test (c) (**Reading while committed**)
gates the SDK against the allowance that settlement fixes; it does not size
the allowance.

The SDK serializes the accept slot (`acceptQueues`), so the wait grows with
the awards one solver holds at once on one destination token. The venue
bounds that: it issues no `:winner` FillAuth to a solver already holding
`maxPendingAwardsPerToken` awards on the order's destination
`(chainId, token)` that are neither accepted nor declined and whose
`acceptBy` has not passed. An award counts from its issue, delivered or not:
the awardee takes a slot for it as soon as it reads it, so an unread award is
one about to compete for the slot. The reserve fills under a `:reserve`
FillAuth instead, as when the escrow node refuses the `:winner` (§13 terms);
it is not an award and is not scored (§13.4 records it; §13.7 serves the
solver its own count). The cap binds escrowed panel awards only. A
shielded-Aztec leg's `:winner` goes to the venue's own solver and is never
scored (§13 terms), so the cap neither counts nor withholds it: withholding
it would leave the order no FillAuth at all until it refunds at
`refundableAt`, since a shielded leg has no `:reserve` (§13 terms). Shielded
concurrency is bounded instead by ESCROW-RFC §5.1's per-corridor in-flight
notional cap ("Exposure stops"); a per-awardee cap on open shielded awards
is open (ESCROW-RFC Appendix C Q3).

A cap above 1 lengthens the wait for the accept slot, which the allowance
must cover; the allowance a given cap needs is open (Appendix C).
`checkAtMs` and `deliveryCutoffMs` use the values served at `awardedAt`, the
ones the venue's acceptance window was booted with; the award log also
records the values served at the auction's `opensAt` (§13.4). So a
default-SDK solver whose award is delivered by `deliveryCutoffMs` (below),
and whose award latency plus clock lead stay inside the allowance, runs all
three checks by `checkAtMs`.

**Acceptance-window floor.** This is the only home of the floor while the
venue scores awards under §13.3 (it then serves the capability fields above);
it replaces §5.3's as-built 20 s floor. The venue refuses to boot unless its
acceptance window (`ESCROW_ACCEPTANCE_WINDOW_SECONDS`, §5.3) satisfies
`window × 1000 ≥ minAcceptBudgetMs + awardToAcceptAllowanceMs +
deliverySlackMs + 1000`. `deliverySlackMs` (served beside them, above zero;
absent means 4 000) is the venue's own bound from issuing the `:winner`
FillAuth to appending its award. The 1 000 covers `acceptBy`'s whole
seconds: `acceptBy × 1000` can fall up to 999 ms short of `awardedAt` plus
the window. So `deliveryCutoffMs` never falls before an award can be
appended. The window this needs moves with the allowance and is open with it
(Appendix C): §5.3's 30 s default leaves room for an allowance of at most
10 000 at the default `deliverySlackMs`. The venue also refuses to boot when
`longPollHoldMs` breaks its bound (**Delivery** below).
`minAcceptBudgetMs` is its own floor: it is unrelated to
`minFirmValidityMs`'s 15 000 ms (§13.2), and either moves without the other.
A solver that configures a larger `acceptBudgetSec` or `fillInclusionSec`, or
whose award latency exceeds the allowance, owns the declines it causes.

**Delivery.** It is decided from the venue's feed log (below), never by when
the solver chose to read. `deliveredAt` (unix ms) is when the award was first
appended to the awardee's feed; from then the award is the awardee's to read,
and it stays readable until `acceptBy`: the retention ring (§4.1) never drops
it before then, or the venue keeps awards in a per-awardee queue outside the
ring, so no read counts an award in `dropped`. `deliveryCutoffMs = acceptBy ×
1000 − minAcceptBudgetMs − awardToAcceptAllowanceMs` (`acceptBy` is unix
seconds). A **read** is one long-poll request (§4.1), or one SSE connection
(§4.1, `[PROPOSED]`) for as long as it stays open. A read is **well-formed**
for an award when it is authenticated as the awardee and its cursor (for SSE,
the cursor it resumed from) is one the feed log issued to the awardee, at a
position before the award's. A read **returned** the award when the venue
wrote the award's event in its response or onto its stream, whether or not
the client was still there: on either transport, a write the venue's
outermost hop made counts even if the client went away or its own flow
control (a stalled receive window) holds the bytes back. Written, ended and
closed are judged at the venue's outermost hop (the load balancer, edge or
CDN that faces the solver), from that hop's own record: a response the API
node wrote after that hop had ended the connection (an idle timeout, a
drain, its own error) did not return the award, a connection that hop ended
is one the venue ended, and a read the client closed or reset before that
hop wrote an answer is the solver's, on either transport. `longPollHoldMs`
(§4.1's hold, served in `GET /solver/capabilities`; absent means 15 000)
MUST be at least 1 000, so an idle feed answers at most one empty read per
second instead of spinning the client hot (§4.1), and at most
`minAcceptBudgetMs`, so a read a stalled node holds ends, and the solver
re-reads, within one accept budget. It MUST also sit below the idle timeout
of every venue-side hop, which a solver observes as a parked read with
nothing new answered with an empty page at `longPollHoldMs`, never ended by
a hop; on SSE the venue MUST write to an idle stream more often than that
timeout. The venue refuses to boot otherwise. An acceptance is
**well-formed** when it is authenticated as the awardee, its signature
verifies against the stored `:winner` FillAuth as §5.3 requires, it
**arrives in full** before `acceptBy` (the outermost hop received its whole
body by then, from that hop's own record), and no decline of the award was
stored before it. The venue MUST forward, verify and store a well-formed
acceptance once its body has arrived there, whether or not the client is
still connected: a client close or reset after that cancels neither the
forward nor the store, so no hop may cancel an acceptance upstream on a
client abort. A decline is **well-formed** on the same terms: authenticated
as the awardee, a `SolverDecline` the venue would record (above: the
awardee's signature, the issued FillAuth's `fillAuthDigest`), arrived in full
before `acceptBy`, and no acceptance of the award stored before it; the venue
forwards and stores it the same way. Abandonment at `acceptBy` waits for every
acceptance or decline whose full-body arrival was recorded before that instant
to finish verification and the shared compare-and-set.
The venue-side delivery failures, and the only ones, are:

- the append was never made, or was made after `deliveryCutoffMs`;
- a well-formed read open at any instant between `deliveredAt` and
  `deliveryCutoffMs` (a long poll parked before `deliveredAt` included) was
  answered with a 5xx or `reset`, or refused by a venue limit, except as
  **Limits** (below) makes it the solver's; was still held open by the
  outermost hop, unanswered, past its arrival plus `longPollHoldMs`,
  whenever that falls;
  or was answered after `deliveredAt` with a page that does not include the
  award, unless the page is full and ends before the award's position. On
  SSE, a well-formed connection open in that interval that the venue ended,
  or whose writes the venue stopped, with the award unwritten. A read or SSE
  connection the client closed or reset first is the solver's (above);
- a well-formed acceptance or decline was not stored, whatever the venue
  answered or whether the client was still there, unless **Limits** (below)
  makes the refusal the solver's; one whose body the client
  cut off before the outermost hop received it in full was never received
  and is the solver's (it may re-POST before `acceptBy`);
- the feed log's record for the award or for an acceptance or decline is
  missing or incomplete (below).

A read refused for its own content (a malformed or foreign cursor, bad
credentials) is not a delivery failure, nor is a bounded page that ends
before the award's position (§4.1: a solver behind the head catches up one
page per read). Any read that returned the award at or before
`deliveryCutoffMs` rules out the second case, whatever other reads in the
window were answered.

**Limits.** A refusal or reset made by a venue limit is attributed by its
cause, never by its status. The venue serves its per-solver limits as
`solverRequestLimit: { windowMs, maxRequests, maxOpenReads }` (absent means
the venue limits no solver): every `/solver/*` request authenticated as the
solver, well-formed or not, counts against `maxRequests` within any
`windowMs`, except a well-formed held-award response (below), and its feed
reads open at once (long polls and SSE connections) against `maxOpenReads`.
`maxOpenReads` is at least 1, `maxRequests` at least
`2 × ⌈windowMs / 1000⌉`, and `windowMs` at most `minAcceptBudgetMs`. A
request that a served limit refused or reset while the solver's own requests
were over that limit is the solver's, whatever the status (a `429`, a
limiter's `503`, a reset at a connection cap): the feed log's limit record
(below) is the evidence, never the status. The venue MUST answer such a
refusal `429` with `Retry-After` where it answers at all, so the client
knows to back off; answering otherwise breaks that duty but moves no
attribution. That `Retry-After` is at most `⌈windowMs / 1000⌉` seconds and,
for `maxRequests`, no later than the instant the solver's count falls back
under it if the solver sends nothing more. Every other refusal or reset is
the venue's, whatever the status, a `429` included: one made while the
solver was inside every served limit, one made by a limit keyed on anything
but the solver's identity (an IP, a pool the solver shares), one of a
held-award response, and one from load, capacity or a node fault. So an
awardee that spends its own budget and then reads gets no venue-side failure
for it, and a venue cannot refuse an awardee inside its limits to make a
delivery failure the solver's.

A **held-award response** is a well-formed acceptance or decline POST (§5.3,
§13.3) for an award the solver holds (issued to it, `acceptBy` not passed), up
to 4 per award; malformed, foreign or signature-invalid POSTs always count
like any other request. The exemption counter is shared and atomic across all
API nodes. A fifth and later well-formed POST for the same award also counts.
Exempt held-award responses neither count against `maxRequests` nor are
refused or reset by a served limit.

The exemption guarantees that an award response can be sent; it does not
guarantee that an over-limit solver can read the award soon enough to retain
its acceptance budget. The relationship among `windowMs`, `Retry-After`, the
settled award-to-accept allowance and the SDK's accept budget is Appendix C
question 7. Scoring remains `[PROPOSED]` until that question supplies and the
venue enforces a bound that leaves both the read wait and accept budget before
`acceptBy`. Exempt-response load is bounded by the venue's award issuance rate,
not by `maxPendingAwardsPerToken`, because an accepted award no longer counts
against that pending cap.

The venue refuses to boot when a served `solverRequestLimit` breaks these
bounds. No other request is exempt from a served limit; how bids and feed
reads share `maxRequests`, which reads the venue must always allow a solver
catching up on a busy feed, load a solver generates outside its own
identity's count, and when the outermost hop counts a reset read closed are
open (Appendix C question 7).

**Feed log.** The venue records each cursor it issues to a solver, each
award's append (`deliveredAt`, the award's position) before serving it,
every read by the awardee open between `deliveredAt` and `acceptBy` on
arrival, before answering it (its cursor, the venue's answer, status or none
by the end of the hold, which awards it returned, and the outermost hop's
record of how the read ended, the client's close or reset included), and
every acceptance or decline POST for the award the same way (whether the
outermost hop received its body in full, whether it is well-formed, the
venue's answer, status or none, and whether it was stored). For each
request a venue limit refused or reset, it also records which limit, the
solver's count against it at that instant and whether the count was over
it. The feed log is
shared by every API node and durable across a node crash, a restart and a
blue/green cutover, as the order store the compare-and-set above runs on
is. A missing or incomplete record is the last delivery failure above, so a
lost append, a lost acceptance or decline, or a feed restart never makes an
honest solver Broken.

**Reading while committed.** A solver MUST keep reading its feed, and MUST
accept or decline each award, while any fill or other award of its own is in
flight. The reference `SolverClient.run` (`@xochi/solver-sdk`) does not meet
this: it handles feed events one at a time and awaits each handler before
the next, so an award waits behind every event ahead of it: each
announcement's `quote` and bid submission, an earlier award's whole `fill`
(acceptance, then inclusion) on any token, and its own version re-check
(§12). That wait is award latency, so a second award appended meanwhile can
run its checks past `checkAtMs`, or be read after its `acceptBy`, and score
Broken. §13.3 scoring therefore MUST NOT leave `[PROPOSED]` until
`@xochi/solver-sdk` (a) reads the feed and starts each award's accept or
decline without waiting behind any other event's handling (an announcement,
or another award's fill on any token), counting whatever version re-check it
runs before acting on the award as award latency, (b) posts the decline its
re-gate requires, (c) pins by a test that each award's timing checks read an
SDK clock no later than `⌊checkAtMs / 1000⌋`, so each passes
`accept_window_closed` at the default `acceptBudgetSec`, with a margin the
test asserts left before `acceptBy`, (d) sizes the reference example's
(`escrow-solver.ts`) `minExclusiveMs` from the served allowance as Appendix C
settles it, and (e) survives a served `solverRequestLimit` (**Limits**): on
a `429` to any `/solver/*` request it waits out the `Retry-After` before its
next request instead of ending `run`, it sends an award's acceptance or
decline whatever its count, and it paces bids and feed reads by the served
limit as Appendix C question 7 settles their share (today
`HttpSolverTransport` throws on a non-2xx answer, so a refused feed read
ends `SolverClient.run`, and nothing in `src/` reads `solverRequestLimit` or
`Retry-After`); and
until (f) every Appendix C question, timing and limits alike, is settled in
this section. Test (c) runs at the cap and allowance that (f) fixes, and at
a safe lag no shorter than the longest the allowance must cover under (f)'s
answer (a lag measured per award included), written into the test, never at
whatever a venue happens to serve, so it gates the SDK and sizes nothing.
The test drives `SolverClient.run` from the feed read: one batch, delivered
at `deliveryCutoffMs`, holds a full feed page's announcements ahead of
cap-many awards for one destination `(chainId, token)` and
an award for another, each `quote` taking a latency the test fixes at no
less than the allowance. It runs the version re-check, `prepare` and the
real accept slot at the SDK's defaults (`lookbackBlocks` 20 000,
`maxLogRange` 2 000, `finalityPollMs` 4 000) against a venue and chains that
answer each venue request in 200 ms, each JSON-RPC read in 200 ms and each
`eth_getLogs` over one `maxLogRange` span in 1 000 ms. Each award's `Opened`
block is above the solver's origin `safe` head at `deliveredAt`, and that
head reaches it that safe lag later, so `prepare` waits on its own
node's finality; the destination head leads the local clock by 1 000 ms.
The test measures the time to each check; it never stubs or caps the event
loop, `prepare` (its log scan and finality wait included) or the slot wait,
so a loop that queues an award behind announcements, a `prepare` that scans
or polls past the allowance, or a slot that serializes more than the
allowance covers, fails it. At these latencies today's `prepare` spends 11 s
on each pass's scan alone (11 sequential `eth_getLogs` over the last 20 000
blocks) and repeats it on every pass until its `safe` head covers the
`Opened` block; whether (c) then needs that scan narrowed or bounded
depends on the allowance (f) fixes. A test that only compares configured
values does not count.

**Reasons.** A decline for a venue-attributable reason scores Lapsed once the
venue confirms the reason from the FillAuth `fillAuthDigest` names, its own
award record, its own canonical deployment registry and chain reads; one it
cannot confirm is scored as a solver reason and counted against the conduct
statement's truthful reasons (§13.7). The 21 codes split as follows:

- **Venue-attributable (11):** `malformed_award`, `wrong_escrow`,
  `order_id_mismatch`, `announcement_mismatch`, `fill_auth_mismatch`,
  `not_final` (an award is issued only once the open is final, §5.2),
  `opened_mismatch`, `lock_not_open`, `already_filled`, `bond_mismatch`,
  `claims_paused`. `wrong_escrow` and `bond_mismatch` are confirmed only when
  the award names a RiddlerEscrow, RiddlerFiller or SolverBond outside the
  venue's canonical deployment registry, never against the set the solver
  says it trusts: a solver that trusts a different set declines for its own
  reason.
- **Timing (3):** each is judged as the SDK runs it, at the SDK's default
  budgets, at `checkAtMs = deliveredAt + awardToAcceptAllowanceMs` with
  `now = ⌊checkAtMs / 1000⌋` (the SDK's clock is whole seconds), never at
  `deliveredAt`. `accept_window_closed` (`now` plus `acceptBudgetSec` 15 s
  past `acceptBy`) never fails there for an award delivered by
  `deliveryCutoffMs`, so it is always the solver's (a later delivery is
  already Lapsed at step 2). `window_closed` is venue-attributable when the
  award fails that check (`fillInclusionSec` 60 s plus `acceptBudgetSec` 15 s
  plus `ATTESTATION_LATENCY_SEC` and `SAFETY_MARGIN_SEC` before
  `refundableAt`, `escrow-verify.ts`). `auth_expired` is venue-attributable
  when the award fails that check (60 s plus 15 s before the FillAuth
  `deadline`) and the bid's `minExclusiveMs` meets §5.1's sizing rule at the
  SDK's defaults with the allowance as its award-to-accept term; with a
  smaller `minExclusiveMs` the solver asked for a window the default budgets
  cannot use, and the decline is its own. Which served allowance that
  threshold reads is open (Appendix C). Each check can
  only start failing as time passes, so a check that fails no later than
  `checkAtMs` on the venue clock also fails at `checkAtMs`. A default-SDK
  solver whose award latency plus clock lead stay inside the allowance
  (above) runs its checks by then, so its `window_closed` and `auth_expired`
  declines replay at `checkAtMs` and are never Broken. A decline the replay
  at `checkAtMs` does not reproduce is the solver's, whatever made its check
  late: its event loop, a slow `prepare` (its log scan, or its wait for an
  origin node's safe lag), or a chain head leading by more than
  the allowance left room for. The reference SDK stays inside the
  allowance only once **Reading while committed** (a) to (c) hold. The venue
  owns a delivery late enough to fail a check at `checkAtMs`, even for a
  solver whose `prepare` was quick.
- **Solver's (7):** `insufficient_inventory`, `insufficient_allowance`,
  `insufficient_claim_gas`, `simulation_failed`, `in_doubt`, `wrong_chain`,
  `not_evm_fillable`. Also the solver's: `accept_window_closed` (Timing,
  above), and the two reasons that are not `EscrowRefusal` codes,
  `price_source_down` (§13.1) and `other`.

| Outcome | Condition | Scored as |
| --- | --- | --- |
| **Honored** | not declined, a FillAcceptance recorded (stored, §5.3), and filled under its own `:winner` FillAuth | counts for the honored rate (`firm` awards, §13.5) |
| **Broken commitment** | binding `firm` award (`awardedAt ≤ validUntilMs`), no venue-side delivery failure, then declined for a reason the venue does not confirm venue-attributable, or no FillAcceptance by `acceptBy` (`no_response`) and no fill under its own `:winner` FillAuth | counts against the honored rate |
| **Lapsed** | `awardedAt > validUntilMs`, a venue-side delivery failure (feed read or acceptance intake), a decline for a confirmed venue-attributable reason, or a fill under its own `:winner` FillAuth with no FillAcceptance recorded | not counted; a venue defect (§5.1 forbids issuing late; delivery, acceptance intake and the award's content are the venue's), except an unaccepted fill, which is the solver's choice and earns no credit |
| **Unscored** | an `indicative` award declined or abandoned (§13.2); a shielded-Aztec leg's award declined or abandoned (§13 terms) | recorded with its reason, never counted |
| **Slashable no-show** | FillAcceptance recorded, no fill by `fillAuth.deadline`; on a shielded-Aztec leg, ESCROW-RFC §6's shielded slash predicate instead | counts against the honored rate (`firm` awards); slashed per §5.3 / ESCROW-RFC §6.1, unchanged; shielded legs: ESCROW-RFC §5.1 fill window and §6 |

Enforcement of a broken commitment starts as **scoring** (§13.5, §13.7).
Extending SolverBond slashing to a `firm` decline inside validity is P2 and
waits on enough award-log history to set a threshold an honest stress-event
inventory miss does not trip. P2 needs a `SolverDecline` domain version that
binds `chainId` and `verifyingContract` (the bond chain and SolverBond), and
acts only on a solver-attributable decline whose `fillAuthDigest` names a
FillAuth the escrow node signed (ESCROW-RFC §6.1).

### 13.4 Award log

The venue persists one record per award (an escrowed award, §13 terms):
`auctionId`, `intentId`, `solverId`, `output`, `validUntilMs`,
`commitmentClass`, `selectionTime`, `regimeAtSelection`, a realized-vol
bucket, `awardedAt`, `deliveredAt`, `acceptBy`, the §13.3 capability values
served at the auction's `opensAt` and those served at `awardedAt`, the
feed-log determination
(§13.3 delivery, acceptance POSTs included), the §13.3 outcome, `reason` and
decline `fillAuthDigest`, whether the §13.2 re-auction ran, was skipped or
does not apply, whether a FillAcceptance was recorded, fill result and the
FillAuth role that filled, `settledAt`. A `:winner` withheld under §13.3's
pending-award cap is not an award and has no outcome; the venue records it
beside the award log (solver, order, destination `(chainId, token)`, the
pending count, and each counted award's issue-to-append delay, or that it
was still unappended). A withhold is **venue-delayed** when a counted award
was still unappended at the withhold, so the awardee could not yet have
read it and taken its slot, or when a counted award's delivery has a §13.3
venue-side delivery failure. This is the raw material for
the honored rate, the §13.7 tiers and the §13.9 telemetry; it is
venue-internal and never served per record.
Settlement latency is `awardedAt → settledAt`, published as p50/p95 by rail and
regime.

### 13.5 Scored selection, tie-break, concentration

Amends §2.1 "best output wins" to **best scored output above the reserve**:

```
score = output × honoredRate(solverId, regime)
```

where `honoredRate` is the solver's trailing honored-award rate in the regime
at `selectionTime`, past awards bucketed by their `regimeAtSelection` (§13.3
definition): over its `firm` awards, Honored ÷ (Honored + Broken commitment +
Slashable no-show) (§13.3 table). Lapsed and Unscored awards, and every
`indicative` award, enter neither side. A solver with no history gets a
published prior.
The reserve floor and `minOutput` admissibility are unchanged, so the §11
auctioneer rule (never settle below the reserve or `minOutput`) still holds; a
scored selection can only pick, among bids that already beat the reserve, one
whose output is not the maximum. The formula and prior are published here; an
opaque score reads as venue discretion.

Tie-break at equal score: reputation (§8) first, then **rotation** among solvers
of equal reputation. Above **60 % award share over a trailing 30-day window**
(decided 2026-10-17; a two-solver panel can settle before it bites, a
three-solver panel cannot stay single-dealer past it), the dominant solver's
score is discounted at equal output until its share falls; the threshold and
the venue's HHI are published (§13.9). The reserve solver is exempt only as
winner-of-last-resort: a reserve win counts in its share.

First-price stays the settle rule. The §2.1 Vickrey option is revisited when
the trailing-30-day **median count of `firm` bids above the reserve per
auction reaches 5** (decided 2026-10-17; measured bids, not registered
solvers: three externals at median plus the reserve gives a second price that
survives one withdrawal). Shading is instrumented (bid vs. next-best) from the
first award-log record so the decision is made on data.

### 13.6 Disclosure: loser feedback, size bins, probing

- **Losers.** A panel member whose bid lost receives a `lost` feed event with its
  rank and `regimeAtSelection`, never the winning `output` (§5.2 stays: awards
  are addressed). Rank + regime is enough to calibrate; the winning price is what
  teaches a non-committed bidder to shade. **Rollout gate:** `lost` lands with
  an `rfcVersion` bump (§12), and the venue MUST NOT emit `lost`, or any new
  feed event type, under the current `rfcVersion`. No opt-in field is needed:
  the version gate is the opt-in. A new event type carries its payload under
  its own key (`lost`), never `announcement` or `award`. History:
  `@xochi/solver-sdk` before xochi-fi/xochi-sdk#47 parsed feed events as a
  closed union and crash-looped on an unknown `type`; since #47 it skips and
  reports an unknown type, advances the cursor, re-checks the venue's
  `rfcVersion` before the next event, and fails closed on a type that carries
  a known payload key or folds to a known type.
- **Size bins.** This is §2.1's D1b. The announcement's `fromAmount` /
  `outputAmount` becomes a bin from a **published fixed-USD ladder** (decided
  2026-10-17; e.g. `<1k, 1–5k, 5–25k, 25–100k, 100–500k, 500k+`, finalized with
  the schedule); the exact amount travels in the award. A bin hides the exact
  size from the panel. It does not restore reserve uncertainty: the
  announcement still carries the exact `minOutput`, which inverts to the
  reserve through the public announce margin (§4.2), so this RFC still claims
  only that the reserve is not disclosed (§2.1). Binning `minOutput` too is the
  alternative, and the interaction with `minOutput` MUST be restated here with
  the final ladder.
- **Probing.** The venue keeps a coarse trailing execute-rate class per taker
  **venue-side only**; it is never announced, since a per-taker class in the
  announcement is a quasi-identifier on the same argument `trustScore` was
  removed for (§4.2 "Retired keys") and would let solvers
  price-discriminate by taker behaviour. The venue rate-limits intents that
  reach the sealed round without executing, per taker, scaled by trust tier.

### 13.7 Reputation extensions, conduct statement

§8 `SolverReputation` gains `honoredRateByRegime`, `committedSizeStressOverCalm`
(`order_bounds_usd` upper bound in `stress` ÷ in `calm`, from capability
snapshots), `responseRate` (bids ÷ eligible announcements) and
`capWithheld: { total, venueDelayed }` (its `:winner`s withheld under
§13.3's pending-award cap, and the venue-delayed ones, §13.4), so a solver
sees the orders the cap sent to the reserve and how many the venue's own
delivery caused. Tiers are
computed from these on a published cadence with published thresholds, so a
solver can compute its own tier from its own data. Tier feeds the §13.5 weight,
telemetry access and a **venue-fee share** (decided 2026-10-17): a published
fraction of the venue layer (`SPEC.md` §4; never the solver layer, so the
taker price is unchanged) is rebated to the winning solver per tier, e.g.
tier 1 50 %, tier 2 25 %, tier 3 0 %, finalized with the tier thresholds. It
is paid only on `firm` fills honored inside validity, and never on a
`:reserve` or `:backstop` fill, so the venue's own solver cannot earn it.

A **conduct statement** (firm bids are binding, decline reasons are truthful,
`priceSources` is complete, no probing of the sealed round) is signed with the
solver key as EIP-712
`SolverConductStatement(string solverId,bytes32 statementHash,uint64 signedAtMs,uint64 expiresAtMs)`,
`statementHash` the keccak256 of the published statement text, under the
domain `{ name: "RiddlerSolverConduct", version: "1" }`, distinct from every
other domain this key signs under (SolverBid, FillAcceptance,
SolverDecline), so the statement cannot be replayed as, or obtained in place
of, a signature the protocol acts on. It counts only while `now <
expiresAtMs` and while its signer is the solver's current key: a key
rotation or a new statement text requires a fresh statement, and a statement
signed by a retired or compromised key admits nothing. It is held as a
solver-scoped attestation on this RFC's §10 substrate; bonded registration
(§3.1) requires a current one from P1.

### 13.8 Settlement statement (ESCROW-RFC)

The settlement statement a counterparty reads first, and its failure matrix,
live here, not in ESCROW-RFC: *taker principal never leaves escrow without a
proven fill; the solver carries the destination leg between its fill and its
claim, bounded by `refundableAt`.* It is not PvP and MUST NOT be described as
such. The matrix names outcome and bearer for: decline or no-show before
acceptance (`:backstop` fills; for a `firm` award selected in
`feed_degraded`, after one re-auction when it fits, §13.2), no-show after
acceptance (slash → `:backstop`), destination chain halt, claim revert,
attestation window missed, origin reorg past `safe`. A shielded-Aztec (tier
1s) leg has its own rows: its only FillAuth role is `:winner` (§13 terms),
so ESCROW-RFC §5.1 issues no `:reserve`, `:backstop` or re-award FillAuth
for its `fillId`, before or after a `:winner`, and a shielded order is never
re-auctioned or reserve-filled. Its instants
(the fill window end, the grace end, `refundableAt`) and its slash predicate
are ESCROW-RFC §5.1's and §6's and are not restated here:

- **`:winner` refused or withheld:** when the escrow node refuses the
  shielded `:winner` or one of ESCROW-RFC §5.1's "Exposure stops" withholds
  it, no FillAuth is issued and nobody is slashed; the order refunds through
  the permissionless `refund` at `refundableAt`, and the taker bears the full
  `claimWindow`;
- **decline or no-show before acceptance:** no reserve fill, `:backstop` or
  re-award, and no slash (no FillAcceptance to slash on); the order refunds
  through the permissionless `refund`, and the taker bears the full shielded
  `claimWindow` uncompensated (ESCROW-RFC §6 residual);
- **no-show or misfill after acceptance:** slashed on ESCROW-RFC §6's shielded
  slash predicate, plus `refund`, never a second `transfer`;
- **burned tag** (ESCROW-RFC §5.1 "Burned tag"): the awardee's tagged
  `transfer` can no longer land, nobody is slashed and no other FillAuth is
  issued; the order refunds through `refund` at `refundableAt`, and the taker
  bears the full `claimWindow`. A burned tag is never slash grounds and
  carries no sanction on the awardee; it halts shielded flow on every
  corridor (next row). ESCROW-RFC §5.1 states the residual (an awardee can
  trade a no-show slash for the order's payout by burning its own tag), and
  how a burn could be sanctioned is open (ESCROW-RFC Appendix C Q1);
- **shielded halt and exposure stops:** ESCROW-RFC §5.1 "Shielded halt" is
  the sole definition of every opener, closer and affected corridor; this RFC
  does not duplicate that state machine. While it applies, the venue follows
  its quote, OpenAuth and FillAuth refusals. ESCROW-RFC §5.1 "Exposure stops"
  is likewise the sole list of per-corridor stops and defines when the
  issued-notional cap is acquired and released. Orders already awarded run on
  under their own rows; an order opened but not yet awarded when a stop starts
  is the first row's. A stop that outlasts its bound on an issued order is
  ESCROW-RFC §5.1's residual, borne by the solver up to that corridor's
  issued-notional cap.

Known limit, open until §2.4 re-admits shielded flow to the panel: the
decline row costs a declining awardee nothing but the record (no
FillAcceptance, so no slash) while the taker waits out the whole
`claimWindow`. Today the awardee is always the venue's own solver (§13
terms). No other solver is a shielded awardee until ESCROW-RFC §5.1
("Shielded admission") admits it; that rule is the one home of the
preconditions (among them an early end to a declined order or a minimum
honored record, ESCROW-RFC Appendix C Q1 and Q3, and a record to check a
shielded award against, since no announcement or `SolverBid` backs the
venue-minted `auctionId`, §13.3).

For XIP-1/XIP-2 plans, whether a sub-trade failure unwinds the plan or only
the leg is stated and shown to the taker before signing.

### 13.9 Telemetry

Monthly, aggregated at tier × regime (never per solver or per taker), with a
published minimum cell count and a one-cycle delay: honored rate; median and
p10 declared `validUntilMs − closesAt`; committed size stress ÷ calm; fill rate
in `feed_degraded` windows per declared source; settlement p50/p95 by rail and
regime; top-solver share and HHI; price improvement vs. `minOutput`; declined
and lapsed awards by reason; `:winner`s withheld under §13.3's pending-award
cap, split by whether the withhold was venue-delayed
(§13.4). A scheduled **outage drill** marks a declared
source degraded in a test window and records who keeps bidding; its result is a
row in the same report.

### 13.10 Evidence and limits of the FX analogy

The clauses above target the spot-FX bank tier as venue operators and central
banks measure it; the evidence and where the analogy stops are in
[xochi-fi/xochi-sdk#31](https://github.com/xochi-fi/xochi-sdk/issues/31), and
every §13 threshold is set from the award log, with the FX numbers as priors,
not targets.

---

## Appendix C — Open questions: §13.3 timing and limits

§13.3 scoring stays `[PROPOSED]` until every question below, timing and
limits alike, is settled in §13.3 ("Reading while committed" (f)). The same
gate controls the first escrowed award to a solver other than the venue's own
(§5.3). The review findings behind each question are in
xochi-fi/xochi-sdk#33.

**Data: Base mainnet, 2026-10-25.** Read-only public RPCs
`mainnet.base.org`, `base-rpc.publicnode.com` and `base.drpc.org`;
concurrent 500 ms polls of the `safe` tag for 5 minutes, plus 6 spot reads.

| Measurement | Value |
| --- | --- |
| `safe` head advance | jumps of 36–40 blocks (about 75 s of L2), about once a minute |
| `latest` across the three providers | identical |
| publicnode's `safe` reaching each of `mainnet.base.org`'s safe heights | 47–51 s later (n = 4); 40 blocks behind in the spot reads |
| drpc's `safe` behind `mainnet.base.org`'s | 96–145 s |
| `finalized` behind `latest` (spot read) | 597 blocks (about 20 min) |
| publicnode's `finalized` behind `mainnet.base.org`'s | about 48 s |

One sample, on one OP-stack chain, on one day; that cross-provider `safe`
lag tracks each op-node's L1 confirmation settings is inferred, not
measured. No other origin chain is measured. At the publicnode figure, an
honest allowance is about 55–60 s even with a narrowed `prepare` scan (the
lag, one `finalityPollMs` pause, one pass), an acceptance window about 80 s
(15 s accept budget + 60 s allowance + 4 s `deliverySlackMs` + 1 s) and
`minExclusiveMs` about 135 000 (60 s `fillInclusionSec` + 60 s allowance +
15 s accept headroom); the drpc figure adds about 45–95 s to each. §5.3's
as-built 30 s window and the reference example's 10 s `AWARD_TO_ACCEPT_SEC`
sit below these figures.

1. **Which head "final" means.** §5.2 publishes an escrowed award "only
   once the lock is final" without naming the tag the venue reads; the SDK
   waits on its own node's `safe` (`finalized` where the chain has none). On
   `finalized` the safe lag is near zero, but on Base the award waits about
   20 minutes behind `latest`; on `safe` the lags above apply.
2. **How the safe lag is bounded, and by whom.** A `safeLagMs` the venue
   sizes from RPC providers of its choosing, with no published sampling
   method, lets two providers that track the venue's own node make every
   decline of a solver on a slower common provider the solver's; and the
   venue judges timing only by replay at `checkAtMs` and never observes the
   solver's node, so it cannot attribute a lag beyond such a field to the
   solver. Candidates: publish a fixed provider set and sampling method, or
   the measured distribution; or carry the `Opened` block and the venue's
   safe height in the award, so the lag is measured per award; under that
   answer test (c) runs at the longest lag the allowance must cover, not at
   one figure.
3. **The allowance.** §13.3 states only what the allowance covers (award
   latency plus clock lead) and gates the SDK against a settled value; a test
   (c) run at whatever the venue serves passes any served value. Open: the
   value per origin chain, its default and floor, its other parts (a served
   chain head's lead over the venue clock, the venue clock's offset behind
   UTC), and whether one served field can cover origins whose safe lags
   differ by orders of magnitude.
4. **The pending-award cap.** Each award that can wait on the accept slot
   adds the slot holder's accept to the wait; with a finality wait in the
   award latency, what a cap above 1 costs is open.
5. **The acceptance window.** §13.3's boot rule derives the window from the
   allowance; at the Base figures it needs about 80 s at a cap of 1 against
   §5.3's 30 s default. A longer window, a narrower `prepare` scan, or both,
   is open; a longer window also lengthens a declining awardee's hold on the
   order before the `:backstop` (§13.2's fit test). The as-built window
   applies to every escrowed award, scored or not, which is why this
   question also gates the first escrowed award to a third party (§5.3).
6. **`minExclusiveMs` and the `auth_expired` threshold.** §5.1 makes a bid's
   `minExclusiveMs` grow with the allowance, and the threshold above which
   an `auth_expired` decline is venue-attributable reads one served
   allowance. The value served when the solver bids and the one served at
   `opensAt` are different instants; the SDK
   reads capabilities only at start, after a feed reset and before acting
   on its own awards (`client.ts`), never per bid, and `IntentAnnouncement`
   stamps `regime` but no allowance. So a venue that raises the allowance
   turns every cached-size `auth_expired` decline into the solver's.
   Candidate: stamp the allowance (or a capability snapshot id) in
   `IntentAnnouncement` and judge against that. The allowance also has no
   ceiling: one large enough pushes a conformant `minExclusiveMs` past §5.1's
   backstop budget, so the escrow node refuses the `:winner`
   (`exclusive_window_unavailable`) and the reserve, the venue's own solver,
   fills; whether the allowance is capped by the backstop budget, or §5.1's
   term stops tracking it, is open.
7. **Limits.** §13.3 exempts only well-formed held-award responses, at most
   4 per award, under one shared atomic counter, while malformed requests
   count: exempting every lone feed read and every held-award response
   bounds a looping solver only by its round-trip time, and exempting none
   lets a solver's own bids starve its acceptances. §13.3 does not claim that
   the exemption protects the award
   read or leaves the SDK's accept budget: scoring and third-party awards stay
   gated until this question settles that timing bound. Open:
   - how bids and feed reads share `maxRequests`: the venue sets the
     announcement rate, each bid counts, and the floor is about 2 requests
     a second, so on a busier feed an honest solver that bids on every
     announcement goes over its limit and owns the refusal of its next read,
     including the read that would return its award (candidates: a separate
     bid budget, or a floor that scales with the venue's announcement
     rate);
   - which reads the venue must always allow, so an honest
     one-page-at-a-time reader catching up on a busy feed is never limited
     (candidates: reads spaced at least a served interval apart, or the
     first N per window);
   - load a solver generates outside its own identity's count
     (unauthenticated requests, or a second admitted identity behind the
     same address or pool) still makes the resulting refusal the venue's
     (candidate: count a refusal made while the solver's pool or address is
     over a served pool limit against it);
   - the outermost hop may still count a read open after a network reset, so
     the SDK's sequential reconnect (`client.ts`, no overlap) counts as a
     second open read at `maxOpenReads` 1 (candidate: a new read supersedes
     any older one, which the venue ends and stops counting, once ending it
     is not itself a delivery failure).
