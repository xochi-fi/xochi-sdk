/**
 * Send/payment_app cash-out model: pure functions, no I/O.
 *
 * The order's progress comes only from S5's `orderStatus` (a bounded phase,
 * rebuilt from chain and indexer facts) and the ramp snapshot's leg state. No
 * local field can advance an order. Estimates are approximate by contract
 * (`maker_estimate`); nothing here phrases one as a locked rate or an ETA.
 */

import type { RampPreview, RampSnapshot } from "@xochi/client";
import type { MakerEstimate, MakerPhase, MakerReason, MakerWalletAction } from "../peer/index.js";
import { formatTokenAmount } from "../../utils/format.js";
import { diagCode, type DiagReport } from "../../lib/diagnostics.js";
import type { DiagCode } from "@xochi/widget-lib";

/** Peer's maker deposits settle Base USDC only (six decimals). */
export const USDC_DECIMALS = 6;

export function formatUsdc(atomic: string): string {
  return `${formatTokenAmount(BigInt(atomic), USDC_DECIMALS, USDC_DECIMALS)} USDC`;
}

export function formatMixedCashOut(filled: string, returned: string): string {
  return `${formatUsdc(filled)} cashed out; ${formatUsdc(returned)} returned`;
}

/** Plain decimal USDC for an input field (no grouping), e.g. "25" or "1.5". */
export function usdcDecimal(atomic: string): string {
  const v = atomic.padStart(USDC_DECIMALS + 1, "0");
  const whole = v.slice(0, -USDC_DECIMALS).replace(/^0+(?=\d)/, "");
  const fraction = v.slice(-USDC_DECIMALS).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** An approximate fiat amount, always prefixed so it never reads as exact. */
export function formatEstimate(atomic: string, currency: string, decimals: number): string {
  return `about ${formatTokenAmount(BigInt(atomic), decimals, 2)} ${currency}`;
}

/** Why an amount is over the deployment's per-cash-out canary cap, if it is. */
export function canaryCapError(
  amount: string | undefined,
  cap: string | undefined,
): string | undefined {
  if (amount === undefined || cap === undefined || BigInt(amount) <= BigInt(cap)) return undefined;
  return `Limit: ${formatUsdc(cap)}`;
}

/** Bounded own-account handle: the same limits S5's `setOwnAccount` enforces. */
export function payeeError(value: string): string | undefined {
  const v = value.trim();
  // A lone "@" is the app's prefix with no handle (Peer gets the handle without it).
  if (v === "" || v === "@") return "Enter your account";
  if (v.length > 256) return "Too long";
  if (/[\u0000-\u001f\u007f]/.test(v)) return "Invalid characters";
  return undefined;
}

/** Shown after entry: enough to recognise the account, never the whole handle. */
export function maskPayee(value: string): string {
  const v = value.trim();
  const chars = [...v];
  if (chars.length <= 4) return "•".repeat(Math.max(chars.length, 4));
  return `${chars.slice(0, 2).join("")}${"•".repeat(4)}${chars.slice(-2).join("")}`;
}

/** Seconds left on an estimate, 0 once stale. A stale estimate cannot be submitted. */
export function estimateSecondsLeft(preview: Pick<RampPreview, "expires_at">, now: number): number {
  const at = Date.parse(preview.expires_at);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - now) / 1000)) : 0;
}

/** Every disclosure the preview carries; the user accepts all of them or nothing. */
export function disclosureCodes(preview: Pick<RampPreview, "disclosures">): string[] {
  const d = preview.disclosures;
  return [...d.public_state, ...d.identity_visible_to, ...d.liveness_dependencies];
}

export type ProgressStepId = "deposit" | "awaiting_buyer" | "matched" | "delivering" | "delivered";

export interface ProgressStep {
  id: ProgressStepId;
  label: string;
  state: "done" | "current" | "upcoming";
}

const STEP_LABELS: Record<ProgressStepId, string> = {
  deposit: "Deposited",
  awaiting_buyer: "Awaiting a buyer",
  matched: "Matched",
  delivering: "Payout in progress",
  delivered: "Paid out",
};

const ORDER: ProgressStepId[] = ["deposit", "awaiting_buyer", "matched", "delivering", "delivered"];

