import { useRef, type ReactNode } from "react";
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

/** With Stealth, the address it goes to is the Stealth one: never the public one beside the mode. */
export const payeeShown = (
  recipient: ResolvedRecipient,
  mode: "Public" | "Stealth" | "Shielded",
): ResolvedRecipient =>
  mode === "Stealth" && recipient.stealthMetaAddress
    ? { ...recipient, address: undefined }
    : recipient;

/**
 * A recipient's mark and name. Someone else's avatar loads only through ENS's
 * metadata service, never a host the payee chooses (lib/recipient/avatar.ts);
 * `stored` (a Recent recipients entry) draws the jazzicon and reads nothing, and
 * shows a named recipient's address on hover only: it is still read out.
 */
export function RecipientChip({
  recipient,
  stored = false,
  review = false,
  address,
}: {
  recipient: ResolvedRecipient;
  stored?: boolean;
  /** On a Classic review the name opens separately from the address. */
  review?: boolean;
  /** In place of the short address: one to check and copy. */
  address?: ReactNode;
}) {
  const avatar = useNameAvatar(verifiedName(recipient, stored), recipient.address, "counterparty");
  const value =
    recipient.address ?? recipient.stealthMetaAddress ?? recipient.shieldedAlias ?? recipient.input;
  const short =
    value.startsWith("0x") || value.startsWith("st:eth:") ? checkedAddress(value) : value;
  const dialog = useRef<HTMLDialogElement>(null);
  const nameOnly = stored && Boolean(recipient.name);
  return (
    // On the span, not the button around it, where it would be read out as well.
    <span className="send-recipient" title={nameOnly ? value : undefined}>
      <AddressMark value={value} className="send-identicon" shape="round" sources={avatar} />
      <span>
        {review && recipient.name && recipient.name.length > 24 ? (
          <>
            <button
              type="button"
              className="send-identity"
              aria-haspopup="dialog"
              onClick={() => dialog.current?.showModal()}
            >
              <strong>{recipient.name}</strong>
            </button>
            <dialog ref={dialog} className="send-identity-dialog" aria-label={recipient.name}>
              <button type="button" aria-label="Back" onClick={() => dialog.current?.close()}>
                ×
              </button>
              <b>{recipient.name}</b>
              {!recipient.shieldedAlias && <span>{value}</span>}
            </dialog>
          </>
        ) : (
          recipient.name && (
            <strong title={address ? recipient.name : undefined}>{recipient.name}</strong>
          )
        )}
        {address}
        {!address &&
          !(review && recipient.shieldedAlias && recipient.name === short + ".zk.money") &&
          short !== recipient.name && (
            <small title={value} className={nameOnly ? "sr-only" : undefined}>
              {short}
            </small>
          )}
      </span>
    </span>
  );
}
