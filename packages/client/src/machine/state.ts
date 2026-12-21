/**
 * The intent lifecycle's state, and the error value it carries.
 */

import type { ChainId, IntentStatus, SelectableChainId, SettlementType } from "../shared/index.js";
import type { EscrowStatusData, QuoteResponse } from "./wire.js";
import type { StoredDepositAttestation } from "./deposit.js";
import type { VerifiedLongTailQuote } from "@xochi/signer";

/**
 * A failure the UI can categorize by errorCategory or HTTP code and, on
 * 429/503 backpressure, run a retry countdown for. Most failures are a plain string.
 */
export interface StructuredError {
  message: string;
  code?: number;
  errorCategory?: string;
  retryAfter?: number; // Unix timestamp
  reason?: string; // From WebSocket intent_failed
}

/**
 * Why a sign ceremony stopped before the wallet was asked for the signature
 * that moves funds, while the quote is still the one to show. Typed so the
 * renderer words it and nothing parses a message. No funds move on any of
 * these: the first three stop Confirm before any prompt; the pull kinds stop
 * after signature 1, before signature 2 (the origin pull) is requested.
 */
export type SignRefusal =
  /** The wallet is not on the origin chain the signature binds. */
  | { kind: "wrong_chain"; chainId: SelectableChainId }
  /** The account or network changed since this quote was made. */
  | { kind: "wallet_changed" }
  /** The payload to sign does not pay what the quote shows, to whom it shows. */
  | { kind: "payout_mismatch" }
  /** The served origin-pull authorization names an unpinned spender/recipient or amount. */
  | { kind: "pull_unpinned" }
  /** The token approval the origin pull needs was not granted. */
  | { kind: "approval_required" };

/**
 * Which field the panel's amount was typed in (item 404): `pay` quotes it as
 * the input (`exact_input`), `receive` as the payout (`exact_output`), where
 * the route serves one.
 */
export type AmountSide = "pay" | "receive";

