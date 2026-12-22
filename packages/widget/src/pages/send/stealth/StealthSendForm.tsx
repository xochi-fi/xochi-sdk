import { useState } from "react";
import type { Address } from "viem";
import type { RecipientDeps } from "../../../lib/recipient/index.js";
import type { QuoteRefusal } from "./copy.js";
import type { ReadyQuote, StealthSendDeps } from "./quote.js";
import type { SendableRow } from "./rows.js";
import { StealthSendView } from "./StealthSendView.js";
import { useStealthQuote } from "./useStealthQuote.js";

export interface StealthSendFormProps {
  row: SendableRow;
  wallet: Address;
  recipients: RecipientDeps | undefined;
  deps: StealthSendDeps;
  onBack: () => void;
  onRefusal: (refusal: QuoteRefusal) => void;
  onQuote?: (quote: ReadyQuote) => void;
  onSend: (quote: ReadyQuote, label: string) => void;
}

export function StealthSendForm({
  row,
  wallet,
  recipients,
  deps,
  onBack,
  onRefusal,
  onQuote,
  onSend,
}: StealthSendFormProps) {
  const [input, setInput] = useState("");
  const [mine, setMine] = useState(false);
  const { state, take } = useStealthQuote({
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
      onBack={onBack}
      onEdit={edit}
      onMine={() => setMine(true)}
      onPaste={() => {
        void navigator.clipboard
          .readText()
          .then((text) => edit(text.trim()))
          .catch(() => undefined);
      }}
      onSend={() => {
        const quote = take();
        if (quote && state.status === "ready") onSend(quote, state.label);
      }}
    />
  );
}
