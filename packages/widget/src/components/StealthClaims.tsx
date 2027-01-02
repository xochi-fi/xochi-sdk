/**
 * StealthClaims
 *
 * Displays claimable stealth payments found by scanning ERC-5564 announcements.
 * Users can scan for payments, view details, and claim (gasless via Pimlico).
 *
 * Item 416 stage 0: a claim pays a fresh private address of the user's own keys by
 * default; "My wallet" is the opt-in, with one warning line. Claim all is spaced out
 * at random ("Claiming privately…"); "Claim all now" is the opt-in, with one warning
 * line. Every string the owner signed off on is in {@link CLAIM_COPY}.
 *
 * Item 533: an already-claimed payment with a balance left sits under "Leftovers",
 * each with a "Sweep leftovers" action to the same destination a claim would pay,
 * or one short line when the service will not sweep it.
 */

import { useLayoutEffect, useRef, useState, type Ref, type RefObject } from "react";
import { tokenLabel, CHAIN_NAMES } from "@xochi/client";
import { listedTokenInfo } from "../lib/tokenInfo.js";
import { announcedPayout, ERC5564_NATIVE_TOKEN } from "@xochi/signer";
import { CHAIN_ICONS } from "../assets/chains/index.js";
import type { ChainId } from "../types/intent.js";
import { formatTokenAmount } from "../utils/format.js";
import { StealthArrival } from "./StealthArrival.js";
import { TokenIcon } from "./TokenIcon.js";
import {
  CLAIM_ALREADY_CLAIMED,
  CLAIM_BALANCE_SHORT,
  CLAIM_BALANCE_UNREAD,
  SWEEP_FAILURE_LINES,
  SWEEP_TRY_AGAIN,
  actionableClaims,
  type ClaimAllOptions,
  type ClaimAllProgress,
  type ClaimBlock,
  type ClaimDestination,
  type ClaimResult,
  type SweepBlock,
  type SweepResult,
} from "../hooks/useStealthClaim.js";
import type {
  ArrivingPayment,
  ChainStealthPayment,
  HeldPayment,
} from "../hooks/useStealthScanner.js";
import { describeWaiting, type WaitingPayout } from "../lib/waitingPayouts.js";
import { heldId, type TokenInfo } from "../pages/send/stealth/rows.js";
import { ShortAddress } from "../pages/send/stealth/ShortAddress.js";
import type { SaleRow } from "../pages/send/stealth/cashout/saleRows.js";
import { SalesUnchecked } from "../pages/send/stealth/cashout/SalesUnchecked.js";
import { StealthRowItem } from "../pages/send/stealth/StealthRowItem.js";
import { STEALTH_SIGN_WARNING } from "../pages/trade/settlementCopy.js";

/** Item 416 strings: short on purpose. Listed in the PR for the owner. */
import { hasStealthSponsorPath } from "../hooks/useStealthScanner.js";
import { STEALTH_IDENTITY_ACTION_COPY } from "../lib/stealthIdentityCopy.js";
import { belowAnnouncedPayout } from "../lib/stealthPaymentAmount.js";

const CLAIM_GUIDE =
  "https://github.com/xochi-fi/xochi-sdk/blob/main/docs/guides/claim-without-xochi.md";

export const CLAIM_COPY = {
  sendTo: "Send to",
  private: "Private address",
  wallet: "My wallet",
  walletWarning: "Links this payment to your wallet.",
  claimAll: (n: number) => `Claim all (${n})`,
  claimAllNow: "Claim all now",
  claimAllNowWarning: "Claims sent together can be linked.",
  claimingPrivately: "Claiming privately…",
  claimingNow: "Claiming…",
  left: (n: number | string) => `${n} left`,
  stop: "Stop",
  held: "Held privately",
  arriving: (n: number) => (n === 1 ? "Payment arriving" : `${n} payments arriving`),
  alreadyClaimed: "Already claimed",
  belowAnnounced:
    "Less than this payment's amount is here, so it can't be claimed with sponsorship. Use the standalone Stealth claim CLI.",
  leftover: "What is left here is not part of the payment.",
  // Item 533, owner-approved.
  leftovers: "Leftovers",
  cantClaim: "Can't be claimed here.",
  recordMissing: "Payment record missing.",
  notIndexed: "Not indexed yet.",
  reverted: "Claim reverted. Nothing moved.",
  // Item 533 (full sweep), owner-approved.
  sweepLeftovers: "Sweep leftovers",
  swept: "Swept",
  tooLittleToSweep: "Too little to sweep.",
  nothingToSweep: "Nothing to sweep.",
} as const;

