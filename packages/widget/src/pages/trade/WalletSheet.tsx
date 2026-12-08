/**
 * The Candidate D wallet sheet (D6; `look: "candidate-d"`, staging only),
 * opened from the From card's wallet chip. A focus-trapped sub-page, drawn
 * like the token picker ("Connected Wallet · MetaMask"), that reads only what
 * wagmi already holds: the connector's name, the address (with Copy), its
 * ENS name where wagmi resolves one on Ethereum, the network (or "Switch
 * network" on one the app does not support), and the From token's balance
 * as the swap card has it. Disconnect asks first: a second step names the
 * address and offers Cancel (focused first) or Disconnect. Opened from the chip's own
 * Disconnect button, the sheet starts on that step.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useChainModal } from "@rainbow-me/rainbowkit";
import { useAccount, useDisconnect, useEnsName } from "wagmi";
import { EXTENDED_CHAIN_NAMES } from "@xochi/client";
import { CHAIN_ICONS } from "../../assets/chains/index.js";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../../hooks/useFocusKeeper.js";
import type { ExtendedChainId } from "../../types/intent.js";

export type WalletSheetStep = "details" | "confirm";

function BackIcon() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7.5 3 4.5 6l3 3" />
    </svg>
  );
}

export function WalletSheet({
  open,
  step: initialStep,
  balance,
  onClose,
  portalTarget,
}: {
  open: boolean;
  step: WalletSheetStep;
  /** The From token's balance as the card states it ("125.43 USDC"), if read. */
  balance: string | null;
  onClose: () => void;
  portalTarget?: HTMLElement | null;
}) {
  const { address, chain, chainId, connector } = useAccount();
  const { data: ensName } = useEnsName({
    address,
    chainId: 1,
    query: { enabled: open && address !== undefined },
  });
  const { disconnect } = useDisconnect();
  const { openChainModal } = useChainModal();
  const [step, setStep] = useState<WalletSheetStep>(initialStep);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const firstRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useFocusKeeper(open, trapRef, step === "confirm" ? confirmRef : firstRef);

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setCopied(null);
  }, [open, initialStep]);
  // Each step opens on its own first action.
  useEffect(() => {
    if (!open) return;
    (step === "confirm" ? confirmRef : firstRef).current?.focus();
  }, [open, step]);

  if (!open || address === undefined) return null;

  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const network =
    chain === undefined
      ? null
      : (EXTENDED_CHAIN_NAMES[chain.id as ExtendedChainId] ?? chain.name ?? `Chain ${chainId}`);
  const walletName = connector?.name ?? "Wallet";
  const back = (): void => {
    if (step === "confirm" && initialStep === "details") setStep("details");
    else onClose();
  };
  const copy = (): void => {
    void navigator.clipboard
      ?.writeText(address)
      .then(() => setCopied("done"))
      .catch(() => setCopied("failed"));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    back();
  };
  const title = step === "confirm" ? "Disconnect" : "Connected Wallet";

  return createPortal(
    <div
      ref={trapRef}
      className="cd-picker cd-sheet"
      role="dialog"
      aria-modal="true"
      aria-label={`${title}, ${walletName}`}
      onKeyDown={onKeyDown}
    >
      <div className="cd-picker__panel">
        <div className="cd-picker__head">
          <button
            ref={step === "details" ? firstRef : undefined}
            type="button"
            className="cd-picker__back"
            onClick={back}
            aria-label="Back"
          >
            <BackIcon />
          </button>
          <h2 className="cd-picker__title" aria-hidden="true">
            {title} · <span className="cd-picker__side">{walletName}</span>
          </h2>
        </div>

        {step === "details" ? (
          <>
            <dl className="cd-sheet__rows">
              {ensName && (
                <div className="cd-sheet__row">
                  <dt>Name</dt>
                  <dd className="cd-sheet__strong">{ensName}</dd>
                </div>
              )}
              <div className="cd-sheet__row">
                <dt>Address</dt>
                <dd>
                  <span className="cd-sheet__address">{address}</span>
                  <button type="button" className="cd-sheet__action" onClick={copy}>
                    Copy
                  </button>
                </dd>
              </div>
              <div className="cd-sheet__row">
                <dt>Network</dt>
                <dd>
                  {network !== null && chain !== undefined ? (
                    <>
                      {CHAIN_ICONS[chain.id as ExtendedChainId] && (
                        <img
                          src={CHAIN_ICONS[chain.id as ExtendedChainId]}
                          alt=""
                          className="cd-sheet__chain"
                        />
                      )}
                      <span>{network}</span>
                    </>
                  ) : (
                    <>
                      <span>Unsupported network</span>
                      <button
                        type="button"
                        className="cd-sheet__action"
                        onClick={openChainModal}
                        disabled={openChainModal === undefined}
                      >
                        Switch network
                      </button>
                    </>
                  )}
                </dd>
              </div>
              {balance !== null && (
                <div className="cd-sheet__row">
                  <dt>Balance</dt>
                  <dd>{balance}</dd>
                </div>
              )}
            </dl>
            <p className="cd-sheet__status" role="status">
              {copied === "done"
                ? "Address copied."
                : copied === "failed"
                  ? "Couldn't copy. Select the address to copy it."
                  : ""}
            </p>
            <button
              type="button"
              className="cd-sheet__button cd-sheet__button--quiet"
              onClick={() => setStep("confirm")}
            >
              Disconnect
            </button>
          </>
        ) : (
          <>
            <p className="cd-sheet__question">
              Disconnect <span className="cd-sheet__strong">{short}</span>? You can connect again at
              any time; nothing is sent.
            </p>
            <div className="cd-sheet__buttons">
              <button
                ref={confirmRef}
                type="button"
                className="cd-sheet__button cd-sheet__button--quiet"
                onClick={back}
              >
                Cancel
              </button>
              <button
                type="button"
                className="cd-sheet__button cd-sheet__button--danger"
                onClick={() => {
                  disconnect();
                  onClose();
                }}
              >
                Disconnect
              </button>
            </div>
          </>
        )}
      </div>
    </div>,
    portalTarget?.ownerDocument.body ?? document.body,
  );
}
