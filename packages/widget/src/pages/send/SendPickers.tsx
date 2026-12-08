/**
 * Send's Pay from and Asset controls: the Trade selector's triggers
 * (`.chain-badge`, `.token-btn__token`) opening the shared `TokenSearchModal`,
 * so Send shows the same chain and token logos as Trade. Options and order come
 * from the caller unchanged (`sendChainIds`, `sendTokens`). In the Candidate D
 * look (`WIDGET_LOOK`) they open its `TokenPicker` instead, with the same
 * props, as the swap card's selectors do.
 */

import { useId, useRef, useState } from "react";
import type { SelectableChainId } from "@xochi/client";
import { CHAIN_ICONS } from "../../assets/chains/index.js";
import { Chevron } from "../../components/Chevron.js";
import { TokenIcon } from "../../components/TokenIcon.js";
import { TokenPicker } from "../../components/TokenPicker.js";
import { TokenSearchModal, type TokenSearchModalProps } from "../../components/TokenSearchModal.js";
import { WIDGET_LOOK } from "../../config.js";
import type { PairAvailability } from "../../lib/pairAvailability.js";
import type { Token } from "../../types/intent.js";
import { chainName } from "./addressSend.js";

const AVAILABLE: PairAvailability = { state: "available" };
const available = () => AVAILABLE;
const NO_TOKENS: ReadonlyMap<SelectableChainId, readonly Token[]> = new Map();
const ignore = () => {};

/** The look's picker: Candidate D's sub-page, or the classic modal. */
function SendPicker(props: TokenSearchModalProps) {
  return WIDGET_LOOK === "candidate-d" ? (
    <TokenPicker {...props} side="From" />
  ) : (
    <TokenSearchModal {...props} />
  );
}

export function PayFromPicker({
  labelId,
  chainId,
  chainIds,
  onChange,
}: {
  /** The visible "Pay from" label; with the chain name it names the trigger. */
  labelId: string;
  chainId: number;
  chainIds: readonly number[];
  onChange: (chainId: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const valueId = useId();
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="chain-badge send-picker"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        onClick={() => setOpen(true)}
      >
        <img src={CHAIN_ICONS[chainId as SelectableChainId]} alt="" className="chain-icon" />
        <span id={valueId} className="chain-badge__name">
          {chainName(chainId)}
        </span>
        <Chevron open={open} className="dropdown-arrow" />
      </button>
      <SendPicker
        open={open}
        mode="chain"
        networkLeg="Pay"
        onClose={close}
        onSelect={ignore}
        onChainSelect={(selection) => {
          if (selection.kind === "chain") onChange(selection.chainId);
          close();
        }}
        chainIds={chainIds as readonly SelectableChainId[]}
        tokensByChain={NO_TOKENS}
        initialChainId={chainId as SelectableChainId}
        classify={available}
        portalTarget={trigger.current}
      />
    </>
  );
}

export function AssetPicker({
  chainId,
  tokens,
  value,
  onChange,
}: {
  chainId: number;
  tokens: readonly Token[];
  value: Token | undefined;
  onChange: (tokenAddress: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const chain = chainId as SelectableChainId;
  return (
    <span className="token-btn send-picker">
      <button
        ref={trigger}
        type="button"
        className="token-btn__token"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={value ? `${value.symbol} - Change token` : undefined}
        onClick={() => setOpen(true)}
      >
        {value && <TokenIcon symbol={value.symbol} className="token-icon" />}
        {value && <span className="token-symbol">{value.symbol}</span>}
        <Chevron open={open} className="dropdown-arrow" />
      </button>
      <SendPicker
        open={open}
        mode="token"
        onClose={close}
        onSelect={(token) => {
          onChange(token.address);
          close();
        }}
        selectedToken={value}
        chainIds={[chain]}
        tokensByChain={new Map([[chain, tokens]])}
        initialChainId={chain}
        classify={available}
        portalTarget={trigger.current}
      />
    </span>
  );
}