/** The existing row label for a balance the scan could not read. */
const BALANCE_UNAVAILABLE = "Balance unavailable";
/** The existing line for a claim sent and not confirmed yet. */
const SENT_NOT_CONFIRMED =
  "Sent, not confirmed. It may still land; scan again before claiming again.";

/** Why a leftovers row offers no sweep, as one short line. */
const SWEEP_BLOCK_LINE: Record<SweepBlock, string> = {
  below_minimum: CLAIM_COPY.tooLittleToSweep,
  nothing_to_move: CLAIM_COPY.nothingToSweep,
  requires_claim: CLAIM_COPY.cantClaim,
};

/** The existing retry label, reused for a row that a fresh scan can fix. */
const RETRY_SCAN = "Retry scan";

/** A row's last claim result as one short line, and whether a rescan is its next step. */
function resultLine(
  result: Pick<ClaimResult, "error" | "errorCategory">,
): { text: string; rescan: boolean } | null {
  switch (result.errorCategory) {
    case "claim_not_indexed":
      return { text: CLAIM_COPY.notIndexed, rescan: true };
    case "claim_reverted":
      return { text: CLAIM_COPY.reverted, rescan: true };
    case CLAIM_BALANCE_UNREAD:
      return { text: BALANCE_UNAVAILABLE, rescan: true };
    // The balance fell below the payment between the read and the prepare.
    case "claim_payout_balance_short":
      return { text: CLAIM_BALANCE_SHORT, rescan: true };
    case "claim_sweep_requires_claim":
      return { text: CLAIM_COPY.cantClaim, rescan: false };
    case "claim_sweep_below_minimum":
      return { text: CLAIM_COPY.tooLittleToSweep, rescan: false };
    case "claim_sweep_nothing_to_move":
      return { text: CLAIM_COPY.nothingToSweep, rescan: false };
    default:
      // `claim_sweep_unavailable` and the rest: the server's own line.
      return result.error ? { text: result.error, rescan: false } : null;
  }
}

/**
 * A failed sweep's line. Only the hook's fixed lines are shown as they are;
 * any other text (a host's own `onSweepLeftovers`, a future path) becomes the
 * generic retry line, so no raw error text reaches the row.
 */
function sweepResultLine(result: SweepResult): { text: string; rescan: boolean } | null {
  const error =
    result.error !== undefined && SWEEP_FAILURE_LINES.has(result.error)
      ? result.error
      : SWEEP_TRY_AGAIN;
  return resultLine({ error, errorCategory: result.errorCategory });
}

/** The standalone-claim line for a row the sponsored claim cannot move. */
function cliLine(payment: ChainStealthPayment, block: ClaimBlock | null): string {
  if (belowAnnouncedPayout(payment)) return CLAIM_COPY.belowAnnounced;
  if (block === "record_missing") return CLAIM_COPY.recordMissing;
  if (block === "cant_claim") return CLAIM_COPY.cantClaim;
  return STEALTH_IDENTITY_ACTION_COPY.cliFallback;
}

/**
 * What stands between the user and a scan. Every action is one click: signing
 * in (the announcements index is session-gated) and deriving the keys (first
 * setup on this device, or unlocking keys that live only in memory) both run
 * before the scan they lead to.
 */
export type ClaimsAction =
  | "scan"
  | "set-up"
  | "unlock"
  | "sign-in"
  | "sign-in-and-set-up"
  | "sign-in-and-unlock";

/** What the action is waiting on, if anything. */
export type ClaimsBusy = "signing" | "scanning" | null;

/** The actions whose click asks for the Stealth key-derivation signature. */
const SIGNS_STEALTH_KEY: ReadonlySet<ClaimsAction> = new Set([
  "set-up",
  "unlock",
  "sign-in-and-set-up",
  "sign-in-and-unlock",
]);

const ACTION_COPY: Record<
  ClaimsAction,
  { label: string; title: string; toClaim: string; idle: string | null }
