import { useId, useState } from "react";
import type { Address } from "viem";
import type { RecipientDeps } from "../../../lib/recipient/index.js";
import type { QuoteRefusal } from "./copy.js";
import { STEALTH_SEND_COPY as COPY } from "./copy.js";
import type { ReadyQuote, StealthSendDeps } from "./quote.js";
import type { SendableRow } from "./rows.js";
import { StealthSendView } from "./StealthSendView.js";
import { useStealthQuote, type SentTo } from "./useStealthQuote.js";

/** What was typed, kept so Try again opens with the same recipient. */
export interface Typed {
  input: string;
  mine: boolean;
}

export interface StealthSendFormProps {
  row: SendableRow;
  wallet: Address;
  recipients: RecipientDeps | undefined;
  deps: StealthSendDeps;
  typed?: Typed;
  /** Move focus to the heading on open (not on the first render of the page). */
  focus?: boolean;
  onBack: () => void;
  onRefusal: (refusal: QuoteRefusal) => void;
  onQuote?: (quote: ReadyQuote) => void;
  onSend: (quote: ReadyQuote, to: SentTo, typed: Typed) => void;
}

export function StealthSendForm({
  row,
  wallet,
  recipients,
  deps,
  typed,
  focus = false,
  onBack,
  onRefusal,
  onQuote,
  onSend,
}: StealthSendFormProps) {
  const [input, setInput] = useState(typed?.input ?? "");
  const [mine, setMine] = useState(typed?.mine ?? false);
  const fieldId = useId();
  const { state, take, retry } = useStealthQuote({
    row,
    input,
    mine,
    wallet,
    recipients,
    deps,
    onRefusal,
    onQuote,
  });
  const edit = (value: string) => {
    setMine(false);
    setInput(value);
  };
  return (
    <StealthSendView
      row={row}
      input={input}
      mine={mine}
      state={state}
      focus={focus}
      fieldId={fieldId}
      onBack={onBack}
      onEdit={(value) => {
        // "My wallet" is a choice, not text: the first edit clears it whole, keeping only
        // what was typed (before or after it); a deletion inside it leaves nothing.
        if (mine) edit(value.includes(COPY.myWallet) ? value.replace(COPY.myWallet, "") : "");
        else edit(value);
      }}
      onMine={() => setMine(true)}
      onPaste={() => {
        void navigator.clipboard
          .readText()
          .then((text) => edit(text.trim()))
          .catch(() => undefined);
      }}
      onRetry={() => {
        retry();
        // The Try again button turns back into a disabled Send: keep the keyboard's place.
        document.getElementById(fieldId)?.focus();
      }}
      onSend={() => {
        const quote = take();
        if (quote && state.status === "ready") onSend(quote, state.to, { input, mine });
      }}
    />
  );
}
