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
import { minimumPayout } from "../peer/marketRate.js";
import { isPayoutCurrency } from "../peer/payouts.js";
import { formatTokenAmount } from "../../utils/format.js";
import { diagCode, type DiagReport } from "../../lib/diagnostics.js";
import type { DiagCode } from "@xochi/widget-lib";
import { shortAmount } from "../../components/ActivityRow.js";
import type { StepState } from "../../components/StepProgress.js";
import type { OfframpStage } from "./localOfframps.js";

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

/** An approximate fiat amount, always marked so it never reads as exact. Cents
 *  have two digits; a whole amount has none. */
export function formatEstimate(atomic: string, currency: string, decimals: number): string {
  return `≈ ${formatFiat(atomic, currency, decimals).replace(/\.\d(?= )/, "$&0")}`;
}

/** Rounded down to cents. */
export function formatFiat(atomic: string, currency: string, decimals: number): string {
  return `${formatTokenAmount(BigInt(atomic), decimals, 2)} ${currency}`;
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
export function payeeError(value: string, rail?: string): string | undefined {
  const v = value.trim();
  // A lone "@" or "$" is the app's prefix with no handle.
  if (v === "" || v === "@" || v === "$") return "Enter your account";
  if (v.length > 256) return "Too long";
  // Control and format characters (zero-width, right-to-left) hide in what is shown.
  if (/[\p{Cc}\p{Cf}]/u.test(v)) return "Invalid characters";
  // An email, a link or a name is no Wisetag; its own @ comes first.
  if (rail === "wise" && /[\s/]|.@/.test(v)) return "Use your Wisetag";
  // Peer takes nearly anything after the `$` (an email, a name, a link), so stop those here.
  if (rail === "chime" && /[^!-~]|[@/:]|\$.*\$/.test(v)) return "Invalid characters";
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
  if (code === "approval_rejected") return "Nothing deposited.";
  return "Peer declined.";
}

export const WALLET_ACTION_LABELS: Record<MakerWalletAction, string> = {
  approve_usdc: "Allow USDC",
  create_deposit: "Deposit",
  withdraw_unmatched: "Withdraw",
};

/** Phases where unmatched USDC may still be in escrow. */
export function canWithdraw(snapshot: RampSnapshot, phase: MakerPhase | undefined): boolean {
  return (
    !snapshot.terminal &&
    snapshot.peer.state === "processing" &&
    (phase === "awaiting_buyer" || phase === "matched" || phase === "delivering")
  );
}

/** With no buyer matched for this long, the wait is shown as slow. */
export const CASH_OUT_SLOW_MS = 30 * 60_000;

/** The cash-out's four segments: deposit, buyer, payment, paid. */
export const CASH_OUT_STEPS = 4;

export interface CashOutProgress {
  step: number;
  state: StepState;
  label: string;
  /** Deposited USDC already paid out, 0 to 1, from the chain. */
  fraction?: number;
  /** How long this has run is worth showing. */
  timed: boolean;
}

/** An order's USDC, atomic: what the last two hold is not in every read. */
interface OrderAmounts {
  deposited: string;
  filled: string;
  withdrawable?: string;
  withdrawn?: string;
}

const paidOf = ({ filled, deposited }: OrderAmounts, show = usdcDecimal): string =>
  `${show(filled)} of ${show(deposited)} paid`;

/** The longest split that keeps one line beside the time on a 360 px screen. */
const SPLIT_LINE_MAX = 32;

/** "10 of 25 paid · 10 to withdraw": a split order's sums, on one line. */
function splitLine(amounts: OrderAmounts): string {
  const line = (show: (atomic: string) => string) => {
    const rest =
      BigInt(amounts.withdrawable ?? 0) > 0n
        ? `${show(amounts.withdrawable!)} to withdraw`
        : BigInt(amounts.withdrawn ?? 0) > 0n
          ? `${show(amounts.withdrawn!)} withdrawn`
          : undefined;
    return [paidOf(amounts, show), rest].filter(Boolean).join(" · ");
  };
  const exact = line(usdcDecimal);
  return exact.length <= SPLIT_LINE_MAX
    ? exact
    : line((atomic) => shortAmount(usdcDecimal(atomic)));
}

/**
 * Where a deposited cash-out is, from S5's phase only. `elapsedMs` counts from
 * the order's start: Peer gives no buyer estimate, so it never becomes one.
 */
export function cashOutProgress(
  phase: MakerPhase | undefined,
  elapsedMs: number,
  amounts?: OrderAmounts,
): CashOutProgress {
  switch (phase) {
    case "delivered": {
      // Short of the deposit with nothing left in it: Peer kept a leftover.
      const short =
        amounts !== undefined &&
        BigInt(amounts.filled) + BigInt(amounts.withdrawn ?? 0) < BigInt(amounts.deposited);
      return { step: 3, state: "done", label: short ? paidOf(amounts) : "Paid", timed: false };
    }
    case "returned":
      return {
        step: 1,
        state: "stopped",
        label: amounts && BigInt(amounts.filled) > 0n ? paidOf(amounts) : "Withdrawn",
        timed: false,
      };
    case "delivering": {
      const deposited = Number(amounts?.deposited ?? 0);
      const filled = Number(amounts?.filled ?? 0);
      return {
        step: 2,
        state: "running",
        label: amounts && deposited > 0 ? splitLine(amounts) : "Partly paid",
        ...(deposited > 0 ? { fraction: filled / deposited } : {}),
        timed: true,
      };
    }
    case "matched":
      return { step: 2, state: "running", label: "Buyer is paying you", timed: true };
    case "awaiting_buyer":
      return elapsedMs >= CASH_OUT_SLOW_MS
        ? { step: 1, state: "slow", label: "Still finding a buyer", timed: true }
        : { step: 1, state: "running", label: "Finding a buyer", timed: true };
    default:
      return { step: 0, state: "waiting", label: "Deposit in wallet", timed: false };
  }
}

const UNCONFIRMED: Record<MakerWalletAction, { label: string; detail: string }> = {
  approve_usdc: { label: "Approval unconfirmed", detail: "Nothing is resent." },
  create_deposit: { label: "Deposit unconfirmed", detail: "Don’t deposit again." },
  withdraw_unmatched: { label: "Withdrawal unconfirmed", detail: "Don’t withdraw again." },
};

/**
 * The whole order as one bar and at most one line under it. The leg's own
 * outcome comes before the phase: an unconfirmed step never reads as progress.
 */
export function orderProgress(order: {
  snapshot: RampSnapshot;
  phase?: MakerPhase;
  reason?: MakerReason;
  estimate?: MakerEstimate;
  amounts?: OrderAmounts;
  nextAction?: MakerWalletAction;
  pendingAction?: MakerWalletAction;
  stage?: OfframpStage;
  elapsedMs: number;
}): CashOutProgress & { detail?: string } {
  const { snapshot, phase, reason, estimate, amounts, nextAction, pendingAction, stage } = order;
  const leg = snapshot.peer;
  if (estimate) {
    const { receive } = estimate;
    const figure =
      receive.asset.kind === "fiat"
        ? formatEstimate(receive.atomic, receive.asset.currency, receive.asset.decimals)
        : formatUsdc(receive.atomic);
    const { asset } = receive;
    // EUR and GBP follow the market: the new floor is part of what is confirmed.
    const least =
      asset.kind === "fiat" && isPayoutCurrency(asset.currency)
        ? minimumPayout(asset.currency, receive.atomic)
        : undefined;
    const floor =
      asset.kind === "fiat" && least !== undefined
        ? ` Minimum ${formatFiat(least, asset.currency, asset.decimals).replace(` ${asset.currency}`, "")}.`
        : "";
    return {
      step: 0,
      state: "waiting",
      label: "Estimate changed",
      detail: `Now ${figure}.${floor} Nothing sent.`,
      timed: false,
    };
  }
  if (leg.state === "in_doubt")
    return {
      step: pendingAction === "withdraw_unmatched" ? 1 : 0,
      state: "doubt",
      // No deposit step was handed out yet: whatever is unconfirmed is not a deposit.
      ...UNCONFIRMED[
        pendingAction ?? (stage === "before_deposit" ? "approve_usdc" : "create_deposit")
      ],
      timed: false,
    };
  if (snapshot.terminal && leg.partial_result)
    return {
      step: 2,
      state: "stopped",
      label: "Partly paid, rest returned",
      detail: formatMixedCashOut(
        leg.partial_result.filled_atomic,
        leg.partial_result.returned_atomic,
      ),
      timed: false,
    };
  if (nextAction === "withdraw_unmatched" && leg.state === "action_required")
    return { step: 1, state: "waiting", label: "Withdraw in wallet", timed: false };
  if (phase !== undefined) return cashOutProgress(phase, order.elapsedMs, amounts);
  if (leg.state === "failed")
    return {
      step: 0,
      state: "failed",
      label: leg.failure_code === "approval_rejected" ? "Declined in wallet" : "Not deposited",
      detail: failureText(leg.failure_code, reason),
      timed: false,
    };
  if (leg.state === "processing")
    return { step: 0, state: "running", label: "Depositing", timed: false };
  return {
    step: 0,
    state: "waiting",
    label: nextAction === "create_deposit" ? "Deposit in wallet" : "Allow USDC in wallet",
    timed: false,
  };
}