> = {
  scan: {
    label: "Scan",
    title: "Scan for incoming payments",
    toClaim: "Scan to claim.",
    idle: null,
  },
  "set-up": {
    label: "Set up and scan",
    title: "Sign with the wallet to set up the stealth keys, then scan",
    toClaim: "Sign to set up Stealth and claim.",
    idle: "Sign once to set up Stealth and look for payments sent to you.",
  },
  unlock: {
    label: "Unlock and scan",
    title: "Sign with the wallet to unlock the stealth keys, then scan",
    toClaim: "Sign to unlock and claim.",
    idle: "Keys locked. Sign to unlock and look for payments sent to you.",
  },
  "sign-in": {
    label: "Sign in to scan",
    title: "Sign in with the wallet to look for incoming payments",
    toClaim: "Sign in to claim.",
    idle: null,
  },
  "sign-in-and-set-up": {
    label: "Sign in and set up",
    title: "Sign in, then sign to set up the stealth keys, then scan",
    toClaim: "Sign in and set up Stealth to claim.",
    idle: null,
  },
  "sign-in-and-unlock": {
    label: "Sign in and unlock",
    title: "Sign in, then sign to unlock the stealth keys, then scan",
    toClaim: "Sign in and unlock to claim.",
    idle: "Keys locked. Sign in and unlock them to look for payments sent to you.",
  },
};

interface StealthClaimsProps {
  payments: ChainStealthPayment[];
  isClaiming: boolean;
  /**
   * The in-progress claim was sent and is waiting to be mined; it is being
   * checked on, not failed. Shown as a pending state, never as an error.
   */
  isConfirming?: boolean;
  action: ClaimsAction;
  busy: ClaimsBusy;
  onAction: () => void;
  walletAddress: string | undefined;
  error: string | null;
  scanError: string | null;
  authority: object;
  /** A scan has completed this session (drives the honest empty state) */
  hasScanned: boolean;
  /**
   * Payouts the server already holds as claimable for this wallet, shown
   * before any key is unlocked or any scan has run.
   */
  waiting: readonly WaitingPayout[];
  onClaim: (payment: ChainStealthPayment, destination: ClaimDestination) => Promise<ClaimResult>;
  onClaimAll: (
    destination: ClaimDestination,
    options?: ClaimAllOptions,
  ) => Promise<{ claimed: number; failed: number; pending: number }>;
  /** Funds at the user's own restealth addresses. */
  held?: readonly HeldPayment[];
  /** Whether a held row can be sent (its status when not now); null offers nothing. */
  heldSendable?: (row: HeldPayment) => { status: string | null; cashOut?: boolean } | null;
  onSendHeld?: (row: HeldPayment) => void;
  onCashOutHeld?: (row: HeldPayment) => void;
  /** Open cash-outs of held payments. */
  sales?: readonly SaleRow[];
  /** An open cash-out may be missing from `sales`. */
  salesUnchecked?: boolean;
  onRetrySales?: () => void;
  /** The title: takes focus when the user comes back here. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** Payments announced and not final yet. */
  arriving?: readonly ArrivingPayment[];
  arrivalFor?: (payment: ChainStealthPayment, action: "claim") => ArrivingPayment | undefined;
  claimAllProgress?: ClaimAllProgress | null;
  requiresClaimCli?: (payment: ChainStealthPayment) => boolean;
  /** Why the service refused this payment for good this session (`useStealthClaim`). */
  claimBlock?: (payment: ChainStealthPayment) => ClaimBlock | null;
  isAlreadyClaimed?: (payment: ChainStealthPayment) => boolean;
  onStopClaimAll?: () => void;
  /** Sweep an already-claimed payment's leftovers (`useStealthClaim`); no action without it. */
  onSweepLeftovers?: (
    payment: ChainStealthPayment,
    destination: ClaimDestination,
  ) => Promise<SweepResult>;
  /** Why the service will not sweep this payment's account as it stands. */
  sweepBlock?: (payment: ChainStealthPayment) => SweepBlock | null;
}

function tokenInfo(token: string, chainId: number): TokenInfo | undefined {
  const lower = token.toLowerCase();
  return lower === ERC5564_NATIVE_TOKEN
    ? { symbol: "ETH", decimals: 18 }
    : listedTokenInfo(lower, chainId);
}

function tokenAmount(amount: bigint, token: string, chainId: number): string | null {
  const info = tokenInfo(token, chainId);
  return info
    ? `${formatTokenAmount(amount, info.decimals, info.decimals)} ${tokenLabel(info.symbol)}`
    : null;
}

function networkName(chainId: number): string {
  return CHAIN_NAMES[chainId as ChainId] ?? `Network ${chainId}`;
}

/** "Already claimed · 0.01 USDC left · Base" (the amount is dropped when unknown). */
function leftoverLine(payment: ChainStealthPayment): string {
  const token = payment.tokenAddress ?? announcedPayout(payment)?.token;
  const formatted = token
    ? tokenAmount(BigInt(payment.amount ?? "0"), token, payment.chainId)
    : null;
  return [
    CLAIM_COPY.alreadyClaimed,
    ...(formatted ? [CLAIM_COPY.left(formatted)] : []),
    networkName(payment.chainId),
  ].join(" · ");
}

