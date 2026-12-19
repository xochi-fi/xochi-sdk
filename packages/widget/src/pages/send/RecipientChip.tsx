import type { PrimaryName, ResolvedRecipient } from "../../lib/recipient/index.js";
import { AddressMark } from "../../components/AddressMark.js";
import { useNameAvatar } from "../../hooks/useNameAvatar.js";
import { abbreviateMetaAddress } from "./stealthRecipient.js";

const SERVICES = { address: "ENS", ens: "ENS", gns: "GNS", wns: "WNS" } as const;

/**
 * The name whose avatar the chip may show: one resolution verified against
 * the address (a pasted address's name is its forward-checked ENS primary
 * name). A gateway answer is excluded: its address may be single-use.
 */
function verifiedName(recipient: ResolvedRecipient): PrimaryName | undefined {
  if (!recipient.name || !recipient.address || recipient.gatewayAddress) return undefined;
  if (!(recipient.kind in SERVICES)) return undefined;
  return { name: recipient.name, service: SERVICES[recipient.kind as keyof typeof SERVICES] };
}

export function RecipientChip({ recipient }: { recipient: ResolvedRecipient }) {
  const avatar = useNameAvatar(verifiedName(recipient), recipient.address);
  const value =
    recipient.address ?? recipient.stealthMetaAddress ?? recipient.shieldedAlias ?? recipient.input;
  const short = value.startsWith("0x")
    ? `${value.slice(0, 6)}…${value.slice(-4)}`
    : value.startsWith("st:eth:")
      ? abbreviateMetaAddress(value)
      : value;
  return (
    <span className="send-recipient">
      <AddressMark value={value} className="send-identicon" shape="round" sources={avatar} />
      <span>
        {recipient.name && <strong>{recipient.name}</strong>}
        {short !== recipient.name && <small title={value}>{short}</small>}
      </span>
    </span>
  );
}
