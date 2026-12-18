import type { ResolvedRecipient } from "../../lib/recipient/index.js";
import { AddressMark } from "../../components/AddressMark.js";
import { abbreviateMetaAddress } from "./stealthRecipient.js";

export function RecipientChip({ recipient }: { recipient: ResolvedRecipient }) {
  const value =
    recipient.address ?? recipient.stealthMetaAddress ?? recipient.shieldedAlias ?? recipient.input;
  const short = value.startsWith("0x")
    ? `${value.slice(0, 6)}…${value.slice(-4)}`
    : value.startsWith("st:eth:")
      ? abbreviateMetaAddress(value)
      : value;
  return (
    <span className="send-recipient">
      <AddressMark value={value} className="send-identicon" shape="round" />
      <span>
        {recipient.name && <strong>{recipient.name}</strong>}
        {short !== recipient.name && <small title={value}>{short}</small>}
      </span>
    </span>
  );
}
