/**
 * Human-readable status copy for a swap in the activity feed / order view.
 *
 * The row's status word is one word; this gives the fuller headline and
 * optional detail for a submitted swap. Display the fill bound
 * from the original quote while the destination leg is in progress.
 */

import type { IntentStatus } from "../types/intent.js";
import { isAwaitingRecipient } from "./recipientReceipt.js";
import { fillOverdueThresholdMs, hasPaymentProgress, quotedFillWindowMs } from "./fillTiming.js";
import { truncateAddress } from "../utils/format.js";

/** Visual tone the caller maps to a colour. Refund is deliberately distinct from
 *  both success (filled) and error (failed). */
export type SwapStateTone = "progress" | "success" | "refund" | "error" | "neutral";

export interface SwapStateCopy {
  tone: SwapStateTone;
  /** Primary line, e.g. "Payment received -- settling". */
  headline: string;
  /** Optional supporting line (fill bound, reassurance, refund detail). */
  detail?: string;
  detailExpiresInMs?: number;
  /** The late escalation: who to ask, once waiting alone is no answer. */
  support?: string;
}

export interface SwapStateInput {
  expectedFillSeconds?: number;
  rampRecovery?: boolean;
  /** Time since the widget first observed the fill in progress. */
  fillElapsedMs?: number;
  /** Short destination chain name, e.g. "Arbitrum". */
  destChainName?: string;
  /** Milliseconds since the order was submitted (in-flight rows only). */
  elapsedMs?: number;
  /** Formatted pulled amount for the refund line, e.g. "2 USDC". */
  amount?: string;
  /** Plain-language refund reason from /status (refunded rows). */
  refundReason?: string | null;
  depositRoute?: boolean;
  /** Verified attested refund target; absent when history cannot prove it. */
  refundAddress?: string | null;
  /**
   * True once a public fill receipt (Riddler #632 `settlementTxHash`) has landed.
   * The fill is on-chain, so the order is settled even if the status row still
   * reads `settling` -- never escalate to the "still settling, email us" copy.
   */
  hasSettlementReceipt?: boolean;
  /**
   * Riddler's granular fill substatus. `filled` is an independent confirmation
   * that the destination leg landed, and it survives when the fill hash never
   * reaches us. Same predicate the flow modal uses (isDeliveredWhileSettling), so
   * the feed and the modal cannot disagree about whether the money arrived
   * (xochi#376). The Worker's `awaiting_recipient` on a `settling` row means
   * paid on Aztec, waiting for the recipient's receipt.
   */
  substatus?: string | null;
}

const WAITING_FOR_PAYMENT = "Waiting for payment.";
const SLOW = "This is taking longer than usual.";
const STUCK_THRESHOLD_MS = 600_000;
const STUCK = "Still settling. Need help? hello@xochi.fi";
/**
 * A delivered order gets its own, much later escalation.
 *
 * #255/#268 established that a confirmed fill must silence the "still settling,
 * email us" copy: the money landed, and a swap that finalizes a minute later
 * should not send the user to support. That holds, and the 10-minute STUCK
 * window stays suppressed for it.
 *
 * But silence cannot be the answer forever. A stealth swap can be delivered and
 * still not claimable for HOURS when its settlement is never announced, which is
 * exactly xochi#376 -- and that user was being told, calmly, to keep waiting,
 * with nowhere to go. So past a much longer window, escalate with copy that is
 * true: the funds arrived, the last step is late, here is who to ask.
 */
const DELIVERED_STUCK_THRESHOLD_MS = 3_600_000;
const DELIVERED_STUCK = "Funds arrived. Last step is slow. Need help? hello@xochi.fi";
/**
 * Paid on Aztec, completed only by the recipient's signed receipt. Waiting is on
 * the recipient, not on us, so no elapsed time turns it into a support case.
 */
const AWAITING_RECIPIENT = "Shielded payout sent. Recipient must confirm.";

/** In-flight states where a fill bound or slow reassurance applies. */
const IN_FLIGHT: ReadonlySet<IntentStatus> = new Set([
  "awaiting_deposit",
  "executing",
  "bridging",
  "settling",
]);

