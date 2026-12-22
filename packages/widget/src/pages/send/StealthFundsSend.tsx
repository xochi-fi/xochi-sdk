import { useId, useLayoutEffect, useRef, useState } from "react";
import { useAccount, useConfig } from "wagmi";
import { getExplorerTxUrl, getTokenInfoForChain, type SelectableChainId } from "@xochi/client";
import { formatUnits, zeroAddress, type Address } from "viem";
import type {
  ClaimResult,
  ReviewedStealthPayout,
  UseStealthClaimReturn,
} from "../../hooks/useStealthClaim.js";
import type { ChainStealthPayment } from "../../hooks/useStealthScanner.js";
import { CLAIM_COPY } from "../../components/claimCopy.js";
import { classifyRecipientInput } from "../../lib/recipient/index.js";
import { chainName } from "./addressSend.js";
import { lookupSendRecipient, useRecipientDeps } from "./useSendRecipient.js";

export interface StealthFundsSendProps {
  claim: Pick<
    UseStealthClaimReturn,
    | "payments"
    | "held"
    | "settledPayments"
    | "authority"
    | "isClaiming"
    | "isConfirming"
    | "hasScanned"
    | "error"
    | "scanError"
    | "preparePayout"
    | "confirmPayout"
    | "discardPayout"
  >;
  scan: () => void;
  scanning: boolean;
  onConnect?: () => void;
}

function paymentId(payment: ChainStealthPayment): string {
  const { txHash, logIndex } = payment.announcement;
  return `${payment.chainId}:${txHash}:${String(logIndex)}`;
}

const stealthFundsDisclosure =
  "This transfer links the Stealth payment to the destination on-chain.";