function PaymentAddress({ address }: { address: string }) {
  const [feedback, setFeedback] = useState("");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setFeedback("Copied");
    } catch {
      setFeedback("Select the address to copy it.");
    }
  };

  return (
    <details className="stealth-claim-address">
      <summary>Payment details</summary>
      <span>One-time address</span>
      <code className="stealth-claim-addr">{address}</code>
      <button type="button" className="send-secondary" onClick={() => void copy()}>
        Copy address
      </button>
      <span role="status">{feedback}</span>
    </details>
  );
}

function groupPayments(payments: ChainStealthPayment[]) {
  const groups = new Map<
    string,
    {
      chainId: number;
      symbol: string;
      decimals: number | undefined;
      payments: ChainStealthPayment[];
    }
  >();
  for (const payment of payments) {
    const token = (payment.tokenAddress ?? announcedPayout(payment)?.token)?.toLowerCase();
    const key = `${payment.chainId}:${token ?? ""}`;
    const group = groups.get(key);
    if (group) {
      group.payments.push(payment);
      continue;
    }
    const tokenInfo =
      token === ERC5564_NATIVE_TOKEN
        ? { symbol: "ETH", decimals: 18 }
        : token && listedTokenInfo(token, payment.chainId);
    groups.set(key, {
      chainId: payment.chainId,
      symbol: tokenInfo ? tokenInfo.symbol : "Unknown asset",
      decimals: tokenInfo ? tokenInfo.decimals : undefined,
      payments: [payment],
    });
  }
  return groups;
}

/**
 * Whether the element scrolls inside its own box (the claims list on a phone,
 * phone.css): only then is it a labelled keyboard stop.
 */
function useScrolls(ref: RefObject<HTMLElement | null>): boolean {
  const [scrolls, setScrolls] = useState(false);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const check = () => setScrolls(element.scrollHeight > element.clientHeight + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(check);
    observer.observe(element);
    for (const child of Array.from(element.children)) observer.observe(child);
    return () => observer.disconnect();
  });
  return scrolls;
}

