/**
 * "Held privately": funds a private claim parked at the user's own `P''`. Each row
 * moves to the connected wallet (`useHeldMove`) after one line saying that links them;
 * the self-claim guide stays as the fallback.
 */

import { useState } from "react";
import { CHAIN_NAMES } from "@xochi/client";
import type { MoveFailure, MoveResult } from "../hooks/useHeldMove.js";
import type { HeldPayment } from "../hooks/useStealthScanner.js";
import { WALLET_DECLINED } from "../lib/signFailure.js";
import type { ChainId } from "../types/intent.js";
import { CLAIM_COPY } from "./claimCopy.js";
import { PaymentAddress } from "./PaymentAddress.js";

export const HELD_FUNDS_GUIDE =
  "https://github.com/xochi-fi/xochi-sdk/blob/main/docs/guides/claim-without-xochi.md#held-privately-in-the-xochi-app";

const MOVE_LINE: Record<MoveFailure, string | null> = {
  nothing: CLAIM_COPY.moveNothing,
  too_little: CLAIM_COPY.moveTooLittle,
  pending: CLAIM_COPY.movePending,
  locked: CLAIM_COPY.moveLocked,
  busy: null,
  declined: WALLET_DECLINED,
  switch: CLAIM_COPY.moveFailed,
  no_gas: CLAIM_COPY.moveNoGas,
  failed: CLAIM_COPY.moveFailed,
};

const heldRowId = (row: HeldPayment) => `${row.chainId}:${row.address}:${row.token}`;

const networkName = (chainId: number) => CHAIN_NAMES[chainId as ChainId] ?? `Network ${chainId}`;

interface HeldFundsProps {
  held: readonly HeldPayment[];
  amountLine: (row: HeldPayment) => string;
  authority: object;
  walletChainId: number | undefined;
  /** No move action without it. */
  onMove?: (row: HeldPayment) => Promise<MoveResult>;
  disabled: boolean;
}

export function HeldFunds({
  held,
  amountLine,
  authority,
  walletChainId,
  onMove,
  disabled,
}: HeldFundsProps) {
  const [open, setOpen] = useState<string | null>(null);
  const [moving, setMoving] = useState<string | null>(null);
  const [results, setResults] = useState(new Map<string, MoveResult>());
  const [resultAuthority, setResultAuthority] = useState(authority);
  if (resultAuthority !== authority) {
    setResultAuthority(authority);
    setOpen(null);
    setMoving(null);
    setResults(new Map());
  }

  const move = async (row: HeldPayment) => {
    if (!onMove || moving !== null) return;
    const id = heldRowId(row);
    setMoving(id);
    const result = await onMove(row);
    setResults((prev) => new Map(prev).set(id, result));
    setMoving(null);
    if (result.moved) setOpen(null);
  };

  return (
    <section className="stealth-claim-group" aria-label={CLAIM_COPY.held}>
      <h3 className="assets-strip__sym stealth-claim-group-heading">{CLAIM_COPY.held}</h3>
      {held.map((row) => {
        const id = heldRowId(row);
        const result = results.get(id);
        const line = result && !result.moved ? MOVE_LINE[result.reason] : null;
        return (
          <div key={id} className="stealth-claim-item">
            <span className="assets-strip__amt stealth-claim-amount">{amountLine(row)}</span>
            <div className="stealth-claim-action">
              {result?.moved ? (
                <span className="stealth-claim-done" title={result.txHash}>
                  {CLAIM_COPY.moved}
                </span>
              ) : (
                onMove && (
                  <>
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      aria-expanded={open === id}
                      onClick={() => setOpen(open === id ? null : id)}
                      disabled={disabled || moving !== null}
                    >
                      {CLAIM_COPY.moveToWallet}
                    </button>
                    {open === id && (
                      <>
                        <p className="stealth-claim-warning">{CLAIM_COPY.moveWarning}</p>
                        <button
                          type="button"
                          className="btn btn--primary btn--sm"
                          onClick={() => void move(row)}
                          disabled={disabled || moving !== null}
                        >
                          {moving === id
                            ? "..."
                            : walletChainId === row.chainId
                              ? CLAIM_COPY.move
                              : CLAIM_COPY.switchTo(networkName(row.chainId))}
                        </button>
                      </>
                    )}
                  </>
                )
              )}
              {line && (
                <span className="stealth-claim-reason" role="status">
                  {line}
                </span>
              )}
            </div>
            <PaymentAddress address={row.address} />
          </div>
        );
      })}
      <a href={HELD_FUNDS_GUIDE} target="_blank" rel="noopener noreferrer">
        {CLAIM_COPY.heldHowTo}
      </a>
    </section>
  );
}
