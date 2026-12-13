import { useRef, useState } from "react";
import { AZTEC_ICON, CHAIN_ICONS } from "../../assets/chains/index.js";
import { Chevron } from "../../components/Chevron.js";
import {
  TokenSearchModal,
  type ChainSelection,
  type TokenPickSource,
  type TokenSearchMode,
} from "../../components/TokenSearchModal.js";
import { TokenIcon } from "../../components/TokenIcon.js";
import { TokenPicker } from "../../components/TokenPicker.js";
import { AZTEC_CHAIN_ID } from "../../constants.js";
import type { PickerWallet } from "../../lib/heldTokens.js";
import type { PairAvailability } from "../../lib/pairAvailability.js";
import type { ExtendedChainId, Token } from "../../types/intent.js";
import { EXTENDED_CHAIN_NAMES, type SelectableChainId } from "@xochi/client";
import { OPEN_POLICY, type EmbedPolicy } from "./embedParams.js";
import type { WidgetLook } from "../../look.js";

export type { ExtendedChainId } from "../../types/intent.js";

export interface TokenSelectorProps {
  chainId: ExtendedChainId;
  value: Token;
  chainIds: readonly SelectableChainId[];
  tokensByChain: ReadonlyMap<SelectableChainId, readonly Token[]>;
  classify: (token: Token) => PairAvailability;
  onChange: (token: Token) => void;
  onChainChange?: (chainId: ExtendedChainId) => void;
  showChain?: boolean;
  isSource?: boolean;
  policy?: EmbedPolicy;
  chainBlockedReason?: (chainId: SelectableChainId) => string | null;
  zkMoney?: { selected: boolean; onSelect: () => void };
  liveStealthDestination?: boolean;
  /** The connected wallet's existing balance reads; absent while disconnected. */
  wallet?: PickerWallet;
  /** The amount field a "Your tokens" pick returns focus to. */
  amountInputId?: string;
  /** Fill the swap form's Max for a just-picked token; offers Max on held rows. */
  onMaxSelect?: (token: Token) => void;
  /**
   * Candidate D (`look.ts`): one button, the token's icon with the chain's
   * badge on it and the symbol over the network, opening the token picker
   * (whose network step changes the chain); the network picker when only the
   * chain is free; plain text when both are fixed. Classic is unchanged.
   */
  look?: WidgetLook;
  /**
   * Candidate D, receive side: the send token and Transfer. The picker offers
   * Transfer on that token's own deployment (D5).
   */
  transfer?: { token: Token; onTransfer: () => void };
  /**
   * The leg is not known yet (the frame's opening route waits on
   * the capability matrix). An inert dashed ring of the token icon's size
   * stands in (busy, named for a screen reader), so no default the matrix may
   * replace is shown.
   */
  pending?: boolean;
}