export function StealthFundsSend({ claim, scan, scanning, onConnect }: StealthFundsSendProps) {
  const id = useId();
  const config = useConfig();
  const { isConnected, chainId } = useAccount();
  const deps = useRecipientDeps();
  const { discardPayout, authority } = claim;
  const [selected, setSelected] = useState("");
  const [input, setInput] = useState("");
  const [review, setReview] = useState<ReviewedStealthPayout>();
  const [outcome, setOutcome] = useState<{ result: ClaimResult; review: ReviewedStealthPayout }>();
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState(false);
  const request = useRef<AbortController | null>(null);
  // Reviews whose destination a CCIP-read gateway answered. A gateway may mint
  // a new address per query, so confirm sends to the reviewed address instead
  // of resolving again (one resolution per payment).
  const gatewayReviews = useRef(new WeakSet<ReviewedStealthPayout>());

  const payments = claim.payments.flatMap((payment) => {
    if (
      claim.settledPayments.has(payment) ||
      !payment.amount ||
      !payment.tokenAddress ||
      !config.chains.some((chain) => chain.id === payment.chainId)
    )
      return [];
    const token = getTokenInfoForChain(payment.tokenAddress, payment.chainId);
    if (!token) return [];
    return [
      { payment, label: `${formatUnits(BigInt(payment.amount), token.decimals)} ${token.symbol}` },
    ];
  });
  const payment = payments.find(({ payment }) => paymentId(payment) === selected)?.payment;

  useLayoutEffect(() => {
    setSelected("");
    setInput("");
    setReview(undefined);
    setOutcome(undefined);
    setMessage("");
    setWorking(false);
    return () => {
      request.current?.abort();
      request.current = null;
      discardPayout();
    };
  }, [authority, chainId, deps, discardPayout]);

  useLayoutEffect(() => {
    if (!review) return;
    const timeout = setTimeout(
      () => {
        // Once confirm consumes the review, the same signed operation is polled.
        if (request.current) return;
        discardPayout();
        setReview(undefined);
        setMessage("The quote expired. Review the transfer again.");
      },
      Math.max(0, review.expiresAt - Date.now()),
    );
    return () => clearTimeout(timeout);
  }, [review, discardPayout]);

  const resetReview = () => {
    discardPayout();
    setReview(undefined);
    setOutcome(undefined);
    setMessage("");
  };

  const reviewOrConfirm = async () => {
    if (request.current || !payment || !deps || claim.isClaiming || scanning) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setWorking(true);
    setMessage("");
    try {
      const kind = classifyRecipientInput(input);
      if (kind === "stealth_meta" || kind === "zkmoney")
        throw new Error("This funding source supports Public delivery only.");
      const resolve = async (): Promise<{ address: Address; gateway: boolean }> => {
        const lookup = await lookupSendRecipient(input.trim(), payment.chainId, deps, signal);
        signal.throwIfAborted();
        if (lookup.status !== "resolved") throw new Error(lookup.reason);
        if (lookup.networkMismatch)
          throw new Error(`This name points to another address on ${chainName(payment.chainId)}.`);
        const { stealthMetaAddress, shieldedAlias, gatewayAddress } = lookup.recipient;
        const resolved = lookup.recipient.address;
        if (stealthMetaAddress || shieldedAlias)
          throw new Error(
            "This recipient has a private delivery destination. Choose a different recipient.",
          );
        if (
          !resolved ||
          resolved === zeroAddress ||
          resolved.toLowerCase() === payment.tokenAddress?.toLowerCase()
        )
          throw new Error("Enter a valid recipient address.");
        if (review && resolved !== review.destination)
          throw new Error("The resolved destination changed. Review the transfer again.");
        return { address: resolved, gateway: !!gatewayAddress };
      };
      const { address, gateway } =
        review && gatewayReviews.current.has(review)
          ? { address: review.destination, gateway: true }
          : await resolve();
      if (review) {
        const result = await claim.confirmPayout(review, payment, address);
        signal.throwIfAborted();
        setReview(undefined);
        if (result.success || result.pending) {
          setOutcome({ result, review });
          setSelected("");
        } else {
          setMessage(result.error ?? "Unable to send. Review the transfer again.");
        }
      } else {
        const result = await claim.preparePayout(payment, address);
        signal.throwIfAborted();
        if (!result.success) throw new Error(result.error);
        if (gateway) gatewayReviews.current.add(result.data);
        setReview(result.data);
      }
    } catch (error) {
      if (!signal.aborted) {
        discardPayout();
        setReview(undefined);
        setMessage(
          error instanceof Error && error.name === "Error"
            ? error.message
            : "Recipient lookup unavailable.",
        );
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setWorking(false);
      }
    }
  };

  if (!isConnected) {
    return (
      <button type="button" className="submit-btn send-cta" onClick={onConnect}>
        Connect wallet
      </button>
    );
  }

  const busy = working || claim.isClaiming || scanning;
  const displayed = review ?? outcome?.review;
  const token = displayed && getTokenInfoForChain(displayed.token, displayed.chainId);
  const explorer =
    outcome?.result.txHash &&
    getExplorerTxUrl(outcome.review.chainId as SelectableChainId, outcome.result.txHash);
  return (
    <section className="send-review" aria-label="Send from Stealth funds">
      <label className="send-field" htmlFor={`${id}-payment`}>
        <span className="send-field__label">Stealth payment</span>
        <select
          id={`${id}-payment`}
          className="send-field__control"
          disabled={busy}
          value={selected}
          onChange={(event) => {
            resetReview();
            setSelected(event.target.value);
          }}
        >
          <option value="">Select a payment</option>
          {payments.map(({ payment, label }) => (
            <option key={paymentId(payment)} value={paymentId(payment)}>
              {label} on {chainName(payment.chainId)} · {payment.announcement.txHash.slice(0, 10)}…/
              {String(payment.announcement.logIndex)}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="send-secondary"
        disabled={busy}
        onClick={() => {
          resetReview();
          scan();
        }}
      >
        {scanning ? "Finding payments…" : "Find Stealth payments"}
      </button>
      {claim.hasScanned && payments.length === 0 && !scanning && (
        <p>
          {claim.held.length > 0 ? CLAIM_COPY.heldOnClaims : "No eligible Stealth payments found."}
        </p>
      )}
      {payment && <p className="send-note">Public delivery on {chainName(payment.chainId)}</p>}
      <label className="send-field" htmlFor={`${id}-recipient`}>
        <span className="send-field__label">Recipient address or name</span>
        <input
          id={`${id}-recipient`}
          className="send-field__control"
          value={input}
          disabled={busy}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            resetReview();
            setInput(event.target.value);
          }}
        />
      </label>
      {displayed && token && (
        <dl className="send-review__facts">
          <div>
            <dt>Network</dt>
            <dd>{chainName(displayed.chainId)}</dd>
          </div>
          <div>
            <dt>To</dt>
            <dd className="send-review__mono">{displayed.destination}</dd>
          </div>
          <div>
            <dt>Delivery</dt>
            <dd>Public</dd>
          </div>
          <div>
            <dt>Token</dt>
            <dd>
              {token.symbol} <span className="send-review__mono">{displayed.token}</span>
            </dd>
          </div>
          <div>
            <dt>Transfer fee</dt>
            <dd>
              {formatUnits(displayed.fee, token.decimals)} {token.symbol} (gas sponsored)
            </dd>
          </div>
          <div>
            <dt>Recipient receives</dt>
            <dd>
              {formatUnits(displayed.amount, token.decimals)} {token.symbol}
            </dd>
          </div>
        </dl>
      )}
      {review && (
        <>
          <p>{stealthFundsDisclosure}</p>
          <button type="button" className="send-secondary" disabled={busy} onClick={resetReview}>
            Edit transfer
          </button>
        </>
      )}
      {(message || claim.error || claim.scanError || !deps) && (
        <p role="alert">
          {message || claim.error || claim.scanError || "Recipient lookup unavailable."}
        </p>
      )}
      {outcome && (
        <p role="status" className="send-review__hash">
          {outcome.result.pending ? "Transfer awaiting confirmation." : "Transfer sent."}
          {outcome.result.pending && outcome.result.opHash && (
            <span className="send-review__mono">{outcome.result.opHash}</span>
          )}
          {explorer && (
            <>
              {" "}
              <a href={explorer} target="_blank" rel="noreferrer">
                View transaction
              </a>
            </>
          )}
        </p>
      )}
      <button
        type="button"
        className="submit-btn send-cta"
        disabled={busy || !payment || !input.trim() || !deps || (!!review && !token)}
        onClick={() => void reviewOrConfirm()}
      >
        {claim.isConfirming
          ? "Awaiting confirmation…"
          : working
            ? "Checking transfer…"
            : review
              ? "Confirm transfer"
              : "Review transfer"}
      </button>
    </section>
  );
}