/** Copy shared by the timeline and Activity once payment is known. */
export function describeFillDelay(
  elapsedMs: number,
  expectedFillSeconds?: number,
): Pick<SwapStateCopy, "detail" | "detailExpiresInMs" | "support"> {
  const overdueAt = fillOverdueThresholdMs(expectedFillSeconds);
  const stuckAt = Math.max(STUCK_THRESHOLD_MS, overdueAt);
  if (elapsedMs >= stuckAt) return { detail: STUCK, support: STUCK };
  if (elapsedMs >= overdueAt) {
    return { detail: SLOW, detailExpiresInMs: stuckAt - elapsedMs };
  }
  return { detailExpiresInMs: overdueAt - elapsedMs };
}

/**
 * Describe a swap's state for the order view. Returns null for pre-submit states
 * (idle/pending/quoting/quoted/signing) that never show in the settled feed.
 */
export function describeSwapState(
  status: IntentStatus,
  input: SwapStateInput = {},
): SwapStateCopy | null {
  const { expectedFillSeconds, destChainName, elapsedMs, amount, refundReason } = input;
  const dest = destChainName ?? "the destination chain";
  const inFlight = IN_FLIGHT.has(status);
  const fillElapsed = input.fillElapsedMs;
  const settled = input.hasSettlementReceipt === true || input.substatus === "filled";
  const funded =
    settled || hasPaymentProgress(status, input.substatus) || fillElapsed !== undefined;
  if (
    status === "awaiting_deposit" ||
    (status === "signing" && input.rampRecovery) ||
    (status === "executing" && !funded)
  ) {
    return { tone: "progress", headline: settled ? `Settling on ${dest}` : WAITING_FOR_PAYMENT };
  }
  const quoteWindowMs = quotedFillWindowMs(expectedFillSeconds);
  const age = elapsedMs ?? 0;
  const deliveredStuck = inFlight && settled && age >= DELIVERED_STUCK_THRESHOLD_MS;

  let progressDetail: Pick<SwapStateCopy, "detail" | "detailExpiresInMs" | "support"> = {};
  if (deliveredStuck) {
    progressDetail = { detail: DELIVERED_STUCK, support: DELIVERED_STUCK };
  } else if (inFlight && funded && !settled) {
    // Older and server-only rows have an age but no confirmed fill clock.
    // Keep escalation available without presenting a quote countdown.
    progressDetail = describeFillDelay(fillElapsed ?? age, expectedFillSeconds);
    if (fillElapsed !== undefined && quoteWindowMs !== undefined && !progressDetail.detail) {
      progressDetail.detail = `Est. ${expectedFillSeconds}s`;
    }
  }

  switch (status) {
    case "executing":
      return { tone: "progress", headline: "Payment received -- settling", ...progressDetail };
    case "bridging":
      return { tone: "progress", headline: `Bridging to ${dest}`, ...progressDetail };
    case "settling":
      if (isAwaitingRecipient(status, input.substatus)) {
        return { tone: "progress", headline: AWAITING_RECIPIENT };
      }
      return { tone: "progress", headline: `Settling on ${dest}`, ...progressDetail };
    case "completed":
      return { tone: "success", headline: "Complete" };
    case "refunded": {
      const target = input.refundAddress
        ? truncateAddress(input.refundAddress)
        : input.depositRoute
          ? null
          : "the sending wallet";
      return {
        tone: "refund",
        headline: amount
          ? `Refunded -- ${amount}${target ? ` returned to ${target}` : ""}`
          : `Refunded${target ? ` to ${target}` : ""}`,
        detail: target
          ? (refundReason ?? undefined)
          : `${refundReason ? `${refundReason} ` : ""}Sent from an exchange? Contact it if not credited.`,
      };
    }
    case "failed":
      return { tone: "error", headline: "Swap failed" };
    case "expired":
      return { tone: "neutral", headline: "Quote expired before it was signed" };
    default:
      // idle | pending | quoting | quoted | signing
      return null;
  }
}
