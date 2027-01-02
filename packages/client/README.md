# @xochi/client

[![npm](https://img.shields.io/npm/v/@xochi/client)](https://www.npmjs.com/package/@xochi/client)

Cross-chain swap client for the Xochi Worker API (`https://api.xochi.fi/api/*`): a transport, a pure trade state machine (`update(model, msg) -> [model, effects]`, `view(model)`), the fund-safety checks it runs on every quote, and the layered fee reference.

## Install

```bash
npm install @xochi/client
```

Node 22+ or a current browser. ESM + CommonJS with types.

## Transport

```ts
import { createXochiClient } from "@xochi/client";

const xochi = createXochiClient({
  baseUrl: "https://api.xochi.fi",
  getAuthToken: () => session.token, // optional
  getAuthGeneration: () => session.generation, // optional in-memory credential epoch
  onAuthExpired: (e) => session.reauthenticate(e),
});

const quote = await xochi.getQuote(request);
```

- `execute` makes one attempt and never retries. Never re-post a failed one: even a refused execute leaves its signed request executable until it expires, so poll `getIntentStatus` until the intent ends. The only resend is the machine's, on `ApiError.notAccepted` ([Fund safety](#fund-safety)).
- `getIntentStatus` returns the status, `{ notFound: true }` on 404, or `null` on a transient failure.

### Last check before sending

`execute` does not check whether your order has expired: the request it sends carries no deadline. Time can pass between the last signature and the moment the request leaves your app, so an app that calls `execute` has to make this last check itself. Pass it as `canSend`. It runs right before the request is sent and must answer at once (no `await`). Only `true` sends: on any other answer, a promise included, nothing is sent and `execute` rejects.

```ts
import { executeDeadlineMs } from "@xochi/client";

// `quote` is the quote the user signed, `signedBy` the account that signed it.
let withheld = false;
try {
  const result = await xochi.execute(request, {
    canSend: () => {
      const expired = Date.now() >= (executeDeadlineMs(quote) ?? 0);
      withheld = expired || wallet.address?.toLowerCase() !== signedBy.toLowerCase();
      return !withheld;
    },
  });
  // Accepted is not final. Poll getIntentStatus until it ends.
} catch (error) {
  if (withheld) {
    // Nothing was sent. Get a fresh quote and ask the user to sign again.
  } else {
    // It may have been sent. Poll getIntentStatus and never send it again.
  }
}
```

- `executeDeadlineMs(quote)` is the first moment (epoch ms) the order may no longer be signed or sent: the earliest of the quote's expiry and the deadlines in what the user signs. `null` means one of them cannot be read, so do not sign or send.
- Keep your own flag, as above. The error does not prove that nothing was sent: a timeout also rejects with an `AbortError`.
- With the [state machine](#state-machine), pass `canSend` on the first send of an order only (`model.sign?.execute?.resends === 0`) and also check that `model.sign?.id` is still the effect's `flow`. If it withheld the send, add `withheld: true` to the failed `ExecuteReplied`. The machine then takes the order back instead of polling for it. Never set `withheld` from an error, a timeout or a response. The machine checks the deadline itself before each resend.
- Without the machine, also check the deadline before each wallet prompt and when each signature arrives, and set your own limit on how long a wallet may take to answer. The 90-second limit is the machine's.

### Read token

- An `execute` response may carry `readToken`, kept only for the intent the execute named. Pass `{ readToken }` to `getIntent` / `getIntentStatus`, which send it as `X-Xochi-Read-Token`. Who reads which view with and without it: `IntentReadOptions` (SPEC.md §5.1).
- A failed execute may carry one too: take it once with `takeApiErrorReadToken(error)`, before the error reaches any reporter. It is never a property of the error.
- It is a bearer secret: never log it or put it in a URL. It authorizes these two reads only, never a write, and holding it is not proof of the recipient.
- To keep the full view across a reload, persist it next to the intent id as you would a session credential (same-origin storage, never a URL, a log or a replayable message; `ResumeRequested` carries none), and delete it once the intent is no longer shown. Not persisting it is safe.
- A lost token (an execute that times out or aborts, a reset connection, an error body cut before its `read_token`) is never re-issued. Wallet SIWE for the intent's wallet is then the only way to the full view.
- `getIntent` rejects a token not of the issued shape before any request; `getIntentStatus` reads anonymously instead and logs it once per intent.
- A read without the full view is status-only: `getIntentStatus` carries `legsWithheld: true` and `settlementConfirmed`, and `getIntent` returns a `WithheldIntentRecord`. `IntentState.legsWithheld` is `null` before the first status reply, so test `legsWithheld === true` before offering recovery (the token for stealth, else wallet SIWE).

### Origin and redirects

- Every intent read and `execute` is pinned to the `baseUrl` origin. A refusal is a `RedirectRefused`: `getIntent` / `getIntentHistory` / `execute` reject with it; `getIntentStatus` logs it once per intent and returns `null`. Which redirects are followed: `RedirectRefused`.
- A token read follows at most one same-origin plain redirect, and none in a browser. `execute` follows none, and its refusal is in doubt: point `baseUrl` at the origin that answers `/api/intent/execute` itself, or every swap reads "Still confirming".
- An injected `fetch` MUST honour `redirect: "manual"` and return the response it fetched. A response that names no `url` is refused on `execute` and on token reads (logged once).

### Errors

- An error body is read up to its first 8 KiB; the rest is cancelled unread. A body that does not arrive within the attempt's timeout fails the attempt as a timeout.
- `ApiError.message` is a capped, redacted excerpt of the error body; never log raw bodies. What is redacted: `src/transport/redact.ts`.
- `getQuoteSupportCode(result)` returns the optional `X-Xochi-Support-Code` from the original declined `getQuote` result or the final error it throws. Pass that object directly to the accessor. Offer the code for manual copying into a private report and keep it out of logs, URLs, and automatic reporting.
- 429/503 raise `ApiError` with `retryAfter` (absolute unix seconds, capped at `MAX_RETRY_WAIT_SEC`), read from `Retry-After`, else `X-RateLimit-Reset`, else a JSON body's `retryAfter`. `notAccepted` is the exception.
- `ApiError.errorCategory` preserves a JSON error body's `error_category`. Copy it into `StructuredError.errorCategory` when reporting failures to the machine. `tag_resolution_unavailable` never auto-retries: show the lookup error and offer a manual fresh quote for the same tag. It invalidates held quotes even on silent refresh; tag quotes never cache one-time recipient addresses. `RefreshRequested` forces a new quote after this failure.
- A confirmed missing tag still arrives as an HTTP 200 `tag_unresolved` decline. It also clears a stale held quote, including on silent refresh; the machine retains its category in `StructuredError.errorCategory`.
- `ApiError.notAccepted` is `true` only on the Worker's not-accepted 503 for the executed intent (exact shape: `isNotAcceptedExecuteBody` in `src/transport/client.ts`); its `retryAfter` is the body's `retry_after` wait, which a later `Retry-After` header can only extend. Pass it to the machine as `ErrorReport.notAccepted`.
- `ApiError.inDoubt` is `false` only on the three execute answers that speak for the intent (the not-accepted 503, a 502 `failed` with `substatus: "not_executed"`, a 409 `promo_unavailable`); every other execute failure, `ApiError` or not, is in doubt (`isInDoubtExecuteAnswer`). It is for the host's copy and logs; the machine never reads it. `false` does not end the order: the signed request stays executable until it expires. Word input errors from `code` and the message.

Credential-failure callbacks apply only to the request's still-current bearer.
Set `getAuthGeneration` to an in-memory counter changed on logout and
re-authentication to invalidate earlier requests even when a token is reused.
The transport rechecks both values after reading the error body; neither value
is added to the callback event.

### Validation

- Quote and execute bodies are validated against `QuoteResponseSchema` / `ExecuteResponseSchema` (undeclared top-level keys tolerated); a malformed `read_token` is dropped rather than failing the execute. Each attempt's timeout stays armed until the body is read. The only quote-cache TTL is `DEFAULT_TIMEOUTS.quoteCacheTtlMs`.
- The exported schemas are `.strict()` (the declared wire shape); the transport validates with a `.passthrough()` copy so undeclared served fields (e.g. `escrow`) reach the signer checks. Running the exported schema directly is stricter than the transport.

## Routes and tokens

- `TOKENS` and its lookups resolve metadata only; registry presence never advertises a route. Use
  the live capability `routes` (`parseCapabilities`, `advertisedRoute`, `resolveRouteModel`) before
  offering a chain/token pair; only live, present typed routes authorize execution.
- `effectiveStealthChains` intersects the served stealth chains and factories with
  `TRUSTED_STEALTH_FACTORIES` and fails closed to `[]`.
- A stealth payout to `address(P')` is claimed by delegating that EOA under EIP-7702. Sign an
  authorization only to a delegate on `TRUSTED_7702_DELEGATES` for the payment's chain
  (`isTrusted7702Delegate`), never to one the server names.

Details: [docs/routes.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/docs/routes.md).

## Ramp contract

`atomic`, `parseRamp`, `rampOutcome`, `checkRampCommand`, `createRampClient` and
`createXochiRampLeg` implement the provider-neutral
[`ramp/1` contract](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/ramp/README.md); its JSON Schema and conformance vectors ship as
`@xochi/client/ramp/contract.schema.json` and `@xochi/client/ramp/conformance.json`. In-doubt
operations permit reconciliation, never execute-again. Usage: [docs/ramp.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/docs/ramp.md).

## State machine

```ts
import { init, trustedPullRecipients, update, view, type MsgBody } from "@xochi/client";

let model = init(
  {
    solverPin: { erc3009Allowlist: [...], permit2Allowlist: [...], requirePin: true },
    pullRecipients: trustedPullRecipients(), // TRUSTED_PULL_RECIPIENTS, optionally narrowed
    depositAttestationSigner: "0x...", // your pin; null refuses every deposit route
  },
  context,
);

function dispatch(body: MsgBody) {
  const [next, effects] = update(model, { ...body, now: Date.now(), hidden: false });
  model = next;
  for (const effect of effects) perform(effect); // Api / Wallet / Timer / Emit
  render(view(next));
}
```

Lifecycle rules the machine enforces, beyond the signer checks under [Fund safety](#fund-safety):

- A quote whose `preview` disagrees with the request is refused; any quote carrying `eip712` is checked whether or not it claims to be a preview.
- Confirm is gated on `canSignQuote` and `holdsCurrentQuote`: a held quote is signable (and a deposit address revealable) only while its quoted amount and trade match the form. The trade key is built from the same normalised fields as the quote request (`normalizeTradeFields`), so an edit that leaves the request unchanged keeps the quote.
- A new amount, a trade/wallet context change, Reset, a resume, or entering `signing` / `awaiting_deposit` / `executing` drops in-flight quote flights. Refresh is ignored past `quoting`, Allocate outside `ALLOCATABLE_STATES` (idle / pending / quoting / quoted), and a quote reply that finds the trade past `quoting` or ended is dropped; a failed allocation never reopens a trade as `quoted`.
- The sign ceremony survives `signing -> executing` only for the machine's own execute step (`sign.stage === "execute"`); a status-driven move abandons it, and a signature reply outside `signing` is ignored.
- Each typed signature prompt arms the one-shot `signPrompt` timer for `SIGN_PROMPT_TIMEOUT_MS` (90 s). Schedule it like the other timers. The machine also checks the time when the answer arrives. A timeout returns to Confirm, except on a stepwise pull, where a new tap can retry the second signature while the order remains valid.
- Expose `CancelSignRequested` throughout `view(model).phase === "awaiting-wallet"`, including between taps. Cancel discards the held signature and ignores late replies. Dismissing your view can leave the ceremony in memory. Reopen it from the receipt, and send `PullSignRequested` only on an explicit tap at `awaiting_second`.
- Keep scheduling `expiry` during signing. The earliest of quote expiry, intent deadline and the signed pull's `validBefore` (ERC-3009) or `deadline` (Permit2) bounds the ceremony and first execute. Hosts doing asynchronous approval work should recheck the active flow and `executeDeadlineMs(quote)` before each wallet write.
- For the first execute, pass `canSend` ([Last check before sending](#last-check-before-sending)). The machine checks the deadline when the last signature arrives, not when your app sends.
- `StreamStatus` frames for another intent are ignored. Read stream frames with `mapStatusFrame`: it passes in-flight frames only, so every terminal arrives by the poll with its receipt and reason. A `failed` frame a host dispatches itself follows the poll's rule ([Fund safety](#fund-safety)).
- An execute reported `notAccepted` waits and resends from the `execute` timer ([Fund safety](#fund-safety)). **Hosts must schedule the `execute` timer** like the others and render the `busy` signing slot. Without it the resend runs on the next poll tick (`STATUS_POLL_MS`) or `VisibilityChanged`, up to one interval late, and may then fall past the resend margin.

### Failures

`classifyFailure(intent.error, quote?.errorCategory)` reads a failure into a typed `Failure`: a `kind` to word (`no_liquidity`, `request_rejected`, `pair_unsupported`, `amount_too_small`, ...), the served detail worth showing (`field`, `advice`, `limit`), and `retryable`. Pass `errorCategory` only with the declined quote the error came from; it wins over the prose, as the wire contract asks. Otherwise a `StructuredError`'s HTTP code decides, then the prose.

- `in_doubt` (Riddler's "do not resubmit") is never retryable: origin funds may have moved, and a retry could pull twice. Offer no Retry for any `retryable: false` failure; the identical request fails identically.
- An unrecognized `errorCategory` is `declined`, final. Unrecognized prose is `unrecognized`, verbatim; truncate it yourself.
- `settlementFallback({ settlement, status, error, errorCategory })` says when a failed stealth or shielded trade should offer the switch to Public: the route refused the mode (`route_unsupported`), or the solver refused a request field Public drops (`request_rejected`). `isSettlementAvailable` / `settlementRefusalReason` read a quote's `settlementOptions`; `undefined` means the solver has not reported on that mode, so never gate on it.

## Fund safety

The machine checks every quote against the request (via `@xochi/signer`), the pull against your pins, the payout against what was rendered, and deposit attestations against your signer; claims are checked before signing. All fail closed: a failing quote is never signable, a failing deposit address never shown.

- **Pins are yours.** Never derive `pullRecipients` or `depositAttestationSigner` from `/api/capabilities` (same channel as the quote).
- **Pin every pull.** `TRUSTED_PULL_RECIPIENTS` is the reviewed per-chain, per-method set of addresses a Riddler production pull may name (`to` or `spender`). `trustedPullRecipients(narrowing?)` returns it with an entry for every supported chain, so no chain goes unchecked; a narrowing can drop addresses, never add one. A chain or method with no entry is refused. Pass it as `pullRecipients`: without one, the machine checks the recipient only against `solverPin`, and only at the approval step.
- **A firm long-tail quote is signable only through `@xochi/signer`'s `assertLongTailFirmQuote`**, at ingest and again before every wallet prompt: seller windows (`TRUSTED_LONG_TAIL_SELLERS`: only Riddler production's Arbitrum AtomicSeller, so firm long-tail is off on every other deployment and chain), the SPEC 0.18 terms, the proceeds token on `TRUSTED_PROCEEDS_TOKENS` (the registry's inventory symbols; `MachineConfig.longTailProceedsTokens` can only narrow it), the pull deadline within `longTailPullDeadlineBufferCapSeconds` (default 600) and the Permit2 witness `orderId` recomputed from the signed intent and the pins. The proceeds token's served decimals must be the registry's, its registry symbol the destination token's, and `min_sale_proceeds` in destination decimals at least the signed payout. The verified terms are held as `intent.longTailTerms` for the confirm surface. Each signed pull is remembered for the session with its Permit2 deadline (`Model.signedPullNonces`), and a quote reusing its nonce is refused until that deadline passes. Any `execution_order` but `atomic_sale` is refused (SPEC §2.3 also allows `solver_fronted`), and so is a `shielded` long-tail order.
- **A quote with an `escrow` envelope is signable only against your escrow pin** (`MachineConfig.escrows`; [Escrow](#escrow)). With no pin, or one the quote does not bind to, it is refused.
- **A tag quote is held to its echo.** When the request carried `recipientTag`, the quote is signable only if it echoes that exact tag and names a `recipientAddress`; that address is then the expected intent recipient for the signer check and the sign-time payout pin, read off the held quote and never off the context or the wallet. A request without a tag is checked against the wallet (or its `recipientAddress`) exactly as before.
- **A deposit address is never revealed with under 60 s of its attested window left.**
- **On resume, run stored deposits through `verifyStoredDeposit`** and render and re-persist `result.stored`, not your input.
- **The machine never sees a read token.** `const { readToken, ...response } = await xochi.execute(request)`, keep `readToken` outside replayable state keyed by the intent id, and dispatch `{ ok: true, response }` (or a token-free `ErrorReport`). Pass the token to `getIntentStatus` when performing a `status` effect.
- **What it cannot read, it polls.** A thrown execute (whatever `ApiError.inDoubt` says), a reply it cannot read as this intent's execute response, a status it does not model, and any reply with `reconciling` on leave the intent in flight, shown in doubt ("Still confirming"), and polled until it ends or the poll ceiling stops it (`IntentState.pollExhausted`; bounds: `STATUS_POLL_FLAT_CEILING_ATTEMPTS`, `unexecutedFinishAt`). A returning tab restarts an exhausted poll.
- **After an execute, only `substatus: "not_executed"` offers Retry.** Every other `failed` after an execute or a revealed deposit address, from any source, ends in the terminal "may have moved" view (`IntentState.mayHaveMoved`, phase `may-have-moved`): no Retry, and only Reset leaves it. Suggested copy, which promises no refund: "This order did not complete. Funds may have moved. Check Activity before trading again."
- **On reload, pass the record's `substatus`** (`getIntent`, `IntentRecord.substatus`) as `ResumeRequested.substatus`, never a stored copy.
- **Only a not-accepted refusal is resent, and only the same signed request.** Set `ErrorReport.notAccepted` from `error instanceof ApiError && error.notAccepted` and nothing else, with `value.retryAfter` the `ApiError`'s absolute `retryAfter`. The machine resends the identical `ExecuteRequest` at most `MAX_EXECUTE_RESENDS` times, each landing at least `EXECUTE_RESEND_MARGIN_SECS` before the earliest signed deadline (`decideExecuteResend`, `executeDeadline`). Meanwhile the signing slot reads `{ kind: "busy", retryAt, resend, of }` (phase `submitting`). Suggested copy: "Solver busy. Resending in Ns (retry r of n)." and "Keep this tab open. If it closes, this tab will not resend the order."
- **When resending stops, the order is "not sent yet"** (`IntentState.notSent`, phase `not-sent`): no Retry, since the signed request stays executable until it expires. The poll runs on until the Worker ends the intent; `failed` with `not_executed`, or a 404 past `unexecutedFinishAt(quote)`, then offers Retry (`NOT_SENT_SWEPT_ERROR`). Deadlines are compared with the host's clock (`now`). Suggested copy: "Not sent yet. The solver was busy. You can try again once this order expires."
- **A host that can replay a signed request (a relay, a retry queue) should not offer Reset while "not sent yet"**: the dropped request stays executable, so a new order could execute both.

## Escrow

On an escrow corridor (SPEC.md §5.2; the Base USDC -> Canton Coin corridor is one) the origin pull opens a `RiddlerEscrow` lock instead of paying a solver. The taker's principal leaves the lock only to an attested delivery, or back to the depositor through a permissionless refund.

```ts
const model = init(
  {
    ...config,
    escrows: { 8453: "0x4438a8b3EE5AAf58343B18629040a4BCB8b0feCb" }, // your reviewed manifest
    openAuthSigners: [...], // optional
  },
  context, // Canton: toChainId CANTON_MAINNET_CHAIN_ID, toToken CANTON_COIN_MAINNET, recipientAddress a party id
);
```

- **Quote.** At ingest the machine runs `@xochi/signer`'s `assertEscrowQuoteMatchesRequest` against `escrows`. The binding is SPEC.md §2.3. The release floor is the signed `toAmount` less the request's slippage (`escrowMinOut`), never the served `min_to_amount`. A host that keeps the order as evidence (orderId, terms, opening) takes it from `checkSignableQuote(request, quote, pullRecipients, { escrows })`, whose `escrow` is the `VerifiedEscrowOrder`.
- **Sign and execute.** The intent and the pull are signed as on any pull route. The pull may name only the pinned escrow, for either method. `execute` carries both signatures, and the venue submits the open (`/xochi/execute`, relayed).
- **Canton.** `validateSwapParams` accepts chain `253340876` with a party recipient sent verbatim, Canton Coin and `public` settlement. It refuses a party or instrument on any other chain id, the gateway facade ids `31337` / `30337` included. Canton is a `SelectableChainId` (destination only: never a valid source). `capabilityVmType` reads it as `cvm` only when the matrix serves it as `cvm`. `resolveRouteModel` offers it as a destination only when your `chainEnabledForRole(253340876, "destination")` answers true, with Canton Coin as its only token and `public` as its only mode. A UI without a party-recipient input must answer false. `getExplorerTxUrl(253340876, cantonUpdateId)` links the update on ccview.
- **Recipient preapproval.** The recipient party needs a Canton Coin `TransferPreapproval` valid until at least an hour past the order's fill deadline. Without one, or with one naming another party or network, the venue refuses the quote with `422 escrow_refused`, `details.reason: recipient_not_preapproved`: create or renew it, then quote again. A preapproval the venue cannot read is `503 escrow_unavailable`, `details.reason: recipient_preapproval_unverified`: retry on your own backoff. Both come before any lock (SPEC.md §5.2.4).
- **Track.** `getIntentStatus` adds `escrow` (`EscrowStatusData`: order id, fill deadline, the raw served status, `cantonUpdateId`) when the status body names an escrow order, and the machine keeps the latest as `IntentState.escrow`. `escrowProgress(status.escrow, { refundableAt, nowSec })` reads it as one of the following:
  - `awaiting_open`;
  - `awaiting_delivery`;
  - `delivered` (attested: a `cantonUpdateId` or a fill receipt, never a balance read);
  - `claimed`;
  - `refundable`;
  - `refunded`;
  - `expired` (nothing locked);
  - `unknown` (keep polling).
- **Refund.** `refundableAt` is the lock's: `readEscrowLock(publicClient, pinnedEscrow, orderId)`, or `escrowRefundableAt(fillDeadline, claimWindow)`. Read the lock from your pinned escrow, never `escrow.address`. From `refundableAt` on, `claim` reverts, and anyone may send `escrowRefundCall(pinnedEscrow, orderId)`; the principal goes to the depositor.
- **A status read without `escrow`** (a Worker that does not forward Riddler's escrow fields) still has `status`; the lock read covers the rest, by the verified order's `orderId`.

## Fee reference

```ts
import { assertFeeBreakdownInvariants, feeBreakdownReconcilable } from "@xochi/client";

if (quote.feeBreakdown) {
  assertFeeBreakdownInvariants(
    feeBreakdownReconcilable(quote.feeBreakdown),
    quote.feeDenomination === "origin" ? { input_amount: request.fromAmount } : {},
  );
}
```

`computeFeeBreakdown` predicts the layers; `FEE_SCHEDULE` mirrors the solver's policy. The invariant check reconciles layers, not the rate; capping it is your policy.

Changes: [CHANGELOG.md](https://github.com/xochi-fi/xochi-sdk/blob/main/packages/client/CHANGELOG.md).

## License

MIT