/** The forward path. `returned` is shown beside it, not as a step on it. */
export function progressSteps(phase: MakerPhase | undefined): ProgressStep[] {
  const at =
    phase === undefined || phase === "returned" ? -1 : ORDER.indexOf(phase as ProgressStepId);
  return ORDER.map((id, i) => ({
    id,
    label: STEP_LABELS[id],
    state:
      phase === "delivered" || i < at || (id === "deposit" && phase !== undefined)
        ? "done"
        : i === at
          ? "current"
          : "upcoming",
  }));
}

export interface OrderHeadline {
  title: string;
  detail: string;
  tone: "progress" | "done" | "attention";
}

/** The order's headline while changed terms wait for one confirmation. */
export function estimateChangedHeadline(estimate: MakerEstimate): OrderHeadline {
  const { receive } = estimate;
  const figure =
    receive.asset.kind === "fiat"
      ? formatEstimate(receive.atomic, receive.asset.currency, receive.asset.decimals)
      : formatUsdc(receive.atomic);
  return {
    title: "Estimate changed",
    detail: `Now ${figure}. Nothing sent.`,
    tone: "attention",
  };
}

/** One sentence for where the order is, from the phase and the leg state only. */
export function orderHeadline(
  snapshot: RampSnapshot,
  phase: MakerPhase | undefined,
  reason: MakerReason | undefined,
): OrderHeadline {
  const leg = snapshot.peer;
  if (leg.state === "in_doubt")
    return {
      title: "Checking status",
      detail: "Unconfirmed. Check status. Nothing is resent.",
      tone: "attention",
    };
  if (snapshot.terminal && leg.partial_result)
    return {
      title: "Partly paid, rest returned",
      detail: formatMixedCashOut(
        leg.partial_result.filled_atomic,
        leg.partial_result.returned_atomic,
      ),
      tone: "done",
    };
  if (phase === "delivered")
    return {
      title: "Paid out",
      detail: "Order closed",
      tone: "done",
    };
  if (phase === "returned")
    return {
      title: "Returned to wallet",
      detail: "Paid parts stay paid.",
      tone: "done",
    };
  if (phase === "delivering")
    return {
      title: "Partly paid out",
      detail: "Rest is open or withdrawable.",
      tone: "progress",
    };
  if (phase === "matched")
    return {
      title: "Matched",
      detail: "Buyer is paying your account.",
      tone: "progress",
    };
  if (phase === "awaiting_buyer")
    return {
      title: "Awaiting a buyer",
      detail: "Held by Peer. Can pay out in parts.",
      tone: "progress",
    };
  if (leg.state === "failed")
    return {
      title: "Step failed",
      detail: failureText(leg.failure_code, reason),
      tone: "attention",
    };
  return {
    title: "Approve in wallet",
    detail: "Check your wallet",
    tone: "progress",
  };
}

/**
 * The coded report for a refused approval. The order card words the cause
 * (`failureText`) and no notice repeats it, so this is its only diagnostic.
 */
export function approveFailureReport(
  code: string | undefined,
  reason: MakerReason | undefined,
): DiagReport {
  const report = (c: DiagCode): DiagReport => ({ flow: "cashout", stage: "review", code: c });
  if (reason === "setup_required") return report("setup_required");
  if (reason === "quote_expired" || code === "quote_expired") return report("estimate_expired");
  if (reason === "quote_changed" || code === "quote_changed") return report("estimate_changed");
  return report(diagCode(code));
}

function failureText(code: string | undefined, reason: MakerReason | undefined): string {
  if (reason === "active_intent_blocks_withdrawal")
    return "Buyer mid-payment. Withdraw the unmatched part.";
  if (reason === "setup_required" || code === "capability_unavailable")
    return "Finish account setup in Peer. Nothing deposited.";
  if (reason === "quote_expired" || code === "quote_expired")
    return "Estimate expired. Nothing deposited.";
  if (reason === "quote_changed" || code === "quote_changed")
    return "Terms changed. Nothing deposited.";
  if (code === "approval_rejected") return "Declined in wallet";
  return "Peer declined. Check status.";
}

export const WALLET_ACTION_LABELS: Record<MakerWalletAction, string> = {
  approve_usdc: "Allow this USDC",
  create_deposit: "Create deposit",
  withdraw_unmatched: "Withdraw unmatched USDC",
};

/** Phases where unmatched USDC may still be in escrow. */
export function canWithdraw(snapshot: RampSnapshot, phase: MakerPhase | undefined): boolean {
  return (
    !snapshot.terminal &&
    snapshot.peer.state === "processing" &&
    (phase === "awaiting_buyer" || phase === "matched" || phase === "delivering")
  );
}