export function TokenSelector({
  chainId,
  value,
  chainIds,
  tokensByChain,
  classify,
  onChange,
  onChainChange,
  showChain = false,
  isSource = false,
  policy = OPEN_POLICY,
  chainBlockedReason,
  zkMoney,
  liveStealthDestination = false,
  wallet,
  amountInputId,
  onMaxSelect,
  look = "classic",
  transfer,
  pending = false,
}: TokenSelectorProps) {
  const tokenLocked = policy.locks.includes(isSource ? "sell" : "buy");
  const chainLocked = policy.locks.includes(isSource ? "fromChain" : "toChain");
  const [modalMode, setModalMode] = useState<TokenSearchMode | null>(null);
  const [pickerChainId, setPickerChainId] = useState<SelectableChainId | null>(null);
  const modalTrigger = useRef<"token" | "chain">("token");
  const tokenTriggerRef = useRef<HTMLButtonElement>(null);
  const chainTriggerRef = useRef<HTMLButtonElement>(null);

  const closeModal = (focusAmount = false): void => {
    const trigger =
      modalTrigger.current === "chain" ? chainTriggerRef.current : tokenTriggerRef.current;
    setModalMode(null);
    const amount =
      focusAmount && amountInputId ? trigger?.ownerDocument.getElementById(amountInputId) : null;
    // A locked amount renders as an <output>, which takes no focus.
    if (amount instanceof HTMLInputElement) amount.focus();
    else trigger?.focus();
  };

  const handleTokenSelect = (token: Token, source?: TokenPickSource): void => {
    if (!liveStealthDestination && token.chainId !== chainId && onChainChange) {
      onChainChange(token.chainId);
    }
    onChange(token);
    if (source === "max") onMaxSelect?.(token);
    closeModal(source !== undefined);
  };

  const handleChainSelect = (selection: ChainSelection): void => {
    if (liveStealthDestination && selection.kind === "zk.money") return;
    if (selection.kind === "zk.money") {
      zkMoney?.onSelect();
      closeModal();
      return;
    }
    if ((chainBlockedReason?.(selection.chainId) ?? null) !== null) return;
    if (
      liveStealthDestination &&
      !(tokensByChain.get(selection.chainId) ?? []).some((token) => token.symbol === value.symbol)
    ) {
      if (tokenLocked) return;
      setPickerChainId(selection.chainId);
      setModalMode("token");
      return;
    }
    onChainChange?.(selection.chainId);
    closeModal();
  };

  const zkMoneySelected = zkMoney?.selected === true;
  const isShieldedChain = chainId === AZTEC_CHAIN_ID;
  const tokenModalOpen = modalMode === "token" && !tokenLocked;
  const chainModalOpen = modalMode === "chain" && !chainLocked && onChainChange !== undefined;

  const openPicker = (mode: TokenSearchMode): void => {
    modalTrigger.current = mode === "chain" ? "chain" : "token";
    setPickerChainId(null);
    setModalMode(mode);
  };
  const cdTarget: TokenSearchMode | null =
    !tokenLocked && !zkMoneySelected
      ? "token"
      : !chainLocked && onChainChange !== undefined
        ? "chain"
        : null;
  const cdChainName =
    zkMoneySelected || isShieldedChain ? "zk.money" : EXTENDED_CHAIN_NAMES[chainId];
  const cdFace = (
    <>
      <span className="cd-token__icon" aria-hidden="true">
        <TokenIcon symbol={value.symbol} className="token-icon" />
        <img
          src={zkMoneySelected ? AZTEC_ICON : CHAIN_ICONS[chainId]}
          alt=""
          className="cd-token__badge"
        />
      </span>
      <span className="cd-token__text">
        <span className="cd-token__symbol">{value.symbol}</span>
        <span className="cd-token__chain">{cdChainName}</span>
      </span>
    </>
  );
  const trigger =
    look !== "candidate-d" ? null : pending ? (
      // The settled face's own layout with only the ring shown: the token
      // that arrives takes the same box, so nothing beside it moves.
      <span className="cd-token cd-token--locked cd-token--pending" aria-busy="true">
        <span className="cd-token__icon" aria-hidden="true" />
        <span className="cd-token__text cd-token__ghost" aria-hidden="true">
          <span className="cd-token__symbol">{value.symbol}</span>
          <span className="cd-token__chain">{cdChainName}</span>
        </span>
        <Chevron open={false} className="dropdown-arrow cd-token__ghost" />
        <span className="sr-only">{`Loading the ${isSource ? "pay" : "receive"} token`}</span>
      </span>
    ) : cdTarget === null ? (
      <span className="cd-token cd-token--locked">{cdFace}</span>
    ) : (
      <button
        ref={cdTarget === "token" ? tokenTriggerRef : chainTriggerRef}
        type="button"
        className="cd-token"
        onClick={() => openPicker(cdTarget)}
        aria-expanded={cdTarget === "token" ? tokenModalOpen : chainModalOpen || tokenModalOpen}
        aria-haspopup="dialog"
        aria-label={`${value.symbol} on ${cdChainName} - Change ${cdTarget === "token" ? "token" : "network"}`}
      >
        {cdFace}
        <Chevron open={tokenModalOpen || chainModalOpen} className="dropdown-arrow" />
      </button>
    );

  return (
    <div className="token-selector">
      {trigger ??
        (pending ? (
          // As the settled pill's two halves, with only the ring shown, so it
          // takes the settled pill's box in every layout (it wraps as that does).
          <span className="token-btn token-btn--locked token-btn--pending" aria-busy="true">
            <span className="token-btn__token" aria-hidden="true">
              <span className="token-btn__ring" />
              <span className="token-symbol token-btn__ghost">{value.symbol}</span>
              <Chevron open={false} className="dropdown-arrow token-btn__ghost" />
            </span>
            {showChain && (
              <span className="chain-badge token-btn__ghost" aria-hidden="true">
                <span className="chain-badge__on">on</span>
                <img src={CHAIN_ICONS[chainId]} alt="" className="chain-icon" />
                <span className="chain-badge__name">{EXTENDED_CHAIN_NAMES[chainId]}</span>
              </span>
            )}
            <span className="sr-only">{`Loading the ${isSource ? "pay" : "receive"} token`}</span>
          </span>
        ) : (
          <span
            className={`token-btn ${(tokenLocked && chainLocked) || zkMoneySelected ? "token-btn--locked" : ""}`}
          >
            {tokenLocked || zkMoneySelected ? (
              <span className="token-btn__token token-btn__token--locked">
                <TokenIcon symbol={value.symbol} className="token-icon" />
                <span className="token-symbol">{value.symbol}</span>
              </span>
            ) : (
              <button
                ref={tokenTriggerRef}
                type="button"
                className="token-btn__token"
                onClick={() => {
                  modalTrigger.current = "token";
                  setPickerChainId(null);
                  setModalMode("token");
                }}
                aria-expanded={modalTrigger.current === "token" && tokenModalOpen}
                aria-haspopup="dialog"
                aria-label={`${value.symbol} - Change token`}
              >
                <TokenIcon symbol={value.symbol} className="token-icon" />
                <span className="token-symbol">{value.symbol}</span>
                <Chevron open={tokenModalOpen} className="dropdown-arrow" />
              </button>
            )}
            {showChain &&
              (chainLocked ? (
                <span className="chain-badge chain-badge--locked">
                  <span className="chain-badge__on" aria-hidden="true">
                    on
                  </span>
                  <img src={CHAIN_ICONS[chainId]} alt="" className="chain-icon" />
                  <span className="chain-badge__name">{EXTENDED_CHAIN_NAMES[chainId]}</span>
                </span>
              ) : (
                <button
                  ref={chainTriggerRef}
                  type="button"
                  className="chain-badge"
                  onClick={() => {
                    if (onChainChange) {
                      modalTrigger.current = "chain";
                      setPickerChainId(null);
                      setModalMode("chain");
                    }
                  }}
                  aria-expanded={
                    modalTrigger.current === "chain" && (chainModalOpen || tokenModalOpen)
                  }
                  aria-haspopup="dialog"
                  aria-label={
                    zkMoneySelected
                      ? "On zk.money - Change network"
                      : isShieldedChain
                        ? "On zk.money - Change network"
                        : `On ${EXTENDED_CHAIN_NAMES[chainId]} - Change network`
                  }
                >
                  <span className="chain-badge__on" aria-hidden="true">
                    on
                  </span>
                  {zkMoneySelected ? (
                    <>
                      <img src={AZTEC_ICON} alt="" className="chain-icon" />
                      <span className="chain-badge__name">zk.money</span>
                    </>
                  ) : (
                    <>
                      <img src={CHAIN_ICONS[chainId]} alt="" className="chain-icon" />
                      <span className="chain-badge__name">{EXTENDED_CHAIN_NAMES[chainId]}</span>
                    </>
                  )}
                </button>
              ))}
          </span>
        ))}

      {look === "candidate-d" ? (
        <TokenPicker
          open={tokenModalOpen || chainModalOpen}
          mode={modalMode ?? "token"}
          side={isSource ? "From" : "To"}
          onClose={() => closeModal()}
          onSelect={handleTokenSelect}
          onChainSelect={handleChainSelect}
          selectedToken={value}
          chainIds={chainIds}
          tokensByChain={tokensByChain}
          restrictChainId={pickerChainId}
          classify={classify}
          chainBlockedReason={chainBlockedReason}
          zkMoney={!liveStealthDestination && zkMoney ? { selected: zkMoneySelected } : undefined}
          wallet={wallet}
          transfer={
            transfer && {
              token: transfer.token,
              onTransfer: () => {
                closeModal();
                transfer.onTransfer();
              },
            }
          }
          portalTarget={
            modalTrigger.current === "chain" ? chainTriggerRef.current : tokenTriggerRef.current
          }
        />
      ) : (
        <TokenSearchModal
          open={tokenModalOpen || chainModalOpen}
          mode={modalMode ?? "token"}
          networkLeg={isSource ? "Pay" : "Receive"}
          onClose={() => closeModal()}
          onSelect={handleTokenSelect}
          onChainSelect={handleChainSelect}
          selectedToken={value}
          chainIds={chainIds}
          tokensByChain={tokensByChain}
          initialChainId={
            pickerChainId ??
            (chainIds.includes(chainId as SelectableChainId)
              ? (chainId as SelectableChainId)
              : null)
          }
          classify={classify}
          chainBlockedReason={chainBlockedReason}
          zkMoney={!liveStealthDestination && zkMoney ? { selected: zkMoneySelected } : undefined}
          wallet={wallet}
          offerMax={onMaxSelect !== undefined}
          portalTarget={
            modalTrigger.current === "chain" ? chainTriggerRef.current : tokenTriggerRef.current
          }
        />
      )}
    </div>
  );
}