export function StealthClaims({
  payments,
  isClaiming,
  isConfirming = false,
  action,
  busy,
  onAction,
  walletAddress,
  error,
  scanError,
  authority,
  hasScanned,
  waiting,
  onClaim,
  onClaimAll,
  held = [],
  heldSendable,
  onSendHeld,
  onCashOutHeld,
  sales = [],
  salesUnchecked = false,
  onRetrySales,
  titleRef,
  arriving = [],
  arrivalFor,
  claimAllProgress = null,
  requiresClaimCli,
  claimBlock,
  isAlreadyClaimed,
  onStopClaimAll,
  onSweepLeftovers,
  sweepBlock,
}: StealthClaimsProps) {
  const list = useRef<HTMLDivElement>(null);
  const listScrolls = useScrolls(list);
  const [toWallet, setToWallet] = useState(false);
  const [claimAllNow, setClaimAllNow] = useState(false);
  const scopeRef = useRef(authority);
  scopeRef.current = authority;
  const paymentsRef = useRef(payments);
  paymentsRef.current = payments;
  const [claimingPayment, setClaimingPayment] = useState<ChainStealthPayment | null>(null);
  const [claimResults, setClaimResults] = useState(new Map<ChainStealthPayment, ClaimResult>());
  const [resultAuthority, setResultAuthority] = useState(authority);
  const [sweepResults, setSweepResults] = useState(new Map<ChainStealthPayment, SweepResult>());
  if (resultAuthority !== authority) {
    setResultAuthority(authority);
    setClaimingPayment(null);
    setClaimResults(new Map());
    setSweepResults(new Map());
  }
  const operationRef = useRef<object | null>(null);

  const handleClaim = async (payment: ChainStealthPayment) => {
    if (!walletAddress || scopeRef.current !== authority || !paymentsRef.current.includes(payment))
      return;
    const operation = {};
    operationRef.current = operation;
    setClaimingPayment(payment);
    const result = await onClaim(payment, toWallet ? walletAddress : "private");
    if (
      scopeRef.current !== authority ||
      operationRef.current !== operation ||
      (!result.success && !paymentsRef.current.includes(payment))
    )
      return;
    setClaimResults((prev) => new Map(prev).set(payment, result));
    setClaimingPayment(null);
  };

  const handleSweep = async (payment: ChainStealthPayment) => {
    if (
      !onSweepLeftovers ||
      !walletAddress ||
      scopeRef.current !== authority ||
      !paymentsRef.current.includes(payment)
    )
      return;
    const operation = {};
    operationRef.current = operation;
    setClaimingPayment(payment);
    const result = await onSweepLeftovers(payment, toWallet ? walletAddress : "private");
    if (scopeRef.current !== authority || operationRef.current !== operation) return;
    setSweepResults((prev) => new Map(prev).set(payment, result));
    setClaimingPayment(null);
  };

  const handleClaimAll = async () => {
    if (!walletAddress || scopeRef.current !== authority) return;
    await onClaimAll(toWallet ? walletAddress : "private", { now: claimAllNow });
  };

  // Something is known to be waiting: either this session's scan found it, or
  // the server already holds a claimable settlement for this wallet, which a
  // returning user with locked keys sees before signing anything.
  const isTerminal = (payment: ChainStealthPayment) =>
    isAlreadyClaimed?.(payment) === true ||
    claimResults.get(payment)?.errorCategory === CLAIM_ALREADY_CLAIMED;
  const actionableCount = actionableClaims(payments, {
    requiresClaimCli: (payment) =>
      requiresClaimCli?.(payment) === true ||
      claimResults.get(payment)?.errorCategory === "claim_cli_required",
    isAlreadyClaimed: isTerminal,
  }).length;
  // Already claimed, with something left at the address: not a payment row.
  const isLeftover = (payment: ChainStealthPayment) =>
    isTerminal(payment) && payment.amount !== undefined && BigInt(payment.amount) > 0n;
  const listed = payments.filter((payment) => !isLeftover(payment));
  const leftovers = payments.filter(isLeftover);
  // A leftovers row the service may still sweep: the destination choice applies to it.
  const canSweep = (payment: ChainStealthPayment) =>
    onSweepLeftovers !== undefined &&
    hasStealthSponsorPath(payment) &&
    sweepBlock?.(payment) == null &&
    sweepResults.get(payment)?.success !== true;
  const sweepable = leftovers.filter(canSweep).length;
  const waitingCount =
    payments.length > 0 ? actionableCount : hasScanned || arriving.length > 0 ? 0 : waiting.length;
  const hasWaiting = waitingCount > 0;
  const copy = ACTION_COPY[action];
  const waitingLine =
    payments.length === 0 && !hasScanned && !arriving.length ? describeWaiting(waiting) : null;
  const settledResults = [...claimResults].filter(
    ([payment, result]) => result.success && !payments.includes(payment),
  );
  // A full-balance claim moves more than announced by design (checked equal to the
  // live balance); only an exact claim that moved another amount disagrees.
  const payoutDiffers = (result: ClaimResult) =>
    !!result.payout &&
    !result.payout.fullBalance &&
    result.payout.amount !== result.payout.announcedAmount;
  const payoutDisagrees = settledResults.some(([, result]) => payoutDiffers(result));
  const isScanning = busy === "scanning";
  const arrivalRows = new Map(
    listed.flatMap((payment) => {
      if (
        action !== "scan" ||
        isTerminal(payment) ||
        requiresClaimCli?.(payment) ||
        !hasStealthSponsorPath(payment) ||
        claimResults.has(payment) ||
        claimingPayment === payment
      )
        return [];
      const row = arrivalFor?.(payment, "claim");
      // A token outside this host’s list keeps the original claim path.
      if (row?.status === "ready" && (!row.token || !tokenInfo(row.token, row.chainId))) return [];
      return row ? [[payment, row] as const] : [];
    }),
  );
  const heldShown = held.length + sales.length > 0 || salesUnchecked;
  const inlineCheck = action === "scan" && arriving.length > 0 && payments.length === 0;
  const singleArrival = payments.length === 1 && arrivalRows.size === 1 && !arriving.length;
  const canRetry = scanError !== null && action === "scan";
  const coverage = isScanning
    ? "Scanning for Stealth payments…"
    : scanError
      ? "Scan incomplete. Some payments or balances may be unavailable."
      : hasScanned
        ? payments.length === 0
          ? arriving.length > 0
            ? CLAIM_COPY.arriving(arriving.length)
            : heldShown
              ? null
              : "No stealth payments found"
          : "Scan complete for supported Stealth networks."
        : (copy.idle ?? "Stealth funds have not been scanned in this session.");

  return (
    <section
      aria-label="Stealth funds"
      className={`stealth-claims${hasWaiting ? " stealth-claims--waiting" : ""}`}
    >
      <div className="section-header">
        <h2 className="section-title" ref={titleRef}>
          Stealth funds
          {hasWaiting && !singleArrival && (
            <span className="stealth-claims-badge" aria-label={`${waitingCount} waiting to claim`}>
              {waitingCount} claimable
            </span>
          )}
        </h2>
        {!inlineCheck && (
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={onAction}
            disabled={busy !== null || isClaiming}
            title={copy.title}
          >
            {isScanning
              ? "Scanning..."
              : busy !== null
                ? "..."
                : canRetry
                  ? "Retry scan"
                  : copy.label}
          </button>
        )}
      </div>

      {((!inlineCheck && !singleArrival) || scanError) && (
        <p className="stealth-claims-waiting" role="status">
          {coverage}
          {SIGNS_STEALTH_KEY.has(action) && !isScanning && ` ${STEALTH_SIGN_WARNING}`}
        </p>
      )}

      {waitingLine !== null && (
        <p className="stealth-claims-waiting">
          {waitingLine}. {copy.toClaim}
        </p>
      )}
      {settledResults.length > 0 && (
        <p className="stealth-claims-waiting" role="status">
          {settledResults.length === 1
            ? "Payment claimed."
            : `${settledResults.length} payments claimed.`}
          {payoutDisagrees && " A claimed amount differs from the original announcement."}
        </p>
      )}
      {action === "scan" &&
        arriving.map((row) => (
          <StealthArrival
            key={row.id}
            row={row}
            scanning={isScanning}
            disabled={busy !== null || isClaiming || claimAllProgress !== null}
            onScan={onAction}
          />
        ))}
      {error && (
        <div className="stealth-claims-error" role="alert">
          {error}
        </div>
      )}

      {payments.length > 0 && (
        <>
          {/* Buttons with radio semantics, not native radios: each takes a whole
              44 px tap (the Candidate D layout checks). */}
          {(actionableCount > 0 || sweepable > 0) && (
            <div
              className="stealth-claim-destination"
              role="radiogroup"
              aria-labelledby="stealth-claim-send-to"
            >
              <span id="stealth-claim-send-to">{CLAIM_COPY.sendTo}</span>
              <button
                type="button"
                role="radio"
                aria-checked={!toWallet}
                className="stealth-claim-choice"
                onClick={() => setToWallet(false)}
                disabled={claimAllProgress !== null}
              >
                {CLAIM_COPY.private}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={toWallet}
                className="stealth-claim-choice"
                onClick={() => setToWallet(true)}
                disabled={claimAllProgress !== null || !walletAddress}
              >
                {CLAIM_COPY.wallet}
              </button>
              {toWallet && <p className="stealth-claim-warning">{CLAIM_COPY.walletWarning}</p>}
            </div>
          )}
          {/* Scrolls inside the card on a phone (phone.css): then reachable by keyboard. */}
          <div
            ref={list}
            className={
              singleArrival
                ? "stealth-claims-list stealth-claims-list--arrival"
                : "stealth-claims-list"
            }
            {...(listScrolls
              ? { tabIndex: 0, role: "region", "aria-label": "Claimable payments" }
              : {})}
          >
            {[...groupPayments(listed)].map(([groupId, group]) => {
              const chainId = group.chainId as ChainId;
              const network = CHAIN_NAMES[chainId] ?? `Network ${chainId}`;
              const icon = CHAIN_ICONS[chainId];
              return (
                <section
                  key={groupId}
                  className="stealth-claim-group"
                  aria-label={`${tokenLabel(group.symbol)} on ${network}`}
                >
                  {!group.payments.every((payment) => arrivalRows.has(payment)) && (
                    <h3 className="assets-strip__sym stealth-claim-group-heading">
                      <TokenIcon symbol={group.symbol} className="inline-token-icon" />
                      {tokenLabel(group.symbol)}
                      <span className="assets-strip__chain">
                        {icon && <img src={icon} alt="" className="inline-chain-icon" />}
                        {network}
                      </span>
                    </h3>
                  )}
                  {group.payments.map((payment) => {
                    const id = `${payment.announcement.txHash}-${String(payment.announcement.logIndex)}`;
                    const result = claimResults.get(payment);
                    const claiming = claimingPayment === payment;
                    const terminal = isTerminal(payment);
                    const cliRequired =
                      !hasStealthSponsorPath(payment) ||
                      requiresClaimCli?.(payment) ||
                      result?.errorCategory === "claim_cli_required";
                    // The balance read failed: a scan can read it, a claim cannot.
                    const balanceUnknown = payment.amount === undefined;
                    const amount =
                      payment.amount !== undefined && group.decimals !== undefined
                        ? `${formatTokenAmount(BigInt(payment.amount), group.decimals, group.decimals)} ${tokenLabel(group.symbol)}`
                        : "Balance unavailable";
                    const line =
                      result && !result.success && !result.pending && !cliRequired && !terminal
                        ? resultLine(result)
                        : null;

                    const arrival = arrivalRows.get(payment);
                    if (arrival)
                      return (
                        <div key={id} className="stealth-claim-arrival">
                          <StealthArrival
                            row={arrival}
                            scanning={isScanning}
                            onScan={onAction}
                            disabled={busy !== null || isClaiming || claimAllProgress !== null}
                            action="claim"
                            blockedBy={!walletAddress ? "wallet" : undefined}
                            onReady={
                              walletAddress && !balanceUnknown
                                ? () => void handleClaim(payment)
                                : undefined
                            }
                          />
                          <PaymentAddress address={payment.announcement.stealthAddress} />
                        </div>
                      );
                    return (
                      <div key={id} className="stealth-claim-item">
                        <span className="assets-strip__amt stealth-claim-amount">{amount}</span>
                        <div className="stealth-claim-action">
                          {terminal ? (
                            <span className="stealth-claim-terminal" role="status">
                              {CLAIM_COPY.alreadyClaimed}
                            </span>
                          ) : result?.success ? (
                            <span className="stealth-claim-done" title={result.txHash}>
                              Claimed
                            </span>
                          ) : cliRequired ? (
                            <span role="status">
                              {cliLine(payment, claimBlock?.(payment) ?? null)}{" "}
                              <a href={CLAIM_GUIDE} target="_blank" rel="noreferrer">
                                {STEALTH_IDENTITY_ACTION_COPY.cliGuide}
                              </a>
                            </span>
                          ) : balanceUnknown ? (
                            action === "scan" && (
                              <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                onClick={onAction}
                                disabled={busy !== null || isClaiming}
                              >
                                {RETRY_SCAN}
                              </button>
                            )
                          ) : (
                            <button
                              type="button"
                              className="btn btn--primary btn--sm"
                              onClick={() => handleClaim(payment)}
                              disabled={
                                isClaiming || claiming || isScanning || claimAllProgress !== null
                              }
                            >
                              {claiming ? (isConfirming ? "Confirming..." : "...") : "Claim"}
                            </button>
                          )}
                          {/* Sent and not mined yet is a wait, not a failure: the
                        hook is re-checking the same signed claim, so nothing
                        here invites a second one. */}
                          {claiming && isConfirming && (
                            <span className="stealth-claim-pending" role="status">
                              Sent. Waiting for the network to confirm it.
                            </span>
                          )}
                          {!claiming && result?.pending && (
                            <span
                              className="stealth-claim-pending"
                              role="status"
                              title={result.opHash ? `Operation ${result.opHash}` : undefined}
                            >
                              {SENT_NOT_CONFIRMED}
                            </span>
                          )}
                          {line && (
                            <span className="stealth-claim-reason" role="status">
                              {line.text}
                              {line.rescan && action === "scan" && (
                                <>
                                  {" "}
                                  <button
                                    type="button"
                                    className="btn btn--secondary btn--sm"
                                    onClick={onAction}
                                    disabled={busy !== null || isClaiming}
                                  >
                                    {RETRY_SCAN}
                                  </button>
                                </>
                              )}
                            </span>
                          )}
                          {/* The payout amount is the one field the claim's
                        verification reads but deliberately does not refuse on,
                        so a disagreement has to be visible instead of silent.
                        Normally never rendered: the two figures come from the
                        same solver value. */}
                          {result?.payout && payoutDiffers(result) && (
                            <span
                              className="stealth-claim-err"
                              title={`This payment was announced as ${String(result.payout.announcedAmount)} but the transfer moved ${String(result.payout.amount)}. Check the transaction.`}
                            >
                              amount differs
                            </span>
                          )}
                        </div>
                        <PaymentAddress address={payment.announcement.stealthAddress} />
                      </div>
                    );
                  })}
                </section>
              );
            })}
          </div>

          {leftovers.length > 0 && (
            <details className="stealth-claim-group stealth-claim-leftovers">
              <summary className="assets-strip__sym stealth-claim-group-heading">
                {CLAIM_COPY.leftovers} ({leftovers.length})
              </summary>
              {leftovers.map((payment) => {
                const result = sweepResults.get(payment);
                const block = sweepBlock?.(payment) ?? null;
                const sweeping = claimingPayment === payment;
                const line = block
                  ? { text: SWEEP_BLOCK_LINE[block], rescan: false }
                  : result && !result.success && !result.pending
                    ? sweepResultLine(result)
                    : null;
                return (
                  <div
                    key={`${payment.announcement.txHash}-${String(payment.announcement.logIndex)}`}
                    className="stealth-claim-item"
                  >
                    <span className="assets-strip__amt stealth-claim-amount" role="status">
                      {leftoverLine(payment)}
                    </span>
                    <div className="stealth-claim-action">
                      {result?.success ? (
                        <span className="stealth-claim-done" title={result.txHash}>
                          {CLAIM_COPY.swept}
                        </span>
                      ) : result?.pending && !sweeping ? (
                        <span
                          className="stealth-claim-pending"
                          role="status"
                          title={result.opHash ? `Operation ${result.opHash}` : undefined}
                        >
                          {SENT_NOT_CONFIRMED}
                        </span>
                      ) : (
                        canSweep(payment) && (
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={() => void handleSweep(payment)}
                            disabled={
                              isClaiming || sweeping || isScanning || claimAllProgress !== null
                            }
                          >
                            {sweeping
                              ? isConfirming
                                ? "Confirming..."
                                : "..."
                              : CLAIM_COPY.sweepLeftovers}
                          </button>
                        )
                      )}
                      {line && (
                        <span className="stealth-claim-reason" role="status">
                          {line.text}
                        </span>
                      )}
                    </div>
                    <PaymentAddress address={payment.announcement.stealthAddress} />
                  </div>
                );
              })}
              <span className="stealth-claim-leftover">
                {CLAIM_COPY.leftover}{" "}
                <a href={CLAIM_GUIDE} target="_blank" rel="noreferrer">
                  {STEALTH_IDENTITY_ACTION_COPY.cliGuide}
                </a>
              </span>
            </details>
          )}

          {(actionableCount > 1 || claimAllProgress !== null) &&
            (claimAllProgress ? (
              <div className="stealth-claim-all-row" role="status">
                <span>
                  {claimAllProgress.spaced ? CLAIM_COPY.claimingPrivately : CLAIM_COPY.claimingNow}{" "}
                  {CLAIM_COPY.left(claimAllProgress.remaining)}
                </span>
                {onStopClaimAll && (
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    onClick={onStopClaimAll}
                  >
                    {CLAIM_COPY.stop}
                  </button>
                )}
              </div>
            ) : (
              <div className="stealth-claim-all-row">
                <button
                  type="button"
                  className="btn btn--primary btn--sm stealth-claim-all"
                  onClick={handleClaimAll}
                  disabled={isClaiming || isScanning}
                >
                  {isClaiming
                    ? isConfirming
                      ? "Confirming..."
                      : "Claiming..."
                    : CLAIM_COPY.claimAll(actionableCount)}
                </button>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={claimAllNow}
                  className="stealth-claim-choice stealth-claim-now"
                  onClick={() => setClaimAllNow((now) => !now)}
                >
                  {CLAIM_COPY.claimAllNow}
                </button>
                {claimAllNow && (
                  <p className="stealth-claim-warning">{CLAIM_COPY.claimAllNowWarning}</p>
                )}
              </div>
            ))}
        </>
      )}

      {heldShown && (
        <section className="stealth-claim-group" aria-label={CLAIM_COPY.held}>
          <h3 className="assets-strip__sym stealth-claim-group-heading">{CLAIM_COPY.held}</h3>
          <div className="stealth-send">
            <ul className="stealth-send__rows">
              {sales.map((sale) => (
                <StealthRowItem key={sale.id} {...sale} />
              ))}
              {held.map((row) => {
                const sendable = heldSendable?.(row);
                return (
                  <StealthRowItem
                    key={heldId(row)}
                    chainId={row.chainId}
                    amount={row.amount}
                    info={tokenInfo(row.token, row.chainId)}
                    status={sendable?.status}
                    onSend={sendable && onSendHeld ? () => onSendHeld(row) : undefined}
                    onCashOut={
                      sendable?.cashOut && onCashOutHeld ? () => onCashOutHeld(row) : undefined
                    }
                  >
                    <ShortAddress value={row.address} />
                  </StealthRowItem>
                );
              })}
            </ul>
            {salesUnchecked && <SalesUnchecked onRetry={onRetrySales} />}
          </div>
        </section>
      )}
    </section>
  );
}