export interface IntentState {
  status: IntentStatus;
  intentId: string | null;
  quoteId: string | null;
  quote: QuoteResponse | null;
  // A plain string for most failures; a StructuredError{message, code, retryAfter}
  // when the API returns backpressure (429/503) so the UI can run the countdown.
  error: string | StructuredError | null;
  txHash: string | null;
  receivingTxHash: string | null;
  /** Public fill receipt + its chain; drives the receipt CTA and the settled state. */
  settlementTxHash: string | null;
  settlementChainId: ChainId | null;
  /**
   * Riddler's granular fill substatus, verbatim (`filling` | `filled` | ...).
   * Read only to tell a delivered destination leg apart from one still in
   * flight: Riddler can hold an intent at top-level `settling` with
   * `substatus: filled` indefinitely. Never advances the lifecycle.
   * Also `filled` when a status poll reads `settlementConfirmed` (a private
   * intent's fill confirmed, its receipt withheld from an anonymous read).
   */
  substatus: string | null;
  /**
   * True while the latest status poll was the server's anonymous view of a
   * stealth or shielded intent: its on-chain legs were withheld, so
   * null hashes mean "not shown", not "not there". False after an owner read.
   * Null until the first status reply, so the host does not render an owner
   * verdict before it has read one. Never a token.
   */
  legsWithheld: boolean | null;
  reconciling: boolean;
  /** Plain-language refund explanation; set only on a `refunded` status. */
  refundReason: string | null;
  /**
   * Wallet account connected when this quote was produced. The quote's EIP-712
   * digest is bound to it, so `sign()` refuses when the live wallet has since
   * switched accounts (wrong-signer), and a mid-flow change resets the intent.
   * Null until a quote lands.
   */
  quotedAddress: string | null;
  /** Wallet chain id at quote time; guards against a wrong-chain signature. */
  quotedChainId: number | null;
  /**
   * Pay amount (base units) this quote was requested at. The receipt renders
   * the HELD quote against THIS figure, never the live input field: during the
   * debounce-plus-fetch window after an edit, the two describe different
   * trades, and mixing them shows a garbage implied rate and a false
   * below-market flag. Null until a quote lands.
   */
  quotedFromAmount: string | null;
  /**
   * The amount the panel asked this quote for and the side it was typed on
   * (item 404). On the pay side it equals `quotedFromAmount`; on the receive
   * side it is the requested payout and `quotedFromAmount` is the input the
   * solver sized for it. With `Model.amount` / `Model.amountSide` it decides
   * whether the held quote still describes the form. Null until a quote lands.
   */
  quotedAmount: string | null;
  quotedSide: AmountSide | null;
  /** A pre-execution quote failure, even when there is no pay amount to retry. */
  failedAtQuote?: boolean;
  /**
   * The request a held DECLINED quote answered: origin chain, origin token
   * (address) and `from_amount` (base units). Lets a retry built from the
   * decline's bounds check it still describes the trade on the form and stay
   * below the amount that declined. Null unless `quote` is a refused quote.
   */
  declinedRequest: { fromChainId: number; fromToken: string; fromAmount: string } | null;
  /**
   * Settlement preference this quote was requested under. The receipt states
   * the HELD quote's settlement, never the live form's: the two come apart when
   * the user flips settlement while a quote is on screen, and the wallet signs
   * the held one. Null until a quote lands.
   */
  quotedSettlement: SettlementType | null;
  /**
   * Deposit-acceptance deadline (unix seconds) for a deposit route, or null.
   *
   * Held on the INTENT, not read off `state.quote`, because it is a fact about
   * the solver's acceptance window rather than about a price. The two come apart
   * on a resumed swap: no quote is ever synthesized (a stale price shown as
   * current would be a lie), so a quote-sourced deadline was undefined there and
   * the status poll fell back to its flat 10-minute ceiling while the restored
   * screen counted down the real 30-minute window. The poll then stopped and
   * said so, next to a countdown saying otherwise.
   *
   * `pollCeilingAttempts` reads this, so it must be set anywhere an intent can
   * enter `awaiting_deposit`: quote ingest and resume both.
   */
  depositDeadline: number | null;
  /**
   * The VERIFIED deposit binding: the exact fields the solver signed plus the
   * signature over them, as proven by `verifyDepositAttestation` at ingest.
   *
   * Held so it can be persisted with the swap record and re-proven on resume. A
   * resumed deposit address is read back out of localStorage, which is not a
   * trust boundary, so it has to be checked by the same code that checks a live
   * one rather than trusted because it was ours once. Null on any route without
   * an attested deposit.
   */
  attestedDeposit: StoredDepositAttestation | null;
  /**
   * True once the status poll has hit its ceiling and stopped for this intent.
   *
   * Surfaced because a stopped poll and a poll that has found nothing yet are
   * otherwise indistinguishable on screen: both render a spinner. A view that
   * claims to be checking must be able to tell whether it still is.
   */
  pollExhausted: boolean;
  /**
   * Set on a `failed` read after an execute (or a revealed deposit address)
   * that does not carry the Worker's nothing-moved marker
   * (`failureMayHaveMoved`): the order did not complete and the funds may have
   * moved. Terminal and never offered Retry: the phase is `may-have-moved`, the
   * poll is stopped, and no quote starts until Reset.
   */
  mayHaveMoved: boolean;
  /**
   * Set when this client stops resending an execute the Worker answered
   * not-accepted (`decideExecuteResend` gives up), when the execute's own
   * answer says the intent reads `quoted` again (the Worker ended its claim
   * without finishing the intent), or when a resumed `executing` intent (no
   * quote and no sign flow in this tab) reads `quoted`: the order was not
   * sent, but the signed request stays executable until its deadline, so
   * there is no Retry yet. The status stays `executing`, the phase is
   * `not-sent`, and the poll runs on until the Worker ends the intent:
   * `failed` with `NOT_EXECUTED_SUBSTATUS` is Retry, and so is a 404 read past
   * the Worker's finish (`unexecutedFinishAt`: only the quote sweep deletes a
   * row, only one never claimed, and past the finish nothing can claim it). A
   * 404 before the finish, or with no quote to compute it (a resumed intent),
   * holds: it may come from a router, a proxy or a rollback while the signed
   * request is still claimable. Cleared by any other read than `quoted`
   * (another execute claimed it: shown in doubt) and by leaving `executing`.
   */
  notSent: boolean;
  /**
   * Set when a sign ceremony was refused before the funds-moving signature
   * (see SignRefusal). The intent is `quoted` so the quote stays on screen; a
   * new quote, a successful Confirm or a reset clears it.
   */
  refusal: SignRefusal | null;
  /**
   * The latest status poll's escrow fields (`IntentStatusData.escrow`), for an
   * escrow order: what `escrowProgress` reads, `cantonUpdateId` included. Kept
   * from the last poll that carried them (a later poll without them does not
   * blank them). Null until one does, and on every non-escrow route.
   */
  escrow: EscrowStatusData | null;
  /**
   * What `assertLongTailFirmQuote` verified on the held firm long-tail quote
   * (minimum proceeds with pinned decimals and registry symbol, the sale's
   * payout leg, execution order, seller, Permit2 deadline), set at ingest for
   * the confirm surface to show instead of raw quote fields. Null on every
   * other quote.
   */
  longTailTerms: VerifiedLongTailQuote | null;
}

export const INITIAL_INTENT_STATE: IntentState = {
  status: "idle",
  intentId: null,
  quoteId: null,
  quote: null,
  error: null,
  txHash: null,
  receivingTxHash: null,
  settlementTxHash: null,
  settlementChainId: null,
  substatus: null,
  legsWithheld: null,
  reconciling: false,
  refundReason: null,
  quotedAddress: null,
  quotedChainId: null,
  quotedFromAmount: null,
  quotedAmount: null,
  quotedSide: null,
  declinedRequest: null,
  quotedSettlement: null,
  depositDeadline: null,
  attestedDeposit: null,
  pollExhausted: false,
  mayHaveMoved: false,
  notSent: false,
  refusal: null,
  escrow: null,
  longTailTerms: null,
};
