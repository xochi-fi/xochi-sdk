/**
 * The Candidate D wallet sheet (D6; `look: "candidate-d"`, staging only),
 * opened from the From card's wallet chip. A focus-trapped sub-page, drawn
 * like the token picker ("Connected Wallet · MetaMask"), that reads only what
 * wagmi already holds: the connector's name, the address (with Copy), its
 * ENS name where wagmi resolves one on Ethereum, the network (or "Switch
 * network" on one the app does not support), and the From token's balance
 * as the swap card has it; on an unsupported network, Switch network lists
 * wagmi's networks in the sheet (useSwitchChain). Disconnect asks first: a second step names the
 * address and offers Cancel (focused first) or Disconnect. Opened from the chip's own
 * Disconnect button, the sheet starts on that step.
 */

import { flushSync } from "react-dom";
import { CheckIcon, CopyIcon, IconButton } from "../../components/Icons.js";
import { checkedAddress, truncateAddress } from "../../utils/format.js";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useAccount, useDisconnect, useEnsName, useSwitchChain } from "wagmi";
import { EXTENDED_CHAIN_NAMES } from "@xochi/client";
import { CHAIN_ICONS } from "../../assets/chains/index.js";
import { useFocusTrap } from "../../hooks/useFocusTrap.js";
import { useFocusKeeper } from "../../hooks/useFocusKeeper.js";
import type { ExtendedChainId } from "../../types/intent.js";

export type WalletSheetStep = "details" | "confirm" | "network";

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
  hostOwnsWallet = false,
  settings,
}: {
  open: boolean;
  step: WalletSheetStep;
  /** The From token's balance as the card states it ("125.43 USDC"), if read. */
  balance: string | null;
  onClose: () => void;
  portalTarget?: HTMLElement | null;
  /** The embedding page owns disconnect: the sheet offers none. */
  hostOwnsWallet?: boolean;
  /** Wallet-scoped settings under the rows (the high-fee reset). */
  settings?: ReactNode;
}) {
  const { address, chain, chainId, connector } = useAccount();
  const [full, setFull] = useState(false);
  const { data: ensName } = useEnsName({
    address,
    chainId: 1,
    query: { enabled: open && address !== undefined },
  });
  const { disconnect } = useDisconnect();
  // The networks wagmi is configured for, switched in the sheet itself (no
  // second modal over a sheet that keeps focus).
  const { chains, switchChain, isPending: switching } = useSwitchChain();
  const [switchNote, setSwitchNote] = useState("");
  const addressRef = useRef<HTMLSpanElement>(null);
  const [step, setStep] = useState<WalletSheetStep>(initialStep);
  const [copied, setCopied] = useState<"done" | "failed" | null>(null);
  const trapRef = useFocusTrap<HTMLDivElement>(open);
  const firstRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useFocusKeeper(open, trapRef, step === "details" ? firstRef : confirmRef);

  useEffect(() => {
    if (!open) return;
    setStep(initialStep);
    setCopied(null);
    setSwitchNote("");
  }, [open, initialStep]);
  // Each step opens on its own first action.
  useEffect(() => {
    if (!open) return;
    (step === "details" ? firstRef : confirmRef).current?.focus();
  }, [open, step]);

  if (!open || address === undefined) return null;

  const short = truncateAddress(address);
  const network =
    chain === undefined
      ? null
      : (EXTENDED_CHAIN_NAMES[chain.id as ExtendedChainId] ?? chain.name ?? `Chain ${chainId}`);
  const walletName = connector?.name ?? "Wallet";
  const back = (): void => {
    if (step !== "details" && (initialStep === "details" || step === "network")) setStep("details");
    else onClose();
  };
  // Copy, else select the address and try the older command, so the user can
  // copy it by hand when neither works. The status clears first, so a repeat
  // is announced again.
  const copy = (): void => {
    setCopied(null);
    const byHand = (): void => {
      // The selection must hold the whole address, never its short form.
      flushSync(() => setFull(true));
      const element = addressRef.current;
      const selection = element?.ownerDocument.getSelection();
      if (element && selection) {
        const range = element.ownerDocument.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      let copiedByCommand = false;
      try {
        copiedByCommand = element?.ownerDocument.execCommand("copy") ?? false;
      } catch {
        copiedByCommand = false;
      }
      setCopied(copiedByCommand ? "done" : "failed");
    };
    window.setTimeout(() => {
      const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
      if (!clipboard?.writeText) {
        byHand();
        return;
      }
      clipboard.writeText(address).then(() => setCopied("done"), byHand);
    }, 0);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    back();
  };
  const title =
    step === "confirm" ? "Disconnect" : step === "network" ? "Select Network" : "Connected Wallet";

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

        {step === "network" ? (
          <>
            <div className="cd-sheet__list" role="group" aria-label="Networks">
              {chains.map((candidate, index) => (
                <button
                  key={candidate.id}
                  ref={index === 0 ? confirmRef : undefined}
                  type="button"
                  className="cd-picker__row"
                  aria-current={candidate.id === chain?.id ? "true" : undefined}
                  disabled={switching}
                  onClick={() => {
                    setSwitchNote(`Approve the switch in ${walletName}.`);
                    switchChain(
                      { chainId: candidate.id },
                      {
                        onSuccess: () => {
                          setSwitchNote("");
                          setStep("details");
                        },
                        onError: () => setSwitchNote(`${walletName} didn't switch. Try again.`),
                      },
                    );
                  }}
                >
                  <span className="cd-picker__icon" aria-hidden="true">
                    {CHAIN_ICONS[candidate.id as ExtendedChainId] && (
                      <img
                        src={CHAIN_ICONS[candidate.id as ExtendedChainId]}
                        alt=""
                        className="cd-picker__logo"
                      />
                    )}
                  </span>
                  <span className="cd-picker__text">
                    <span className="cd-picker__symbol">
                      {EXTENDED_CHAIN_NAMES[candidate.id as ExtendedChainId] ?? candidate.name}
                    </span>
                    <span className="cd-picker__muted">Chain ID {candidate.id}</span>
                  </span>
                </button>
              ))}
            </div>
            <p className="cd-sheet__status" role="status">
              {switchNote}
            </p>
          </>
        ) : step === "details" ? (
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
                  <button
                    type="button"
                    className="address-value__text cd-sheet__address"
                    aria-expanded={full}
                    aria-label={`Address ${address}. ${full ? "Shorten" : "Show full address"}`}
                    title={address}
                    onClick={() => setFull((shown) => !shown)}
                  >
                    <span ref={addressRef}>{full ? address : checkedAddress(address)}</span>
                  </button>
                  <IconButton label="Copy address" onClick={copy}>
                    {copied === "done" ? <CheckIcon /> : <CopyIcon />}
                  </IconButton>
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
                        onClick={() => {
                          setSwitchNote("");
                          setStep("network");
                        }}
                        disabled={chains.length === 0}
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
                  ? "Couldn't copy. Select the address."
                  : ""}
            </p>
            {settings}
            {!hostOwnsWallet && (
              <button
                type="button"
                className="cd-sheet__button cd-sheet__button--quiet"
                onClick={() => setStep("confirm")}
              >
                Disconnect
              </button>
            )}
          </>
        ) : (
          <>
            <p className="cd-sheet__question">
              Disconnect <span className="cd-sheet__strong">{short}</span>?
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
