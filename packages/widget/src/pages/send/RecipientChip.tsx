import type { PrimaryName, ResolvedRecipient } from "../../lib/recipient/index.js";
import { AddressMark } from "../../components/AddressMark.js";
import { useNameAvatar } from "../../hooks/useNameAvatar.js";
import { checkedAddress } from "../../utils/format.js";

const SERVICES = { address: "ENS", ens: "ENS", gns: "GNS", wns: "WNS" } as const;

/**
 * The name whose avatar the chip may show: a resolution just made in this
 * session, verified against the address (a pasted address's name is its
 * forward-checked ENS primary name). A stored entry (Recent recipients) is not
 * verified: its name and address are what they were at the last send, and
 * looking them up would announce payment history. A gateway answer is excluded
 * too: its address may be single-use.
 */
function verifiedName(recipient: ResolvedRecipient, stored: boolean): PrimaryName | undefined {
  if (stored || !recipient.name || !recipient.address || recipient.gatewayAddress) return undefined;
  if (!(recipient.kind in SERVICES)) return undefined;
  return { name: recipient.name, service: SERVICES[recipient.kind as keyof typeof SERVICES] };
}

/**
 * A recipient's mark and name. Someone else's avatar loads only through ENS's
 * metadata service, never a host the payee chooses (lib/recipient/avatar.ts);
 * `stored` (a Recent recipients entry) draws the jazzicon and reads nothing.
 */
export function RecipientChip({
  recipient,
  stored = false,
  nameOnly = false,
}: {
  recipient: ResolvedRecipient;
  stored?: boolean;
  /** A named recipient's address is read out, and shown on hover only. */
  nameOnly?: boolean;
}) {
  const avatar = useNameAvatar(verifiedName(recipient, stored), recipient.address, "counterparty");
  const value =
    recipient.address ?? recipient.stealthMetaAddress ?? recipient.shieldedAlias ?? recipient.input;
  const short =
    value.startsWith("0x") || value.startsWith("st:eth:") ? checkedAddress(value) : value;
  return (
    // On the span, not the button around it, where it would be read out as well.
    <span className="send-recipient" title={nameOnly && recipient.name ? value : undefined}>
      <AddressMark value={value} className="send-identicon" shape="round" sources={avatar} />
      <span>
        {recipient.name && <strong>{recipient.name}</strong>}
        {short !== recipient.name && (
          <small title={value} className={nameOnly && recipient.name ? "sr-only" : undefined}>
            {short}
          </small>
        )}
      </span>
    </span>
  );
}
